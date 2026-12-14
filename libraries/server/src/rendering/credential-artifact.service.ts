import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type {
  RenderWarningDto,
  TemplateFormatValue,
  TemplateOverlayElement,
} from "@credify/helpers";
import { CredentialTemplateRepository } from "../database/repositories/credential-template.repository.js";
import { IssuedCredentialRepository } from "../database/repositories/issued-credential.repository.js";
import { OrganizationRepository } from "../database/repositories/organization.repository.js";
import { DidService } from "../domains/keys/did.service.js";
import { PortalUrlService } from "../domains/portal/portal-url.service.js";
import { PublicPortalService } from "../domains/portal/public-portal.service.js";
import { AsyncJobsService } from "../domains/jobs/async-jobs.service.js";
import { StorageService } from "../providers/storage/storage.service.js";
import { CredentialRenderService, type RenderTemplateConfig } from "./credential-render.service.js";

export interface RenderCredentialInput {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  revision: number;
  templateId?: string | null;
  isTest?: boolean;
}

export interface RenderCredentialOutput {
  pdfKey: string;
  pngKey: string;
  svgKey: string;
  ogImageKey: string;
  isTest: boolean;
  warnings: RenderWarningDto[];
}

export type DownloadArtifactFormat = "pdf" | "png" | "svg";

@Injectable()
export class CredentialArtifactService {
  constructor(
    private readonly organizationRepository: OrganizationRepository,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    private readonly templateRepository: CredentialTemplateRepository,
    private readonly didService: DidService,
    private readonly renderService: CredentialRenderService,
    private readonly storageService: StorageService,
    @Optional()
    private readonly portalUrlService?: PortalUrlService,
    @Optional()
    private readonly publicPortalService?: PublicPortalService,
    @Optional()
    private readonly asyncJobsService?: AsyncJobsService,
  ) {}

  /**
   * Renders PDF, PNG, SVG (baked with OBv3 JSON-LD) and 1200x630 OpenGraph PNG,
   * writes directly to StorageService under revision-versioned keys, updates IssuedCredential,
   * and returns ONLY storage keys + warnings (zero binary payloads across Temporal).
   */
  async renderAndBakeAndStore(input: RenderCredentialInput): Promise<RenderCredentialOutput> {
    const [org, credential] = await Promise.all([
      this.organizationRepository.findActiveById(input.organizationId),
      this.issuedCredentialRepository.findIssuerByIdInWorkspace(
        input.organizationId,
        input.workspaceId,
        input.credentialId,
      ),
    ]);

    if (!org) {
      throw new NotFoundException(`Organization "${input.organizationId}" not found.`);
    }
    if (!credential) {
      throw new NotFoundException(`Credential "${input.credentialId}" not found.`);
    }

    const effectiveTemplateId =
      input.templateId !== undefined ? input.templateId : credential.templateId;
    const effectiveIsTest = input.isTest !== undefined ? input.isTest : credential.isTest;

    let trackedJobId: string | null = null;
    if (this.asyncJobsService) {
      try {
        const existingJob =
          (await this.asyncJobsService.findLatestByResource({
            organizationId: input.organizationId,
            workspaceId: input.workspaceId,
            type: input.revision > 1 ? "CREDENTIAL_RERENDER" : "CREDENTIAL_RENDER",
            resourceType: "credential",
            resourceId: credential.id,
          })) ??
          (await this.asyncJobsService.findLatestByResource({
            organizationId: input.organizationId,
            workspaceId: input.workspaceId,
            type: "CREDENTIAL_RERENDER",
            resourceType: "credential",
            resourceId: credential.id,
          }));

        if (existingJob && (existingJob.status === "QUEUED" || existingJob.status === "RUNNING")) {
          trackedJobId = existingJob.id;
          await this.asyncJobsService.markRunning(
            trackedJobId,
            `Rendering artifacts for revision ${input.revision}.`,
          );
        } else {
          const createdJob = await this.asyncJobsService.createJob({
            organizationId: input.organizationId,
            workspaceId: input.workspaceId,
            type: input.revision > 1 ? "CREDENTIAL_RERENDER" : "CREDENTIAL_RENDER",
            status: "RUNNING",
            isTest: effectiveIsTest,
            resourceType: "credential",
            resourceId: credential.id,
            title:
              input.revision > 1
                ? `Re-render (r${input.revision}) — ${credential.achievementName}`
                : `Render — ${credential.achievementName}`,
            progressCurrent: 0,
            progressTotal: 1,
            metadataJson: { revision: input.revision },
            initialStep: {
              step: "queued",
              status: "info",
              message: `Started rendering PDF, PNG, SVG & OG card (r${input.revision}).`,
            },
          });
          trackedJobId = createdJob.id;
        }
      } catch {
        trackedJobId = null;
      }
    }

    try {
      let templateConfig: RenderTemplateConfig | null = null;
      if (effectiveTemplateId) {
        const template = await this.templateRepository.findActiveByIdInWorkspace(
          input.organizationId,
          input.workspaceId,
          effectiveTemplateId,
        );
        if (template) {
          templateConfig = {
            widthPx: template.widthPx,
            heightPx: template.heightPx,
            format: template.format as TemplateFormatValue,
            backgroundStorageKey: template.backgroundStorageKey,
            backgroundContentType: template.backgroundContentType,
            elements: (template.elementsJson as unknown as TemplateOverlayElement[]) ?? [],
          };
        }
      }

      const verificationUrl = this.portalUrlService
        ? await this.portalUrlService.buildCredentialPortalUrl(input.organizationId, credential.id)
        : `${this.didService.getConfiguredBaseOrigin()}/c/${encodeURIComponent(credential.id)}`;

      const rendered = await this.renderService.renderArtifacts({
        organizationId: input.organizationId,
        template: templateConfig,
        data: {
          credentialId: credential.id,
          recipientName: credential.recipientName,
          achievementName: credential.achievementName,
          achievementDescription: credential.achievementDescription,
          issuerName: org.name,
          issuedAt: credential.issuedAt,
          verificationUrl,
          customFields:
            (credential.customFieldsJson as Record<string, string | number | boolean> | null) ??
            null,
        },
        signedPayloadJson: (credential.publicSignedPayloadJson ??
          credential.signedPayloadJson) as Record<string, unknown>,
        isTest: effectiveIsTest,
      });

      if (trackedJobId && this.asyncJobsService) {
        await this.asyncJobsService
          .recordStep(trackedJobId, "rendered", "ok", "Rendered SVG, PNG, PDF & OG card.")
          .catch(() => undefined);
      }

      // Non-public keys for all credential artifacts (including OG image, F011 §3.1)
      // so StorageController never serves revoked assets unauthenticated via /api/storage/public/*.
      const revPrefix = `credentials/${input.organizationId}/${credential.id}/r${input.revision}`;
      const pdfKey = `${revPrefix}/certificate.pdf`;
      const pngKey = `${revPrefix}/badge.png`;
      const svgKey = `${revPrefix}/badge.svg`;
      const ogImageKey = `${revPrefix}/og.png`;

      await Promise.all([
        this.storageService.upload({
          key: pdfKey,
          body: rendered.pdf,
          contentType: "application/pdf",
        }),
        this.storageService.upload({
          key: pngKey,
          body: rendered.png,
          contentType: "image/png",
        }),
        this.storageService.upload({
          key: svgKey,
          body: Buffer.from(rendered.svg, "utf8"),
          contentType: "image/svg+xml",
        }),
        this.storageService.upload({
          key: ogImageKey,
          body: rendered.ogPng,
          contentType: "image/png",
        }),
      ]);

      await this.issuedCredentialRepository.updateArtifactKeys(credential.id, {
        pdfKey,
        pngKey,
        svgKey,
        ogImageKey,
      });

      if (trackedJobId && this.asyncJobsService) {
        await this.asyncJobsService
          .recordStep(trackedJobId, "baked", "ok", "Baked OBv3 metadata & stored all artifacts.")
          .catch(() => undefined);
        await this.asyncJobsService
          .markSucceeded(trackedJobId, {
            progressCurrent: 1,
            progressTotal: 1,
            message: `Artifacts rendered and stored for revision ${input.revision}.`,
          })
          .catch(() => undefined);
      }

      return {
        pdfKey,
        pngKey,
        svgKey,
        ogImageKey,
        isTest: effectiveIsTest,
        warnings: rendered.warnings,
      };
    } catch (err) {
      if (trackedJobId && this.asyncJobsService) {
        await this.asyncJobsService
          .markFailed(trackedJobId, err instanceof Error ? err.message : String(err))
          .catch(() => undefined);
      }
      throw err;
    }
  }

  /**
   * Public download handler for GET /api/public/credentials/:id/download?format=pdf|png|svg.
   * Enforces custom-domain tenant isolation (404) and 409 Conflict when credential is REVOKED.
   */
  async loadPublicDownloadArtifact(
    credentialId: string,
    format: DownloadArtifactFormat,
    effectiveHost?: string | null,
  ): Promise<{
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    body: Buffer;
    contentType: string;
    fileName: string;
  }> {
    if (format !== "pdf" && format !== "png" && format !== "svg") {
      throw new BadRequestException('format query parameter must be "pdf", "png", or "svg".');
    }

    const credential = await this.issuedCredentialRepository.findPublicById(credentialId);
    if (!credential) {
      throw new NotFoundException("Credential not found.");
    }

    if (effectiveHost !== undefined && this.publicPortalService) {
      await this.publicPortalService.assertHostAccessForCredential(
        credential.organizationId,
        effectiveHost,
      );
    }

    if (credential.status === "REVOKED") {
      throw new ConflictException({
        code: "CREDENTIAL_REVOKED",
        message: "Downloads are disabled for revoked credentials.",
      });
    }

    const key =
      format === "pdf"
        ? credential.pdfKey
        : format === "png"
          ? credential.pngKey
          : credential.svgKey;

    if (!key) {
      throw new NotFoundException(
        `Credential ${format.toUpperCase()} artifact has not been rendered yet.`,
      );
    }

    const obj = await this.storageService.get(key);
    const contentType =
      format === "pdf"
        ? "application/pdf"
        : format === "png"
          ? "image/png"
          : "image/svg+xml; charset=utf-8";
    const fileName =
      format === "pdf"
        ? `credential-${credential.id}.pdf`
        : format === "png"
          ? `credential-${credential.id}.png`
          : `credential-${credential.id}.svg`;

    return {
      organizationId: credential.organizationId,
      workspaceId: credential.workspaceId,
      credentialId: credential.id,
      body: obj.body,
      contentType,
      fileName,
    };
  }

  /**
   * Revocation-gated inline PNG preview for GET /api/public/credentials/:id/preview (F011 §4.3).
   */
  async loadPublicPreviewArtifact(
    credentialId: string,
    effectiveHost?: string | null,
  ): Promise<{ body: Buffer; contentType: string }> {
    const credential = await this.issuedCredentialRepository.findPublicById(credentialId);
    if (!credential) {
      throw new NotFoundException("Credential not found.");
    }

    if (effectiveHost !== undefined && this.publicPortalService) {
      await this.publicPortalService.assertHostAccessForCredential(
        credential.organizationId,
        effectiveHost,
      );
    }

    if (credential.status === "REVOKED") {
      throw new ConflictException({
        code: "CREDENTIAL_REVOKED",
        message: "Visual preview is disabled for revoked credentials.",
      });
    }

    if (!credential.pngKey) {
      throw new NotFoundException("Credential preview image has not been rendered yet.");
    }

    const obj = await this.storageService.get(credential.pngKey);
    return {
      body: obj.body,
      contentType: "image/png",
    };
  }

  /**
   * Revocation-gated 1200x630 OpenGraph PNG for GET /api/public/credentials/:id/og-image (F011 §4.3).
   */
  async loadPublicOgImageArtifact(
    credentialId: string,
    effectiveHost?: string | null,
  ): Promise<{ body: Buffer; contentType: string }> {
    const credential = await this.issuedCredentialRepository.findPublicById(credentialId);
    if (!credential) {
      throw new NotFoundException("Credential not found.");
    }

    if (effectiveHost !== undefined && this.publicPortalService) {
      await this.publicPortalService.assertHostAccessForCredential(
        credential.organizationId,
        effectiveHost,
      );
    }

    if (credential.status === "REVOKED") {
      throw new ConflictException({
        code: "CREDENTIAL_REVOKED",
        message: "OpenGraph image is disabled for revoked credentials.",
      });
    }

    if (!credential.ogImageKey) {
      throw new NotFoundException("Credential OpenGraph image has not been rendered yet.");
    }

    const obj = await this.storageService.get(credential.ogImageKey);
    return {
      body: obj.body,
      contentType: "image/png",
    };
  }
}
