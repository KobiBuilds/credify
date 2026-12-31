import { createHash } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import sharp from "sharp";
import {
  computeEffectiveCredentialStatus,
  type CredentialStatusKey,
  type CredentialVisibility,
  type DesignKindValue,
  type DesignOverlayElement,
  type DesignPresetValue,
  type DesignStarterKey,
  type DesignTintModeValue,
  type ReRenderDesignSource,
  type RenderWarningDto,
} from "@credify/helpers";
import {
  DesignTemplateRepository,
  type DesignTemplateRecord,
} from "../database/repositories/design-template.repository.js";
import { IssuedCredentialRepository } from "../database/repositories/issued-credential.repository.js";
import { OrganizationRepository } from "../database/repositories/organization.repository.js";
import { WorkspaceRepository } from "../database/repositories/workspace.repository.js";
import {
  OrganizationSuspendedError,
  PortalQuarantinedException,
} from "../domains/billing/suspension.exceptions.js";
import { DidService } from "../domains/keys/did.service.js";
import { resolvePublicSignedPayloadOrThrow } from "../domains/credentials/public-credential-redaction.util.js";
import { resolveEffectiveBranding } from "../domains/portal/effective-branding.util.js";
import { PortalUrlService } from "../domains/portal/portal-url.service.js";
import { PublicPortalService } from "../domains/portal/public-portal.service.js";
import { AsyncJobsService } from "../domains/jobs/async-jobs.service.js";
import { OrgStorageAccountingService } from "../providers/storage/org-storage-accounting.service.js";
import { StorageService } from "../providers/storage/storage.service.js";
import {
  CredentialRenderService,
  type RenderDesignConfig,
  type RenderOrgBranding,
} from "./credential-render.service.js";
import {
  parseCredentialDesignSnapshot,
  snapshotToRenderDesignConfig,
} from "./design-snapshot.util.js";

export interface RenderCredentialInput {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  revision: number;
  certificateDesignId?: string | null;
  badgeDesignId?: string | null;
  designSource?: ReRenderDesignSource;
  isTest?: boolean;
}

export interface RenderCredentialOutput {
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
  private static readonly MAX_PUBLIC_PREVIEW_WEBP_CACHE = 64;
  private readonly publicPreviewWebpCache = new Map<
    string,
    { body: Buffer; contentType: string; etag: string }
  >();
  private readonly inflightPublicPreviewWebp = new Map<
    string,
    Promise<{ body: Buffer; contentType: string; etag: string }>
  >();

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
    @Optional()
    private readonly orgStorageAccounting?: OrgStorageAccountingService,
    @Optional()
    private readonly workspaceRepository?: WorkspaceRepository,
  ) {}

  private async uploadArtifactObject(input: {
    organizationId: string;
    key: string;
    body: Buffer;
    contentType: string;
  }): Promise<unknown> {
    if (this.orgStorageAccounting) {
      return this.orgStorageAccounting.uploadForOrg({
        organizationId: input.organizationId,
        category: "artifact",
        enforceQuota: false,
        key: input.key,
        body: input.body,
        contentType: input.contentType,
      });
    }
    return this.storageService.upload({
      key: input.key,
      body: input.body,
      contentType: input.contentType,
    });
  }

  private async deleteArtifactObject(organizationId: string, key: string): Promise<void> {
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.deleteForOrg(organizationId, key).catch(() => undefined);
    } else {
      await this.storageService.delete(key).catch(() => undefined);
    }
  }

  private async assertPortalNotQuarantined(organizationId: string): Promise<void> {
    if (typeof this.organizationRepository.findSuspensionStateById !== "function") {
      return;
    }
    const state = await this.organizationRepository.findSuspensionStateById(organizationId);
    if (state?.quarantinePublicPortal) {
      throw new PortalQuarantinedException();
    }
  }

  /**
   * Dual-artifact renderer (F030 §4.2, F031 §4.3): renders configured deliverables (Certificate
   * PDF/PNG/SVG, transparent Badge PNG/SVG, or fallback default Certificate when neither design
   * is configured) plus an emblem-enriched 1200x630 OpenGraph PNG. Honors `designSource`
   * ("snapshot" vs "live") and returns ONLY storage keys + warnings (zero binary payloads across
   * Temporal, CONSTITUTION.md Law #7).
   */
  async renderAndBakeAndStore(input: RenderCredentialInput): Promise<RenderCredentialOutput> {
    if (typeof this.organizationRepository.findSuspensionStateById === "function") {
      const susp = await this.organizationRepository.findSuspensionStateById(input.organizationId);
      if (susp?.suspendedAt) {
        throw new OrganizationSuspendedError(input.organizationId);
      }
    }

    const [org, workspace, credential] = await Promise.all([
      this.organizationRepository.findPortalProfileById(input.organizationId),
      this.workspaceRepository
        ? this.workspaceRepository.findActiveByIdInOrg(input.organizationId, input.workspaceId)
        : Promise.resolve(null),
      this.issuedCredentialRepository.findInternalForRender(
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
    const designSource: ReRenderDesignSource = input.designSource ?? "live";

    let trackedJobId: string | null = null;
    if (this.asyncJobsService) {
      try {
        const isActiveJob = (job: { status: string } | null | undefined): boolean =>
          Boolean(job && (job.status === "QUEUED" || job.status === "RUNNING"));

        const latestReRenderJob = await this.asyncJobsService.findLatestByResource({
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          type: "CREDENTIAL_RERENDER",
          resourceType: "credential",
          resourceId: credential.id,
        });
        const existingJob = isActiveJob(latestReRenderJob)
          ? latestReRenderJob
          : await this.asyncJobsService.findLatestByResource({
              organizationId: input.organizationId,
              workspaceId: input.workspaceId,
              type: "CREDENTIAL_RENDER",
              resourceType: "credential",
              resourceId: credential.id,
            });

        if (existingJob && isActiveJob(existingJob)) {
          trackedJobId = existingJob.id;
          await this.asyncJobsService.markRunning(
            trackedJobId,
            `Rendering artifacts for revision ${input.revision} (${designSource}).`,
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
            metadataJson: { revision: input.revision, designSource },
            initialStep: {
              step: "queued",
              status: "info",
              message: `Started rendering credential artifacts (r${input.revision}, ${designSource}).`,
            },
          });
          trackedJobId = createdJob.id;
        }
      } catch {
        trackedJobId = null;
      }
    }

    try {
      let certRenderConfig: RenderDesignConfig | null = null;
      let badgeRenderConfig: RenderDesignConfig | null = null;

      const parsedSnapshot =
        designSource === "snapshot"
          ? parseCredentialDesignSnapshot(credential.designSnapshotJson)
          : null;

      if (parsedSnapshot) {
        certRenderConfig = parsedSnapshot.certificate
          ? snapshotToRenderDesignConfig(parsedSnapshot.certificate)
          : null;
        badgeRenderConfig = parsedSnapshot.badge
          ? snapshotToRenderDesignConfig(parsedSnapshot.badge)
          : null;
      } else {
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
        certRenderConfig = certDesignRow ? toRenderDesignConfig(certDesignRow) : null;
        badgeRenderConfig = badgeDesignRow ? toRenderDesignConfig(badgeDesignRow) : null;
      }

      const shouldRenderBadge = Boolean(badgeRenderConfig);
      // Fallback to built-in default CERTIFICATE only when neither design resolved
      const shouldRenderCertificate = Boolean(certRenderConfig) || !shouldRenderBadge;

      // F031 §4.2, F043 §4.4: Short Base58 publicCode URL respecting workspace custom domain override
      const verificationUrl = this.portalUrlService
        ? await this.portalUrlService.buildCredentialPortalUrl(
            input.organizationId,
            credential.publicCode,
            null,
            input.workspaceId,
          )
        : `${this.didService.getConfiguredBaseOrigin()}/c/${encodeURIComponent(credential.publicCode)}`;

      const effectiveBranding = resolveEffectiveBranding(org, workspace);
      const orgBranding: RenderOrgBranding = {
        brandPrimaryColor: effectiveBranding.brandPrimaryColor,
        logoStorageKey: effectiveBranding.logoStorageKey,
        logoUrl: effectiveBranding.logoUrl,
      };

      const renderData = {
        credentialId: credential.id,
        publicCode: credential.publicCode,
        recipientName: credential.recipientName,
        achievementName: credential.achievementName,
        achievementDescription: credential.achievementDescription,
        issuerName: effectiveBranding.displayName,
        issuedAt: credential.issuedAt,
        validFrom: credential.validFrom,
        expiresAt: credential.expiresAt,
        verificationUrl,
        customFields:
          (credential.customFieldsJson as Record<string, string | number | boolean> | null) ?? null,
      };

      const signedPayloadJson = resolvePublicSignedPayloadOrThrow(credential) as Record<
        string,
        unknown
      >;

      const warnings: RenderWarningDto[] = [];
      let certRendered: { svg: string; png: Buffer; pdf: Buffer } | null = null;
      let badgeRendered: { svg: string; png: Buffer } | null = null;

      if (shouldRenderCertificate) {
        const res = await this.renderService.renderCertificateArtifacts({
          organizationId: input.organizationId,
          design: certRenderConfig,
          orgBranding,
          data: renderData,
          signedPayloadJson,
          isTest: effectiveIsTest,
        });
        certRendered = res;
        warnings.push(...res.warnings);
      }

      if (shouldRenderBadge && badgeRenderConfig) {
        const res = await this.renderService.renderBadgeArtifacts({
          organizationId: input.organizationId,
          design: badgeRenderConfig,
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
        brandPrimaryColor: effectiveBranding.brandPrimaryColor,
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

      const uploadItems: Array<{
        key: string;
        body: Buffer;
        contentType: string;
      }> = [
        {
          key: ogImageKey,
          body: ogPng,
          contentType: "image/png",
        },
      ];

      if (certRendered && certificatePdfKey && certificatePngKey && certificateSvgKey) {
        uploadItems.push(
          {
            key: certificatePdfKey,
            body: certRendered.pdf,
            contentType: "application/pdf",
          },
          {
            key: certificatePngKey,
            body: certRendered.png,
            contentType: "image/png",
          },
          {
            key: certificateSvgKey,
            body: Buffer.from(certRendered.svg, "utf8"),
            contentType: "image/svg+xml",
          },
        );
      }

      if (badgeRendered && badgePngKey && badgeSvgKey) {
        uploadItems.push(
          {
            key: badgePngKey,
            body: badgeRendered.png,
            contentType: "image/png",
          },
          {
            key: badgeSvgKey,
            body: Buffer.from(badgeRendered.svg, "utf8"),
            contentType: "image/svg+xml",
          },
        );
      }

      if (
        this.orgStorageAccounting &&
        typeof this.orgStorageAccounting.recordBatchUploadsForOrg === "function"
      ) {
        const uploadedMetas = await Promise.all(
          uploadItems.map((item) =>
            this.storageService.upload({
              key: item.key,
              body: item.body,
              contentType: item.contentType,
            }),
          ),
        );
        await this.orgStorageAccounting.recordBatchUploadsForOrg(
          input.organizationId,
          uploadedMetas.map((meta, idx) => ({
            key: meta?.key ?? uploadItems[idx]!.key,
            sizeBytes: meta?.sizeBytes ?? Buffer.byteLength(uploadItems[idx]!.body),
            category: "artifact" as const,
          })),
        );
      } else {
        await Promise.all(
          uploadItems.map((item) =>
            this.uploadArtifactObject({
              organizationId: input.organizationId,
              key: item.key,
              body: item.body,
              contentType: item.contentType,
            }),
          ),
        );
      }

      await this.issuedCredentialRepository.updateArtifactKeys(credential.id, {
        certificatePdfKey,
        certificatePngKey,
        certificateSvgKey,
        badgePngKey,
        badgeSvgKey,
        ogImageKey,
      });

      // F035 §4.4 / AC-5: Clean up superseded previous-revision artifact keys strictly after DB commit
      const nextKeySet = new Set(
        [
          certificatePdfKey,
          certificatePngKey,
          certificateSvgKey,
          badgePngKey,
          badgeSvgKey,
          ogImageKey,
        ].filter((k): k is string => Boolean(k)),
      );
      const supersededKeys = [
        credential.certificatePdfKey,
        credential.certificatePngKey,
        credential.certificateSvgKey,
        credential.badgePngKey,
        credential.badgeSvgKey,
        credential.ogImageKey,
      ].filter((k): k is string => typeof k === "string" && k.length > 0 && !nextKeySet.has(k));
      if (supersededKeys.length > 0) {
        await Promise.all(
          supersededKeys.map((oldKey) => this.deleteArtifactObject(input.organizationId, oldKey)),
        );
      }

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
   * Accepts either `crd_...` or 12-char Base58 `publicCode`. Enforces custom-domain & workspace isolation (404),
   * portal quarantine (451), owner-only privacy fail-closed (403), revocation containment (409), and badge-PDF rejection (400).
   */
  async loadPublicDownloadArtifact(
    credentialIdOrCode: string,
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
    visibility: CredentialVisibility;
    searchEngineIndexing: boolean;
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

    const credential =
      await this.issuedCredentialRepository.findPublicByIdOrCode(credentialIdOrCode);
    if (!credential) {
      throw new NotFoundException("Credential not found.");
    }

    if (effectiveHost !== undefined && this.publicPortalService) {
      await this.publicPortalService.assertHostAccessForCredential(
        credential.organizationId,
        credential.workspaceId,
        effectiveHost,
      );
    }

    await this.assertPortalNotQuarantined(credential.organizationId);

    const visibility = (credential.visibility ?? "PUBLIC") as CredentialVisibility;
    if (visibility === "OWNER_OTP_ONLY") {
      throw new ForbiddenException({
        code: "CREDENTIAL_OWNER_ACCESS_REQUIRED",
        message: "This credential requires owner verification to view.",
      });
    }

    const effectiveStatus = computeEffectiveCredentialStatus({
      status: credential.status as CredentialStatusKey,
      validFrom: credential.validFrom,
      expiresAt: credential.expiresAt,
    });
    if (effectiveStatus === "REVOKED") {
      throw new ConflictException({
        code: "CREDENTIAL_REVOKED",
        message: "Downloads are disabled for revoked credentials.",
      });
    }
    if (effectiveStatus === "SUSPENDED") {
      throw new ConflictException({
        code: "CREDENTIAL_SUSPENDED",
        message: "Downloads are disabled while this credential is suspended.",
      });
    }
    if (effectiveStatus === "NOT_YET_VALID") {
      throw new ConflictException({
        code: "CREDENTIAL_NOT_YET_VALID",
        message: "Downloads are disabled until this credential's validFrom timestamp is reached.",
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

    const [obj, searchEngineIndexing] = await Promise.all([
      this.storageService.get(key),
      this.publicPortalService &&
      typeof this.publicPortalService.resolveCredentialSearchEngineIndexing === "function"
        ? this.publicPortalService.resolveCredentialSearchEngineIndexing({
            organizationId: credential.organizationId,
            workspaceId: credential.workspaceId,
            achievementId: credential.achievementId,
            visibility,
          })
        : Promise.resolve(visibility === "PUBLIC"),
    ]);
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
      visibility,
      searchEngineIndexing,
    };
  }

  private setPublicPreviewWebpCache(
    cacheKey: string,
    value: { body: Buffer; contentType: string; etag: string },
  ): void {
    if (this.publicPreviewWebpCache.has(cacheKey)) {
      this.publicPreviewWebpCache.delete(cacheKey);
    } else if (
      this.publicPreviewWebpCache.size >= CredentialArtifactService.MAX_PUBLIC_PREVIEW_WEBP_CACHE
    ) {
      const oldestKey = this.publicPreviewWebpCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.publicPreviewWebpCache.delete(oldestKey);
      }
    }
    this.publicPreviewWebpCache.set(cacheKey, value);
  }

  private async resolveWebpPreview(
    storageKey: string,
    revision: number,
    artifactKind: CredentialArtifactKind,
  ): Promise<{ body: Buffer; contentType: string; etag: string }> {
    const cacheKey = `${storageKey}:v${revision}:${artifactKind}:webp`;
    const cached = this.publicPreviewWebpCache.get(cacheKey);
    if (cached) {
      this.publicPreviewWebpCache.delete(cacheKey);
      this.publicPreviewWebpCache.set(cacheKey, cached);
      return cached;
    }

    const existing = this.inflightPublicPreviewWebp.get(cacheKey);
    if (existing) {
      return existing;
    }

    const work = (async () => {
      const obj = await this.storageService.get(storageKey);
      const maxWidth = artifactKind === "badge" ? 768 : 1400;
      let body: Buffer;
      let contentType: string;
      try {
        body = await sharp(obj.body)
          .resize({ width: maxWidth, withoutEnlargement: true })
          .webp({ quality: 82 })
          .toBuffer();
        contentType = "image/webp";
      } catch {
        // Defensive fallback for synthetic non-PNG buffers in unit tests.
        body = obj.body;
        contentType = "image/png";
      }
      const digest = createHash("sha256").update(body).digest("hex").slice(0, 16);
      const etag = `W/"pv-${contentType === "image/webp" ? "w" : "p"}-${digest}"`;
      const result = { body, contentType, etag };
      if (contentType === "image/webp") {
        this.setPublicPreviewWebpCache(cacheKey, result);
      }
      return result;
    })();

    this.inflightPublicPreviewWebp.set(cacheKey, work);
    try {
      return await work;
    } finally {
      this.inflightPublicPreviewWebp.delete(cacheKey);
    }
  }

  /**
   * Lifecycle-gated inline PNG/WebP preview for GET /api/public/credentials/:id/preview?artifact=certificate|badge.
   */
  async loadPublicPreviewArtifact(
    credentialIdOrCode: string,
    artifact?: string,
    effectiveHost?: string | null,
    options?: { preferWebp?: boolean },
  ): Promise<{
    body: Buffer;
    contentType: string;
    etag: string;
    visibility: CredentialVisibility;
    searchEngineIndexing: boolean;
  }> {
    const rawArtifact = artifact?.trim().toLowerCase();
    if (
      rawArtifact !== undefined &&
      rawArtifact !== "" &&
      rawArtifact !== "certificate" &&
      rawArtifact !== "badge"
    ) {
      throw new BadRequestException('artifact query parameter must be "certificate" or "badge".');
    }

    const credential =
      await this.issuedCredentialRepository.findPublicByIdOrCode(credentialIdOrCode);
    if (!credential) {
      throw new NotFoundException("Credential not found.");
    }

    if (effectiveHost !== undefined && this.publicPortalService) {
      await this.publicPortalService.assertHostAccessForCredential(
        credential.organizationId,
        credential.workspaceId,
        effectiveHost,
      );
    }

    await this.assertPortalNotQuarantined(credential.organizationId);

    const visibility = (credential.visibility ?? "PUBLIC") as CredentialVisibility;
    if (visibility === "OWNER_OTP_ONLY") {
      throw new ForbiddenException({
        code: "CREDENTIAL_OWNER_ACCESS_REQUIRED",
        message: "This credential requires owner verification to view.",
      });
    }

    const effectiveStatus = computeEffectiveCredentialStatus({
      status: credential.status as CredentialStatusKey,
      validFrom: credential.validFrom,
      expiresAt: credential.expiresAt,
    });
    if (effectiveStatus === "REVOKED") {
      throw new ConflictException({
        code: "CREDENTIAL_REVOKED",
        message: "Visual preview is disabled for revoked credentials.",
      });
    }
    if (effectiveStatus === "SUSPENDED") {
      throw new ConflictException({
        code: "CREDENTIAL_SUSPENDED",
        message: "Visual preview is disabled while this credential is suspended.",
      });
    }
    if (effectiveStatus === "NOT_YET_VALID") {
      throw new ConflictException({
        code: "CREDENTIAL_NOT_YET_VALID",
        message:
          "Visual preview is disabled until this credential's validFrom timestamp is reached.",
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

    const effectiveArtifact: CredentialArtifactKind =
      rawArtifact === "certificate"
        ? "certificate"
        : rawArtifact === "badge"
          ? "badge"
          : credential.certificatePngKey
            ? "certificate"
            : "badge";

    const searchEngineIndexingPromise =
      this.publicPortalService &&
      typeof this.publicPortalService.resolveCredentialSearchEngineIndexing === "function"
        ? this.publicPortalService.resolveCredentialSearchEngineIndexing({
            organizationId: credential.organizationId,
            workspaceId: credential.workspaceId,
            achievementId: credential.achievementId,
            visibility,
          })
        : Promise.resolve(visibility === "PUBLIC");

    if (options?.preferWebp) {
      const [webpAsset, searchEngineIndexing] = await Promise.all([
        this.resolveWebpPreview(key, credential.revision, effectiveArtifact),
        searchEngineIndexingPromise,
      ]);
      return {
        body: webpAsset.body,
        contentType: webpAsset.contentType,
        etag: webpAsset.etag,
        visibility,
        searchEngineIndexing,
      };
    }

    const [obj, searchEngineIndexing] = await Promise.all([
      this.storageService.get(key),
      searchEngineIndexingPromise,
    ]);
    const digest = createHash("sha256").update(obj.body).digest("hex").slice(0, 16);
    return {
      body: obj.body,
      contentType: "image/png",
      etag: `W/"pv-p-${digest}"`,
      visibility,
      searchEngineIndexing,
    };
  }

  /**
   * Lifecycle-gated 1200x630 OpenGraph PNG for GET /api/public/credentials/:id/og-image.
   */
  async loadPublicOgImageArtifact(
    credentialIdOrCode: string,
    effectiveHost?: string | null,
  ): Promise<{
    body: Buffer;
    contentType: string;
    visibility: CredentialVisibility;
    searchEngineIndexing: boolean;
  }> {
    const credential =
      await this.issuedCredentialRepository.findPublicByIdOrCode(credentialIdOrCode);
    if (!credential) {
      throw new NotFoundException("Credential not found.");
    }

    if (effectiveHost !== undefined && this.publicPortalService) {
      await this.publicPortalService.assertHostAccessForCredential(
        credential.organizationId,
        credential.workspaceId,
        effectiveHost,
      );
    }

    await this.assertPortalNotQuarantined(credential.organizationId);

    const visibility = (credential.visibility ?? "PUBLIC") as CredentialVisibility;
    if (visibility === "OWNER_OTP_ONLY") {
      throw new ForbiddenException({
        code: "CREDENTIAL_OWNER_ACCESS_REQUIRED",
        message: "This credential requires owner verification to view.",
      });
    }

    const effectiveStatus = computeEffectiveCredentialStatus({
      status: credential.status as CredentialStatusKey,
      validFrom: credential.validFrom,
      expiresAt: credential.expiresAt,
    });
    if (effectiveStatus === "REVOKED") {
      throw new ConflictException({
        code: "CREDENTIAL_REVOKED",
        message: "OpenGraph image is disabled for revoked credentials.",
      });
    }
    if (effectiveStatus === "SUSPENDED") {
      throw new ConflictException({
        code: "CREDENTIAL_SUSPENDED",
        message: "OpenGraph image is disabled while this credential is suspended.",
      });
    }
    if (effectiveStatus === "NOT_YET_VALID") {
      throw new ConflictException({
        code: "CREDENTIAL_NOT_YET_VALID",
        message:
          "OpenGraph image is disabled until this credential's validFrom timestamp is reached.",
      });
    }

    if (!credential.ogImageKey) {
      throw new NotFoundException("Credential OpenGraph image has not been rendered yet.");
    }

    const [obj, searchEngineIndexing] = await Promise.all([
      this.storageService.get(credential.ogImageKey),
      this.publicPortalService &&
      typeof this.publicPortalService.resolveCredentialSearchEngineIndexing === "function"
        ? this.publicPortalService.resolveCredentialSearchEngineIndexing({
            organizationId: credential.organizationId,
            workspaceId: credential.workspaceId,
            achievementId: credential.achievementId,
            visibility,
          })
        : Promise.resolve(visibility === "PUBLIC"),
    ]);
    return {
      body: obj.body,
      contentType: "image/png",
      visibility,
      searchEngineIndexing,
    };
  }
}
