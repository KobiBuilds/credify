import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type {
  DesignKindValue,
  DesignOverlayElement,
  DesignPresetValue,
  DesignStarterKey,
  DesignTintModeValue,
  RenderWarningDto,
} from "@credify/helpers";
import {
  DesignTemplateRepository,
  type DesignTemplateRecord,
} from "../database/repositories/design-template.repository.js";
import { IssuedCredentialRepository } from "../database/repositories/issued-credential.repository.js";
import { OrganizationRepository } from "../database/repositories/organization.repository.js";
import { DidService } from "../domains/keys/did.service.js";
import { PortalUrlService } from "../domains/portal/portal-url.service.js";
import { PublicPortalService } from "../domains/portal/public-portal.service.js";
import { AsyncJobsService } from "../domains/jobs/async-jobs.service.js";
import { StorageService } from "../providers/storage/storage.service.js";
import {
  CredentialRenderService,
  type RenderDesignConfig,
  type RenderOrgBranding,
} from "./credential-render.service.js";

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

export interface RenderCredentialV2Input {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  revision: number;
  certificateDesignId?: string | null;
  badgeDesignId?: string | null;
  isTest?: boolean;
}

export interface RenderCredentialV2Output {
  certificatePdfKey: string | null;
  certificatePngKey: string | null;
  certificateSvgKey: string | null;
  badgePngKey: string | null;
  badgeSvgKey: string | null;
  ogImageKey: string;
  isTest: boolean;
  warnings: RenderWarningDto[];
}

export type DownloadArtifactFormat = "pdf" | "png" | "svg";
export type CredentialArtifactKind = "certificate" | "badge";

export function toRenderDesignConfig(design: DesignTemplateRecord): RenderDesignConfig {
  return {
    kind: design.kind as DesignKindValue,
    preset: design.preset as DesignPresetValue,
    widthPx: design.widthPx,
    heightPx: design.heightPx,
    transparentBg: design.transparentBg,
    starterKey: (design.starterKey as DesignStarterKey | null) ?? null,
    tintMode: design.tintMode as DesignTintModeValue,
    accentColorHex: design.accentColorHex,
    backgroundStorageKey: design.backgroundStorageKey,
    backgroundContentType: design.backgroundContentType,
    elements: (design.elementsJson as unknown as DesignOverlayElement[]) ?? [],
  };
}

@Injectable()
export class CredentialArtifactService {
  constructor(
    private readonly organizationRepository: OrganizationRepository,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    private readonly designRepository: DesignTemplateRepository,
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
   * Legacy V1 compatibility wrapper delegating cleanly to renderAndBakeAndStoreV2.
   */
  async renderAndBakeAndStore(input: RenderCredentialInput): Promise<RenderCredentialOutput> {
    const out = await this.renderAndBakeAndStoreV2({
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      credentialId: input.credentialId,
      revision: input.revision,
      isTest: input.isTest,
    });
    return {
      pdfKey: out.certificatePdfKey ?? "",
      pngKey: out.certificatePngKey ?? out.badgePngKey ?? "",
      svgKey: out.certificateSvgKey ?? out.badgeSvgKey ?? "",
      ogImageKey: out.ogImageKey,
      isTest: out.isTest,
      warnings: out.warnings,
    };
  }

  /**
   * Dual-artifact renderer (F030 §4.2): renders only configured deliverables (Certificate PDF/PNG/SVG,
   * transparent Badge PNG/SVG, or fallback default Certificate when neither design is linked) plus
   * an emblem-enriched 1200x630 OpenGraph PNG. Returns ONLY storage keys + warnings (zero binary
   * payloads across Temporal, CONSTITUTION.md Law #7).
   */
  async renderAndBakeAndStoreV2(input: RenderCredentialV2Input): Promise<RenderCredentialV2Output> {
    const [org, credential] = await Promise.all([
      this.organizationRepository.findPortalProfileById(input.organizationId),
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

    const effectiveCertDesignId =
      input.certificateDesignId !== undefined
        ? input.certificateDesignId
        : credential.certificateDesignId;
    const effectiveBadgeDesignId =
      input.badgeDesignId !== undefined ? input.badgeDesignId : credential.badgeDesignId;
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
              message: `Started rendering credential artifacts (r${input.revision}).`,
            },
          });
          trackedJobId = createdJob.id;
        }
      } catch {
        trackedJobId = null;
      }
    }

    try {
      const [certDesignRow, badgeDesignRow] = await Promise.all([
        effectiveCertDesignId
          ? this.designRepository.findByIdInWorkspaceIncludingDeleted(
              input.organizationId,
              input.workspaceId,
              effectiveCertDesignId,
            )
          : Promise.resolve(null),
        effectiveBadgeDesignId
          ? this.designRepository.findByIdInWorkspaceIncludingDeleted(
              input.organizationId,
              input.workspaceId,
              effectiveBadgeDesignId,
            )
          : Promise.resolve(null),
      ]);

      const shouldRenderBadge = Boolean(badgeDesignRow);
      // Fallback to built-in default CERTIFICATE only when neither design resolved
      const shouldRenderCertificate = Boolean(certDesignRow) || !shouldRenderBadge;

      const verificationUrl = this.portalUrlService
        ? await this.portalUrlService.buildCredentialPortalUrl(input.organizationId, credential.id)
        : `${this.didService.getConfiguredBaseOrigin()}/c/${encodeURIComponent(credential.id)}`;

      const orgBranding: RenderOrgBranding = {
        brandPrimaryColor: org.brandPrimaryColor,
        logoStorageKey: org.logoStorageKey,
        logoUrl: org.logoUrl,
      };

      const renderData = {
        credentialId: credential.id,
        recipientName: credential.recipientName,
        achievementName: credential.achievementName,
        achievementDescription: credential.achievementDescription,
        issuerName: org.name,
        issuedAt: credential.issuedAt,
        verificationUrl,
        customFields:
          (credential.customFieldsJson as Record<string, string | number | boolean> | null) ?? null,
      };

      const signedPayloadJson = (credential.publicSignedPayloadJson ??
        credential.signedPayloadJson) as Record<string, unknown>;

      const warnings: RenderWarningDto[] = [];
      let certRendered: { svg: string; png: Buffer; pdf: Buffer } | null = null;
      let badgeRendered: { svg: string; png: Buffer } | null = null;

      if (shouldRenderCertificate) {
        const res = await this.renderService.renderCertificateArtifacts({
          organizationId: input.organizationId,
          design: certDesignRow ? toRenderDesignConfig(certDesignRow) : null,
          orgBranding,
          data: renderData,
          signedPayloadJson,
          isTest: effectiveIsTest,
        });
        certRendered = res;
        warnings.push(...res.warnings);
      }

      if (shouldRenderBadge && badgeDesignRow) {
        const res = await this.renderService.renderBadgeArtifacts({
          organizationId: input.organizationId,
          design: toRenderDesignConfig(badgeDesignRow),
          orgBranding,
          data: renderData,
          signedPayloadJson,
          isTest: effectiveIsTest,
        });
        badgeRendered = res;
        warnings.push(...res.warnings);
      }

      const ogPng = await this.renderService.renderOpenGraphPng(renderData, {
        isTest: effectiveIsTest,
        brandPrimaryColor: org.brandPrimaryColor,
        badgePng: badgeRendered?.png ?? null,
        certificatePng: certRendered?.png ?? null,
      });

      if (trackedJobId && this.asyncJobsService) {
        await this.asyncJobsService
          .recordStep(trackedJobId, "rendered", "ok", "Rendered configured deliverables & OG card.")
          .catch(() => undefined);
      }

      const revPrefix = `credentials/${input.organizationId}/${credential.id}/r${input.revision}`;
      const certificatePdfKey = certRendered ? `${revPrefix}/certificate.pdf` : null;
      const certificatePngKey = certRendered ? `${revPrefix}/certificate.png` : null;
      const certificateSvgKey = certRendered ? `${revPrefix}/certificate.svg` : null;
      const badgePngKey = badgeRendered ? `${revPrefix}/badge.png` : null;
      const badgeSvgKey = badgeRendered ? `${revPrefix}/badge.svg` : null;
      const ogImageKey = `${revPrefix}/og.png`;

      const uploads: Array<Promise<unknown>> = [
        this.storageService.upload({
          key: ogImageKey,
          body: ogPng,
          contentType: "image/png",
        }),
      ];

      if (certRendered && certificatePdfKey && certificatePngKey && certificateSvgKey) {
        uploads.push(
          this.storageService.upload({
            key: certificatePdfKey,
            body: certRendered.pdf,
            contentType: "application/pdf",
          }),
          this.storageService.upload({
            key: certificatePngKey,
            body: certRendered.png,
            contentType: "image/png",
          }),
          this.storageService.upload({
            key: certificateSvgKey,
            body: Buffer.from(certRendered.svg, "utf8"),
            contentType: "image/svg+xml",
          }),
        );
      }

      if (badgeRendered && badgePngKey && badgeSvgKey) {
        uploads.push(
          this.storageService.upload({
            key: badgePngKey,
            body: badgeRendered.png,
            contentType: "image/png",
          }),
          this.storageService.upload({
            key: badgeSvgKey,
            body: Buffer.from(badgeRendered.svg, "utf8"),
            contentType: "image/svg+xml",
          }),
        );
      }

      await Promise.all(uploads);

      await this.issuedCredentialRepository.updateArtifactKeys(credential.id, {
        certificatePdfKey,
        certificatePngKey,
        certificateSvgKey,
        badgePngKey,
        badgeSvgKey,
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
        certificatePdfKey,
        certificatePngKey,
        certificateSvgKey,
        badgePngKey,
        badgeSvgKey,
        ogImageKey,
        isTest: effectiveIsTest,
        warnings,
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
   * Public download handler for GET /api/public/credentials/:id/download?artifact=certificate|badge&format=pdf|png|svg.
   * Enforces custom-domain isolation (404), revocation containment (409), and badge-PDF rejection (400).
   */
  async loadPublicDownloadArtifact(
    credentialId: string,
    options: {
      artifact?: string;
      format?: string;
    },
    effectiveHost?: string | null,
  ): Promise<{
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    artifact: CredentialArtifactKind;
    format: DownloadArtifactFormat;
    body: Buffer;
    contentType: string;
    fileName: string;
  }> {
    const rawArtifact = options.artifact?.trim().toLowerCase();
    const rawFormat = options.format?.trim().toLowerCase();

    if (
      rawArtifact !== undefined &&
      rawArtifact !== "" &&
      rawArtifact !== "certificate" &&
      rawArtifact !== "badge"
    ) {
      throw new BadRequestException('artifact query parameter must be "certificate" or "badge".');
    }
    if (
      rawFormat !== undefined &&
      rawFormat !== "" &&
      rawFormat !== "pdf" &&
      rawFormat !== "png" &&
      rawFormat !== "svg"
    ) {
      throw new BadRequestException('format query parameter must be "pdf", "png", or "svg".');
    }
    if (rawArtifact === "badge" && rawFormat === "pdf") {
      throw new BadRequestException("PDF format is not available for badge artifacts.");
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

    const resolvedArtifact: CredentialArtifactKind =
      rawArtifact === "certificate" || rawArtifact === "badge"
        ? rawArtifact
        : credential.certificatePdfKey || credential.certificatePngKey
          ? "certificate"
          : "badge";

    const resolvedFormat: DownloadArtifactFormat =
      rawFormat === "pdf" || rawFormat === "png" || rawFormat === "svg"
        ? rawFormat
        : resolvedArtifact === "certificate"
          ? "pdf"
          : "png";

    const key: string | null =
      resolvedArtifact === "certificate"
        ? resolvedFormat === "pdf"
          ? credential.certificatePdfKey
          : resolvedFormat === "png"
            ? credential.certificatePngKey
            : credential.certificateSvgKey
        : resolvedFormat === "png"
          ? credential.badgePngKey
          : resolvedFormat === "svg"
            ? credential.badgeSvgKey
            : null;

    if (!key) {
      throw new NotFoundException(
        `Credential ${resolvedArtifact} ${resolvedFormat.toUpperCase()} artifact is not available.`,
      );
    }

    const obj = await this.storageService.get(key);
    const contentType =
      resolvedFormat === "pdf"
        ? "application/pdf"
        : resolvedFormat === "png"
          ? "image/png"
          : "image/svg+xml; charset=utf-8";
    const fileName = `${resolvedArtifact}-${credential.id}.${resolvedFormat}`;

    return {
      organizationId: credential.organizationId,
      workspaceId: credential.workspaceId,
      credentialId: credential.id,
      artifact: resolvedArtifact,
      format: resolvedFormat,
      body: obj.body,
      contentType,
      fileName,
    };
  }

  /**
   * Revocation-gated inline PNG preview for GET /api/public/credentials/:id/preview?artifact=certificate|badge.
   */
  async loadPublicPreviewArtifact(
    credentialId: string,
    artifact?: string,
    effectiveHost?: string | null,
  ): Promise<{ body: Buffer; contentType: string }> {
    const rawArtifact = artifact?.trim().toLowerCase();
    if (
      rawArtifact !== undefined &&
      rawArtifact !== "" &&
      rawArtifact !== "certificate" &&
      rawArtifact !== "badge"
    ) {
      throw new BadRequestException('artifact query parameter must be "certificate" or "badge".');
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
        message: "Visual preview is disabled for revoked credentials.",
      });
    }

    const key =
      rawArtifact === "certificate"
        ? credential.certificatePngKey
        : rawArtifact === "badge"
          ? credential.badgePngKey
          : (credential.certificatePngKey ?? credential.badgePngKey);

    if (!key) {
      throw new NotFoundException("Credential preview image has not been rendered yet.");
    }

    const obj = await this.storageService.get(key);
    return {
      body: obj.body,
      contentType: "image/png",
    };
  }

  /**
   * Revocation-gated 1200x630 OpenGraph PNG for GET /api/public/credentials/:id/og-image.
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
