import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  generatePrefixedId,
  type CredentialStandardKey,
  type DsarErasureResultDto,
  type DsarExportPayloadDto,
  type DsarRequestDto,
  type DsarRequestStatusValue,
  type DsarRequestTypeValue,
} from "@credify/helpers";
import { Prisma } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import {
  DataSubjectRequestRepository,
  type DataSubjectRequestRecord,
} from "../../database/repositories/data-subject-request.repository.js";
import { EmailDeliveryRepository } from "../../database/repositories/email-delivery.repository.js";
import { IssuedCredentialArtifactRepository } from "../../database/repositories/issued-credential-artifact.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import type { DsarEraseRequestDto } from "../../dtos/governance/governance.dto.js";
import { CredentialStandardManager } from "../../providers/credentials/credential-standard.manager.js";
import type { CredentialStatusEntryInput } from "../../providers/credentials/credential-standard-provider.interface.js";
import { EncryptionService } from "../../providers/encryption/encryption.service.js";
import { OrgStorageAccountingService } from "../../providers/storage/org-storage-accounting.service.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import { BillingService } from "../billing/billing.service.js";
import { StatusListService } from "../credentials/status-list.service.js";
import {
  computeNextMonotonicValidFrom,
  extractStoredValidFrom,
} from "../credentials/valid-from.util.js";
import { AsyncJobsService } from "../jobs/async-jobs.service.js";
import { DidService } from "../keys/did.service.js";
import { SigningKeyService } from "../keys/signing-key.service.js";
import {
  PortalUrlService,
  resolveAbsoluteCredentialAssetUrl,
  sanitizeIssuerProfileUrl,
} from "../portal/portal-url.service.js";
import { AuditLogService } from "./audit-log.service.js";

function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function buildDsarExportAad(organizationId: string, requestId: string): string {
  return `org:${organizationId}:dsar:${requestId}`;
}

@Injectable()
export class PrivacyDsarService {
  private readonly logger = new Logger(PrivacyDsarService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dsarRepository: DataSubjectRequestRepository,
    private readonly organizationRepository: OrganizationRepository,
    private readonly signingKeyService: SigningKeyService,
    private readonly statusListService: StatusListService,
    private readonly didService: DidService,
    private readonly credentialStandardManager: CredentialStandardManager,
    private readonly encryptionService: EncryptionService,
    private readonly storageService: StorageService,
    @Optional() private readonly portalUrlService?: PortalUrlService,
    @Optional() private readonly asyncJobsService?: AsyncJobsService,
    @Optional() private readonly auditLogService?: AuditLogService,
    @Optional() private readonly billingService?: BillingService,
    @Optional() private readonly orgStorageAccounting?: OrgStorageAccountingService,
    @Optional() private readonly emailDeliveryRepository?: EmailDeliveryRepository,
    @Optional()
    private readonly issuedCredentialArtifactRepository?: IssuedCredentialArtifactRepository,
  ) {}

  toDto(row: DataSubjectRequestRecord): DsarRequestDto {
    return {
      id: row.id,
      organizationId: row.organizationId,
      type: row.type as DsarRequestTypeValue,
      status: row.status as DsarRequestStatusValue,
      subjectEmailHash: row.subjectEmailHash,
      requestedByUserId: row.requestedByUserId,
      affectedCredentialsCount: row.affectedCredentialsCount,
      affectedEventsCount: row.affectedEventsCount,
      hasDownloadableExport: row.type === "EXPORT" && Boolean(row.exportStorageKey),
      errorMessage: row.errorMessage,
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private buildPublicCredentialUrl(credentialId: string): string {
    const base = this.didService.getConfiguredBaseOrigin();
    return `${base}/api/public/credentials/${encodeURIComponent(credentialId)}`;
  }

  private async resolvePortalOrigin(organizationId: string): Promise<string> {
    if (this.portalUrlService) {
      return this.portalUrlService.resolvePortalOrigin(organizationId);
    }
    const raw =
      process.env.FRONTEND_URL?.trim() || process.env.MAIN_URL?.trim() || "http://localhost:3000";
    return raw.replace(/\/+$/, "");
  }

  async listRequests(organizationId: string): Promise<{ items: DsarRequestDto[] }> {
    const rows = await this.dsarRepository.listInOrg(organizationId, 50);
    return { items: rows.map((row) => this.toDto(row)) };
  }

  /**
   * GDPR Article 15 Export (F023 §4.3, AC-5).
   * Compiles org-scoped PII, encrypts at rest via EncryptionService into private storage,
   * records DataSubjectRequest + admin-only AsyncJob (workspaceId: null) + AuditLog.
   */
  async exportRecipientData(
    organizationId: string,
    requestedByUserId: string | null,
    rawEmail: string,
  ): Promise<DsarRequestDto> {
    const normalizedEmail = normalizeEmail(rawEmail);
    if (!normalizedEmail || !normalizedEmail.includes("@")) {
      throw new BadRequestException("A valid recipient email address is required.");
    }

    const org = await this.organizationRepository.findActiveById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    if (this.billingService) {
      await this.billingService.consumeDailySafetyQuota(
        organizationId,
        "dsarExportsPerDay",
        1,
        "sync",
      );
    }

    const subjectEmailHash = sha256Hex(normalizedEmail);
    const requestId = generatePrefixedId("dsr");
    const exportStorageKey = `private/dsar/${organizationId}/${requestId}.enc`;
    const portalOrigin = await this.resolvePortalOrigin(organizationId);

    const [credentials, lmsEvents, orgInvites, emailDeliveries] = await Promise.all([
      this.prisma.issuedCredential.findMany({
        where: {
          organizationId,
          recipientEmailHash: subjectEmailHash,
          recipientEmail: { equals: normalizedEmail, mode: "insensitive" },
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          publicCode: true,
          workspaceId: true,
          standardType: true,
          status: true,
          revision: true,
          recipientName: true,
          recipientEmail: true,
          achievementName: true,
          achievementDescription: true,
          achievementType: true,
          achievementMetadataJson: true,
          subjectMetadataJson: true,
          issuedAt: true,
          validFrom: true,
          statusMode: true,
          expiresAt: true,
          revokedAt: true,
          revocationReason: true,
          suspendedAt: true,
          suspensionReason: true,
          firstViewedAt: true,
          claimedAt: true,
          erasedAt: true,
          customFieldsJson: true,
          evidenceJson: true,
        },
      }),
      this.prisma.lmsIssuanceEvent.findMany({
        where: {
          organizationId,
          recipientEmail: { equals: normalizedEmail, mode: "insensitive" },
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          workspaceId: true,
          ruleId: true,
          triggerSource: true,
          status: true,
          recipientEmail: true,
          recipientName: true,
          scorePct: true,
          credentialId: true,
          createdAt: true,
        },
      }),
      this.prisma.orgInvite.findMany({
        where: {
          organizationId,
          email: { equals: normalizedEmail, mode: "insensitive" },
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          email: true,
          acceptedAt: true,
          revokedAt: true,
          expiresAt: true,
          createdAt: true,
        },
      }),
      this.emailDeliveryRepository
        ? this.emailDeliveryRepository.listForDsarExport(organizationId, subjectEmailHash)
        : Promise.resolve([]),
    ]);

    const payload: DsarExportPayloadDto = {
      schemaVersion: "1.0",
      exportedAt: new Date().toISOString(),
      requestId,
      organization: {
        id: org.id,
        name: org.name,
        slug: org.slug,
      },
      subjectEmail: normalizedEmail,
      subjectEmailHash,
      credentials: credentials.map((c) => ({
        id: c.id,
        workspaceId: c.workspaceId,
        standardType: c.standardType,
        status: c.status,
        statusMode: c.statusMode ?? "REVOCATION_ONLY",
        revision: c.revision,
        recipientName: c.recipientName,
        recipientEmail: c.recipientEmail,
        achievementName: c.achievementName,
        achievementDescription: c.achievementDescription,
        achievementType: c.achievementType ?? null,
        achievementMetadata:
          c.achievementMetadataJson &&
          typeof c.achievementMetadataJson === "object" &&
          !Array.isArray(c.achievementMetadataJson)
            ? (c.achievementMetadataJson as DsarExportPayloadDto["credentials"][number]["achievementMetadata"])
            : null,
        subjectMetadata:
          c.subjectMetadataJson &&
          typeof c.subjectMetadataJson === "object" &&
          !Array.isArray(c.subjectMetadataJson)
            ? (c.subjectMetadataJson as DsarExportPayloadDto["credentials"][number]["subjectMetadata"])
            : null,
        portalUrl: `${portalOrigin}/c/${encodeURIComponent(c.publicCode)}`,
        issuedAt: c.issuedAt.toISOString(),
        validFrom: (c.validFrom ?? c.issuedAt).toISOString(),
        expiresAt: c.expiresAt ? c.expiresAt.toISOString() : null,
        revokedAt: c.revokedAt ? c.revokedAt.toISOString() : null,
        revocationReason: c.revocationReason,
        suspendedAt: c.suspendedAt ? c.suspendedAt.toISOString() : null,
        suspensionReason: c.suspensionReason ?? null,
        firstViewedAt: c.firstViewedAt ? c.firstViewedAt.toISOString() : null,
        claimedAt: c.claimedAt ? c.claimedAt.toISOString() : null,
        erasedAt: c.erasedAt ? c.erasedAt.toISOString() : null,
        customFields:
          c.customFieldsJson &&
          typeof c.customFieldsJson === "object" &&
          !Array.isArray(c.customFieldsJson)
            ? (c.customFieldsJson as Record<string, unknown>)
            : null,
        evidence: Array.isArray(c.evidenceJson) ? (c.evidenceJson as unknown[]) : null,
      })),
      lmsIssuanceEvents: lmsEvents.map((e) => ({
        id: e.id,
        workspaceId: e.workspaceId,
        ruleId: e.ruleId,
        triggerSource: e.triggerSource,
        status: e.status,
        recipientEmail: e.recipientEmail,
        recipientName: e.recipientName,
        scorePct: e.scorePct,
        credentialId: e.credentialId,
        createdAt: e.createdAt.toISOString(),
      })),
      organizationInvites: orgInvites.map((inv) => ({
        id: inv.id,
        email: inv.email,
        acceptedAt: inv.acceptedAt ? inv.acceptedAt.toISOString() : null,
        revokedAt: inv.revokedAt ? inv.revokedAt.toISOString() : null,
        expiresAt: inv.expiresAt.toISOString(),
        createdAt: inv.createdAt.toISOString(),
      })),
      emailDeliveries: emailDeliveries.map((d) => ({
        id: d.id,
        credentialId: d.credentialId,
        kind: d.kind,
        provider: d.provider,
        status: d.status,
        sentAt: d.sentAt ? d.sentAt.toISOString() : null,
        deliveredAt: d.deliveredAt ? d.deliveredAt.toISOString() : null,
        openedAt: d.openedAt ? d.openedAt.toISOString() : null,
        bouncedAt: d.bouncedAt ? d.bouncedAt.toISOString() : null,
        complainedAt: d.complainedAt ? d.complainedAt.toISOString() : null,
      })),
    };

    const plaintext = JSON.stringify(payload, null, 2);
    const encryptedEnvelope = await this.encryptionService.encrypt(
      plaintext,
      buildDsarExportAad(organizationId, requestId),
    );

    const exportBody = Buffer.from(encryptedEnvelope, "utf8");
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.uploadForOrg({
        organizationId,
        category: "dsar_export",
        key: exportStorageKey,
        body: exportBody,
        contentType: "application/octet-stream",
      });
    } else {
      await this.storageService.upload({
        key: exportStorageKey,
        body: exportBody,
        contentType: "application/octet-stream",
      });
    }

    const affectedEventsCount = lmsEvents.length + orgInvites.length + emailDeliveries.length;
    const record = await this.dsarRepository.create({
      id: requestId,
      organizationId,
      type: "EXPORT",
      status: "COMPLETED",
      subjectEmailHash,
      requestedByUserId,
      affectedCredentialsCount: credentials.length,
      affectedEventsCount,
      exportStorageKey,
      completedAt: new Date(),
    });

    if (this.asyncJobsService) {
      await this.asyncJobsService
        .createJob({
          organizationId,
          workspaceId: null,
          type: "DATA_EXPORT",
          status: "SUCCEEDED",
          isTest: false,
          resourceType: "dsar_request",
          resourceId: requestId,
          title: `GDPR DSAR Export (${subjectEmailHash.slice(0, 12)})`,
          progressCurrent: 1,
          progressTotal: 1,
          createdByUserId: requestedByUserId,
          metadataJson: {
            subjectEmailHash,
            affectedCredentialsCount: credentials.length,
            affectedEventsCount,
          },
          initialStep: {
            step: "completed",
            status: "ok",
            message: `Encrypted GDPR export archive generated (${credentials.length} credentials, ${affectedEventsCount} events/invites).`,
          },
        })
        .catch(() => undefined);
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.PRIVACY_DSAR_EXPORTED,
      resourceType: "dsar_request",
      resourceId: requestId,
      metadata: {
        subjectEmailHash,
        affectedCredentialsCount: credentials.length,
        affectedEventsCount,
      },
    });

    return this.toDto(record);
  }

  /**
   * Streams decrypted GDPR Article 15 JSON archive uniformly across local/s3/gcs.
   */
  async downloadExport(
    organizationId: string,
    requestId: string,
  ): Promise<{ filename: string; json: string }> {
    const record = await this.dsarRepository.findByIdInOrg(organizationId, requestId);
    if (!record || record.type !== "EXPORT" || !record.exportStorageKey) {
      throw new NotFoundException("DSAR export archive not found or expired.");
    }

    const stored = await this.storageService.get(record.exportStorageKey);
    const decrypted = await this.encryptionService.decrypt(
      stored.body.toString("utf8"),
      buildDsarExportAad(organizationId, requestId),
    );

    return {
      filename: `dsar-export-${requestId}.json`,
      json: decrypted,
    };
  }

  private escapeRegex(raw: string): string {
    return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  private scrubStringEmail(
    raw: string,
    normalizedEmail: string,
    emailRegex: RegExp,
  ): {
    value: string;
    dirty: boolean;
  } {
    if (!raw.toLowerCase().includes(normalizedEmail)) {
      return { value: raw, dirty: false };
    }
    return { value: raw.replace(emailRegex, "[REDACTED]"), dirty: true };
  }

  private async overwriteOrgStorageObject(input: {
    organizationId: string;
    category: "batch" | "roster";
    key: string;
    body: Buffer;
    contentType: string;
  }): Promise<void> {
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.uploadForOrg({
        organizationId: input.organizationId,
        category: input.category,
        enforceQuota: false,
        key: input.key,
        body: input.body,
        contentType: input.contentType,
      });
    } else {
      await this.storageService.upload({
        key: input.key,
        body: input.body,
        contentType: input.contentType,
      });
    }
  }

  private async deleteOrgStorageObject(organizationId: string, key: string): Promise<void> {
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.deleteForOrg(organizationId, key);
    } else {
      await this.storageService.delete(key);
    }
  }

  private scrubBatchErrorsArray(
    rawErrors: unknown,
    normalizedEmail: string,
    emailRegex: RegExp,
  ): { scrubbed: unknown[]; dirty: boolean } {
    if (!Array.isArray(rawErrors)) {
      return { scrubbed: [], dirty: false };
    }
    let dirty = false;
    const scrubbed = rawErrors.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return entry;
      }
      const rec = { ...(entry as Record<string, unknown>) };
      let entryMatched = false;
      if (
        typeof rec.recipientEmail === "string" &&
        normalizeEmail(rec.recipientEmail) === normalizedEmail
      ) {
        rec.recipientEmail = "[REDACTED]";
        entryMatched = true;
        dirty = true;
      }
      if (typeof rec.recipientName === "string" && entryMatched) {
        rec.recipientName = "Redacted Recipient";
      }
      if (typeof rec.reason === "string") {
        const res = this.scrubStringEmail(rec.reason, normalizedEmail, emailRegex);
        if (res.dirty) {
          rec.reason = res.value;
          dirty = true;
        }
      }
      return rec;
    });
    return { scrubbed, dirty };
  }

  private async scrubBatchStorageFiles(
    organizationId: string,
    batch: { id: string; itemsStorageKey: string; errorsStorageKey: string | null },
    normalizedEmail: string,
    emailRegex: RegExp,
  ): Promise<boolean> {
    let anyScrubbed = false;

    if (typeof this.storageService?.get !== "function") {
      return false;
    }

    // 1. Scrub IssuanceBatch.itemsStorageKey JSON array in place (preserving NOT NULL storage key)
    try {
      const obj = await this.storageService.get(batch.itemsStorageKey);
      const rawText = obj.body.toString("utf8");
      if (rawText.toLowerCase().includes(normalizedEmail)) {
        const parsed = JSON.parse(rawText) as unknown;
        if (Array.isArray(parsed)) {
          let dirty = false;
          const scrubbedItems = parsed.map((entry) => {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
              return entry;
            }
            const rec = { ...(entry as Record<string, unknown>) };
            const emailMatches =
              typeof rec.recipientEmail === "string" &&
              normalizeEmail(rec.recipientEmail) === normalizedEmail;
            if (emailMatches) {
              rec.recipientEmail = "[REDACTED]";
              if (typeof rec.recipientName === "string") {
                rec.recipientName = "Redacted Recipient";
              }
              delete rec.customFields;
              delete rec.evidence;
              delete rec.subjectMetadata;
              dirty = true;
            }
            return rec;
          });
          if (dirty) {
            await this.overwriteOrgStorageObject({
              organizationId,
              category: "batch",
              key: batch.itemsStorageKey,
              body: Buffer.from(JSON.stringify(scrubbedItems), "utf8"),
              contentType: "application/json",
            });
            anyScrubbed = true;
          }
        }
      }
    } catch (err) {
      this.logger.warn(
        `DSAR batch itemsStorageKey scrub skipped for "${batch.itemsStorageKey}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // 2. Scrub IssuanceBatch.errorsStorageKey JSON array in place if present
    if (batch.errorsStorageKey) {
      try {
        const obj = await this.storageService.get(batch.errorsStorageKey);
        const rawText = obj.body.toString("utf8");
        if (rawText.toLowerCase().includes(normalizedEmail)) {
          const parsed = JSON.parse(rawText) as unknown;
          const { scrubbed, dirty } = this.scrubBatchErrorsArray(
            parsed,
            normalizedEmail,
            emailRegex,
          );
          if (dirty) {
            await this.overwriteOrgStorageObject({
              organizationId,
              category: "batch",
              key: batch.errorsStorageKey,
              body: Buffer.from(JSON.stringify(scrubbed), "utf8"),
              contentType: "application/json",
            });
            anyScrubbed = true;
          }
        }
      } catch (err) {
        this.logger.warn(
          `DSAR batch errorsStorageKey scrub skipped for "${batch.errorsStorageKey}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return anyScrubbed;
  }

  private async scrubRosterPreflights(
    organizationId: string,
    normalizedEmail: string,
    emailRegex: RegExp,
    now: Date,
  ): Promise<number> {
    if (
      !this.prisma.rosterPreflight ||
      typeof this.prisma.rosterPreflight.findMany !== "function"
    ) {
      return 0;
    }

    const PAGE_SIZE = 50;
    let cursorId: string | undefined;
    let scrubbedPreflightsCount = 0;

    while (true) {
      const preflights = await this.prisma.rosterPreflight.findMany({
        where: {
          organizationId,
          ...(cursorId ? { id: { gt: cursorId } } : {}),
        },
        orderBy: { id: "asc" },
        take: PAGE_SIZE,
        select: {
          id: true,
          status: true,
          rawStorageKey: true,
          overflowPreviewsStorageKey: true,
          rowOverridesJson: true,
        },
      });
      if (preflights.length === 0) {
        break;
      }

      for (const preflight of preflights) {
        let overridesDirty = false;
        let nextOverrides: Record<string, unknown> | null = null;
        if (
          preflight.rowOverridesJson &&
          typeof preflight.rowOverridesJson === "object" &&
          !Array.isArray(preflight.rowOverridesJson)
        ) {
          const rawOverrides = preflight.rowOverridesJson as Record<string, unknown>;
          const updatedOverrides: Record<string, unknown> = {};
          for (const [rowKey, rawEntry] of Object.entries(rawOverrides)) {
            if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
              updatedOverrides[rowKey] = rawEntry;
              continue;
            }
            const rec = { ...(rawEntry as Record<string, unknown>) };
            let entryMatched = false;
            for (const [field, val] of Object.entries(rec)) {
              if (typeof val === "string" && val.toLowerCase().includes(normalizedEmail)) {
                rec[field] =
                  normalizeEmail(val) === normalizedEmail
                    ? "[REDACTED]"
                    : val.replace(emailRegex, "[REDACTED]");
                entryMatched = true;
              }
            }
            if (entryMatched) {
              if (typeof rec.recipientName === "string") {
                rec.recipientName = "Redacted Recipient";
              }
              overridesDirty = true;
            }
            updatedOverrides[rowKey] = rec;
          }
          nextOverrides = updatedOverrides;
        }

        let rawBlobContainsPii = false;
        if (typeof this.storageService?.get === "function") {
          try {
            const rawObj = await this.storageService.get(preflight.rawStorageKey);
            if (rawObj.body.toString("utf8").toLowerCase().includes(normalizedEmail)) {
              rawBlobContainsPii = true;
            }
          } catch {
            // Ignore missing/already-expired raw staging objects
          }
        }

        if (overridesDirty || rawBlobContainsPii) {
          const tombstone = Buffer.from(
            JSON.stringify({
              headers: [],
              rows: [],
              redactedByDsar: true,
              redactedAt: now.toISOString(),
            }),
            "utf8",
          );
          try {
            await this.overwriteOrgStorageObject({
              organizationId,
              category: "roster",
              key: preflight.rawStorageKey,
              body: tombstone,
              contentType: "application/json",
            });
          } catch (err) {
            this.logger.warn(
              `DSAR roster tombstone upload failed for "${preflight.rawStorageKey}": ${err instanceof Error ? err.message : String(err)}`,
            );
          }

          if (preflight.overflowPreviewsStorageKey) {
            try {
              await this.deleteOrgStorageObject(
                organizationId,
                preflight.overflowPreviewsStorageKey,
              );
            } catch (err) {
              this.logger.warn(
                `DSAR roster overflow preview delete failed for "${preflight.overflowPreviewsStorageKey}": ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }

          await this.prisma.rosterPreflight.update({
            where: { id: preflight.id },
            data: {
              ...(overridesDirty && nextOverrides
                ? { rowOverridesJson: nextOverrides as unknown as Prisma.InputJsonValue }
                : {}),
              overflowPreviewsStorageKey: null,
              ...(preflight.status === "STAGED" ? { status: "EXPIRED" } : {}),
            },
            select: { id: true },
          });
          scrubbedPreflightsCount += 1;
        }
      }

      cursorId = preflights[preflights.length - 1]!.id;
      if (preflights.length < PAGE_SIZE) {
        break;
      }
    }

    return scrubbedPreflightsCount;
  }

  /**
   * GDPR Article 17 OBv3-Safe Right-to-Erasure (F023 §4.3, F039 §4.5, AC-6, Law #5).
   * Irreversibly scrubs plaintext recipient PII across IssuedCredential (in bounded chunks of 10
   * with out-of-tx cryptographic re-signing + optimistic CAS), LmsIssuanceEvent, OrgInvite,
   * IssuanceBatch (DB errorsJson + StorageService items/errors JSON), RosterPreflight (overrides +
   * StorageService staging blobs), LearnerCredentialVisibility, and AppleWalletDeviceRegistration,
   * preserving original issuerDid and revocation/status lists (deletedAt remains null), and deletes
   * rendered binary artifacts strictly post-commit.
   */
  async eraseRecipientData(
    organizationId: string,
    requestedByUserId: string | null,
    dto: DsarEraseRequestDto,
  ): Promise<DsarErasureResultDto> {
    const normalizedEmail = normalizeEmail(dto.email);
    const normalizedConfirm = normalizeEmail(dto.confirmEmail);
    if (!normalizedEmail || normalizedEmail !== normalizedConfirm) {
      throw new BadRequestException("confirmEmail must exactly match email.");
    }

    const org = await this.organizationRepository.findActiveById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const subjectEmailHash = sha256Hex(normalizedEmail);
    const dsarReq = await this.dsarRepository.create({
      organizationId,
      type: "ERASURE",
      status: "PROCESSING",
      subjectEmailHash,
      requestedByUserId,
    });

    const oldArtifactKeys: string[] = [];
    let erasedCredentialsCount = 0;
    let scrubbedLmsEventsCount = 0;
    let scrubbedOrgInvitesCount = 0;
    let scrubbedBatchErrorsCount = 0;
    let scrubbedRosterPreflightsCount = 0;

    try {
      // Cache signing material once per distinct (issuerDid, algorithm) strictly OUTSIDE any DB tx
      let didFallbackWarningCount = 0;
      const signingKeyCache = new Map<
        string,
        {
          material: Awaited<ReturnType<SigningKeyService["getActiveSigningMaterial"]>>;
          didFallbackUsed: boolean;
        }
      >();
      const getSigningKeyForCredential = async (
        issuerDid: string | null | undefined,
        algorithm: "Ed25519" | "P-256",
      ) => {
        const cacheKey = `${issuerDid ?? "__active__"}::${algorithm}`;
        const cached = signingKeyCache.get(cacheKey);
        if (cached) {
          if (cached.didFallbackUsed) {
            didFallbackWarningCount += 1;
          }
          return cached.material;
        }
        let resolved: Awaited<ReturnType<SigningKeyService["getActiveSigningMaterial"]>>;
        let didFallbackUsed = false;
        if (issuerDid && typeof this.signingKeyService.getSigningMaterialForDid === "function") {
          const res = await this.signingKeyService.getSigningMaterialForDid(
            organizationId,
            issuerDid,
            undefined,
            algorithm,
          );
          resolved = res.material;
          didFallbackUsed = Boolean(res.didFallbackUsed);
          if (didFallbackUsed) {
            didFallbackWarningCount += 1;
          }
        } else {
          resolved = await this.signingKeyService.getActiveSigningMaterial(
            organizationId,
            undefined,
            algorithm,
          );
        }
        signingKeyCache.set(cacheKey, { material: resolved, didFallbackUsed });
        return resolved;
      };

      const baseOrigin = this.didService.getConfiguredBaseOrigin();
      const issuerProfileUrl = this.portalUrlService
        ? await this.portalUrlService.resolveIssuerProfileUrl(organizationId, org.issuerWebsiteUrl)
        : (sanitizeIssuerProfileUrl(org.issuerWebsiteUrl) ??
          sanitizeIssuerProfileUrl(
            process.env.FRONTEND_URL?.trim() || process.env.MAIN_URL?.trim(),
          ));
      const issuerImageUrl = resolveAbsoluteCredentialAssetUrl(org.logoUrl, baseOrigin);
      const now = new Date();
      const emailPlaceholder = `erased-${subjectEmailHash.slice(0, 16)}@erased.invalid`;
      const emailRegex = new RegExp(this.escapeRegex(normalizedEmail), "gi");

      const CREDENTIAL_SELECT = {
        id: true,
        issuerDid: true,
        standardType: true,
        proofFormat: true,
        cryptosuite: true,
        mandatoryPointersJson: true,
        revision: true,
        achievementId: true,
        statusMode: true,
        statusListId: true,
        statusListIndex: true,
        suspensionStatusListId: true,
        suspensionStatusListIndex: true,
        suspendedAt: true,
        suspensionReason: true,
        achievementName: true,
        achievementDescription: true,
        achievementCriteriaNarrative: true,
        achievementImageUrl: true,
        achievementType: true,
        achievementMetadataJson: true,
        signedPayloadJson: true,
        issuedAt: true,
        validFrom: true,
        expiresAt: true,
        erasedAt: true,
        certificatePdfKey: true,
        certificatePngKey: true,
        certificateSvgKey: true,
        badgePngKey: true,
        badgeSvgKey: true,
        ogImageKey: true,
      } as const;

      const buildRedactedUpdate = async (cred: {
        id: string;
        issuerDid?: string | null;
        standardType: string;
        proofFormat?: string | null;
        cryptosuite?: string | null;
        mandatoryPointersJson?: unknown;
        revision: number;
        achievementId?: string | null;
        statusListId: string | null;
        statusListIndex: number | null;
        suspensionStatusListId?: string | null;
        suspensionStatusListIndex?: number | null;
        achievementName: string;
        achievementDescription: string;
        achievementCriteriaNarrative: string | null;
        achievementImageUrl: string | null;
        achievementType?: string | null;
        achievementMetadataJson?: unknown;
        signedPayloadJson: unknown;
        issuedAt: Date;
        validFrom?: Date | null;
        expiresAt: Date | null;
      }) => {
        const nextIdentitySalt = randomBytes(16).toString("hex");
        const anonymizedEmail = `erased-${sha256Hex(cred.id).slice(0, 16)}@erased.invalid`;
        const anonymizedName = "Redacted Recipient";
        const normalizedAchievementImageUrl = resolveAbsoluteCredentialAssetUrl(
          cred.achievementImageUrl,
          baseOrigin,
        );

        const credCryptosuite =
          cred.cryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : "eddsa-rdfc-2022";
        const signingKey = await getSigningKeyForCredential(
          cred.issuerDid,
          credCryptosuite === "ecdsa-sd-2023" ? "P-256" : "Ed25519",
        );
        const storedMandatoryPointers = Array.isArray(cred.mandatoryPointersJson)
          ? cred.mandatoryPointersJson.filter((p): p is string => typeof p === "string")
          : undefined;

        const provider = this.credentialStandardManager.getProvider(
          cred.standardType as CredentialStandardKey,
        );
        const statusEntries: CredentialStatusEntryInput[] = [];
        if (cred.statusListId !== null && cred.statusListIndex !== null) {
          const revocationListUrl = this.statusListService.buildStatusListUrl(
            org.id,
            cred.statusListId,
          );
          statusEntries.push({
            id: `${revocationListUrl}#${cred.statusListIndex}`,
            statusListCredential: revocationListUrl,
            statusListIndex: String(cred.statusListIndex),
            statusPurpose: "revocation",
          });
        }
        if (cred.suspensionStatusListId != null && cred.suspensionStatusListIndex != null) {
          const suspensionListUrl = this.statusListService.buildStatusListUrl(
            org.id,
            cred.suspensionStatusListId,
          );
          statusEntries.push({
            id: `${suspensionListUrl}#${cred.suspensionStatusListIndex}`,
            statusListCredential: suspensionListUrl,
            statusListIndex: String(cred.suspensionStatusListIndex),
            statusPurpose: "suspension",
          });
        }
        const credentialUri = this.buildPublicCredentialUrl(cred.id);
        const prevValidFrom = extractStoredValidFrom(
          cred.signedPayloadJson,
          cred.validFrom ?? cred.issuedAt,
        );
        let nextValidFrom: Date;
        if (prevValidFrom.getTime() > now.getTime()) {
          const bumpedMs = prevValidFrom.getTime() + 1;
          if (cred.expiresAt !== null && bumpedMs >= cred.expiresAt.getTime()) {
            nextValidFrom =
              prevValidFrom.getTime() < cred.expiresAt.getTime() - 1
                ? new Date(cred.expiresAt.getTime() - 1)
                : prevValidFrom;
          } else {
            nextValidFrom = new Date(bumpedMs);
          }
        } else {
          nextValidFrom = await computeNextMonotonicValidFrom({
            previousValidFrom: prevValidFrom,
            expiresAt: cred.expiresAt,
          });
        }

        const achievementMetadata =
          cred.achievementMetadataJson &&
          typeof cred.achievementMetadataJson === "object" &&
          !Array.isArray(cred.achievementMetadataJson)
            ? (cred.achievementMetadataJson as Record<string, unknown>)
            : null;

        // Preserve non-PII achievement.id from signedPayloadJson (falling back to canonical HTTPS URI)
        const signedDoc =
          cred.signedPayloadJson &&
          typeof cred.signedPayloadJson === "object" &&
          !Array.isArray(cred.signedPayloadJson)
            ? (cred.signedPayloadJson as Record<string, unknown>)
            : null;
        const signedSubject =
          signedDoc?.credentialSubject &&
          typeof signedDoc.credentialSubject === "object" &&
          !Array.isArray(signedDoc.credentialSubject)
            ? (signedDoc.credentialSubject as Record<string, unknown>)
            : null;
        const signedAchievement =
          signedSubject?.achievement &&
          typeof signedSubject.achievement === "object" &&
          !Array.isArray(signedSubject.achievement)
            ? (signedSubject.achievement as Record<string, unknown>)
            : null;
        const preservedAchievementId =
          typeof signedAchievement?.id === "string" && signedAchievement.id.trim().length > 0
            ? signedAchievement.id.trim()
            : typeof achievementMetadata?.externalAchievementId === "string" &&
                achievementMetadata.externalAchievementId.trim().length > 0
              ? achievementMetadata.externalAchievementId.trim()
              : cred.achievementId
                ? `${baseOrigin}/api/public/achievements/${encodeURIComponent(cred.achievementId)}`
                : `${baseOrigin}/api/public/credentials/${encodeURIComponent(cred.id)}/achievement`;

        const envelope = await provider.sign({
          credentialId: cred.id,
          credentialUri,
          refreshServiceUrl: credentialUri,
          cryptosuite: credCryptosuite,
          ...(storedMandatoryPointers
            ? {
                mandatoryPointers: storedMandatoryPointers,
                ignoreMissingMandatoryPointers: true,
              }
            : {}),
          issuer: {
            did: signingKey.issuerDid,
            name: org.name,
            ...(issuerProfileUrl ? { url: issuerProfileUrl } : {}),
            ...(issuerImageUrl ? { imageUrl: issuerImageUrl } : {}),
          },
          subject: {
            recipientName: anonymizedName,
            recipientEmail: anonymizedEmail,
            identitySalt: nextIdentitySalt,
            achievementId: preservedAchievementId,
            achievementName: cred.achievementName,
            achievementDescription: cred.achievementDescription,
            ...(cred.achievementCriteriaNarrative
              ? { achievementCriteriaNarrative: cred.achievementCriteriaNarrative }
              : {}),
            ...(normalizedAchievementImageUrl
              ? { achievementImageUrl: normalizedAchievementImageUrl }
              : {}),
            ...(cred.achievementType ? { achievementType: cred.achievementType } : {}),
            ...(achievementMetadata
              ? {
                  achievementMetadata:
                    achievementMetadata as DsarExportPayloadDto["credentials"][number]["achievementMetadata"] &
                      object,
                }
              : {}),
            awardedAt: cred.issuedAt,
            issuedAt: cred.issuedAt,
            validFrom: nextValidFrom,
            ...(cred.expiresAt ? { expiresAt: cred.expiresAt } : {}),
            statusEntries,
          },
          signingKey,
        });

        // Law #5: NEVER touch status, statusMode, statusListId, statusListIndex, suspensionStatusListId,
        // suspensionStatusListIndex, suspendedAt, suspensionReason, revokedAt, revocationReason, or deletedAt!
        return {
          signingKeyId: signingKey.keyId,
          issuerDid: signingKey.issuerDid,
          proofFormat: envelope.proofFormat ?? cred.proofFormat ?? "DATA_INTEGRITY",
          recipientName: anonymizedName,
          recipientEmail: anonymizedEmail,
          recipientEmailHash: sha256Hex(`erased:${cred.id}`),
          identitySalt: envelope.identitySalt,
          customFieldsJson: Prisma.JsonNull,
          evidenceJson: Prisma.JsonNull,
          subjectMetadataJson: Prisma.JsonNull,
          claimedAt: null,
          mandatoryPointersJson:
            envelope.mandatoryPointers && envelope.mandatoryPointers.length > 0
              ? (envelope.mandatoryPointers as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          signedPayloadJson: envelope.signedPayloadJson
            ? (envelope.signedPayloadJson as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          signedPayloadCompact: envelope.signedPayloadCompact ?? null,
          publicSignedPayloadJson: envelope.publicSignedPayloadJson
            ? (envelope.publicSignedPayloadJson as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          proofSummaryJson: envelope.proofSummaryJson as Prisma.InputJsonValue,
          validFrom: nextValidFrom,
          revision: cred.revision + 1,
          erasedAt: now,
          certificatePdfKey: null,
          certificatePngKey: null,
          certificateSvgKey: null,
          badgePngKey: null,
          badgeSvgKey: null,
          ogImageKey: null,
        };
      };

      // Step 1: Process matching credentials in bounded chunks of 10 with signing OUTSIDE DB tx
      // and optimistic CAS commits (retrying up to 2x on concurrent patchCredential races).
      const CHUNK_SIZE = 10;
      const MAX_CAS_RETRIES = 2;
      let credCursorId: string | undefined;

      while (true) {
        const chunk = await this.prisma.issuedCredential.findMany({
          where: {
            organizationId,
            recipientEmailHash: subjectEmailHash,
            recipientEmail: { equals: normalizedEmail, mode: "insensitive" },
            erasedAt: null,
            ...(credCursorId ? { id: { gt: credCursorId } } : {}),
          },
          orderBy: { id: "asc" },
          take: CHUNK_SIZE,
          select: CREDENTIAL_SELECT,
        });
        if (chunk.length === 0) {
          break;
        }

        // Pre-warm distinct (issuerDid, algorithm) signing keys once per chunk
        for (const cred of chunk) {
          const alg = cred.cryptosuite === "ecdsa-sd-2023" ? "P-256" : "Ed25519";
          await getSigningKeyForCredential(cred.issuerDid, alg);
        }

        const chunkErasedIds: string[] = [];
        for (const initialCred of chunk) {
          let current = initialCred;
          let committed = false;

          for (let attempt = 0; attempt <= MAX_CAS_RETRIES; attempt += 1) {
            const updateData = await buildRedactedUpdate(current);
            const casRes = await this.prisma.issuedCredential.updateMany({
              where: {
                id: current.id,
                organizationId,
                revision: current.revision,
                erasedAt: null,
              },
              data: updateData,
            });
            if (casRes.count > 0) {
              committed = true;
              chunkErasedIds.push(current.id);
              if (current.certificatePdfKey) oldArtifactKeys.push(current.certificatePdfKey);
              if (current.certificatePngKey) oldArtifactKeys.push(current.certificatePngKey);
              if (current.certificateSvgKey) oldArtifactKeys.push(current.certificateSvgKey);
              if (current.badgePngKey) oldArtifactKeys.push(current.badgePngKey);
              if (current.badgeSvgKey) oldArtifactKeys.push(current.badgeSvgKey);
              if (current.ogImageKey) oldArtifactKeys.push(current.ogImageKey);
              break;
            }

            // Re-read latest credential state if concurrent PATCH bumped revision
            const refreshed = await this.prisma.issuedCredential.findUnique({
              where: { id: current.id },
              select: CREDENTIAL_SELECT,
            });
            if (!refreshed || refreshed.erasedAt !== null) {
              committed = true;
              break;
            }
            current = refreshed;
          }

          if (!committed) {
            throw new Error(
              `Concurrent modification prevented GDPR erasure of credential "${initialCred.id}" after ${MAX_CAS_RETRIES + 1} attempts.`,
            );
          }
        }

        if (chunkErasedIds.length > 0) {
          erasedCredentialsCount += chunkErasedIds.length;
          await this.prisma.$transaction(
            async (tx) => {
              await tx.learnerCredentialVisibility.deleteMany({
                where: { credentialId: { in: chunkErasedIds } },
              });
              await tx.appleWalletDeviceRegistration.deleteMany({
                where: { credentialId: { in: chunkErasedIds } },
              });
              if (this.issuedCredentialArtifactRepository) {
                const artifactKeys =
                  await this.issuedCredentialArtifactRepository.collectAndClearStorageKeysByCredentialIds(
                    organizationId,
                    chunkErasedIds,
                    tx,
                  );
                oldArtifactKeys.push(...artifactKeys);
              }
            },
            { maxWait: 10_000, timeout: 15_000 },
          );
        }

        credCursorId = chunk[chunk.length - 1]!.id;
        if (chunk.length < CHUNK_SIZE) {
          break;
        }
      }

      // Step 2: Paginate IssuanceBatch rows outside DB tx — scrub DB errorsJson + StorageService files
      if (this.prisma.issuanceBatch && typeof this.prisma.issuanceBatch.findMany === "function") {
        const BATCH_PAGE_SIZE = 50;
        let batchCursorId: string | undefined;

        while (true) {
          const batches = await this.prisma.issuanceBatch.findMany({
            where: {
              organizationId,
              ...(batchCursorId ? { id: { gt: batchCursorId } } : {}),
            },
            orderBy: { id: "asc" },
            take: BATCH_PAGE_SIZE,
            select: {
              id: true,
              errorsJson: true,
              itemsStorageKey: true,
              errorsStorageKey: true,
            },
          });
          if (batches.length === 0) {
            break;
          }

          for (const batch of batches) {
            let batchDirty = false;
            if (Array.isArray(batch.errorsJson)) {
              const { scrubbed, dirty } = this.scrubBatchErrorsArray(
                batch.errorsJson,
                normalizedEmail,
                emailRegex,
              );
              if (dirty) {
                await this.prisma.issuanceBatch.update({
                  where: { id: batch.id },
                  data: { errorsJson: scrubbed as unknown as Prisma.InputJsonValue },
                  select: { id: true },
                });
                batchDirty = true;
              }
            }

            const storageDirty = await this.scrubBatchStorageFiles(
              organizationId,
              batch,
              normalizedEmail,
              emailRegex,
            );
            if (batchDirty || storageDirty) {
              scrubbedBatchErrorsCount += 1;
            }
          }

          batchCursorId = batches[batches.length - 1]!.id;
          if (batches.length < BATCH_PAGE_SIZE) {
            break;
          }
        }
      }

      // Step 3: Scrub RosterPreflight overrides & staging storage blobs outside DB tx
      scrubbedRosterPreflightsCount = await this.scrubRosterPreflights(
        organizationId,
        normalizedEmail,
        emailRegex,
        now,
      );

      // Step 4: Fast atomic DB transaction for LMS events, OrgInvites, EmailDelivery, DSAR completion, and AuditLog
      const completedReq = await this.prisma.$transaction(
        async (tx) => {
          const lmsRes = await tx.lmsIssuanceEvent.updateMany({
            where: {
              organizationId,
              recipientEmail: { equals: normalizedEmail, mode: "insensitive" },
            },
            data: {
              recipientEmail: emailPlaceholder,
              recipientName: "Redacted Recipient",
            },
          });
          scrubbedLmsEventsCount = lmsRes.count;

          const matchingInvites = await tx.orgInvite.findMany({
            where: {
              organizationId,
              email: { equals: normalizedEmail, mode: "insensitive" },
            },
            select: { id: true, revokedAt: true },
          });
          for (const invite of matchingInvites) {
            await tx.orgInvite.update({
              where: { id: invite.id },
              data: {
                email: `erased-${invite.id.slice(0, 16)}@erased.invalid`,
                revokedAt: invite.revokedAt ?? now,
              },
              select: { id: true },
            });
            scrubbedOrgInvitesCount += 1;
          }

          const scrubbedEmailDeliveriesCount = this.emailDeliveryRepository
            ? await this.emailDeliveryRepository.anonymizeForDsarErasure(
                organizationId,
                subjectEmailHash,
                sha256Hex(`erased-emd:${organizationId}:${dsarReq.id}`),
                tx,
              )
            : 0;

          const totalEventsScrubbed =
            scrubbedLmsEventsCount +
            scrubbedOrgInvitesCount +
            scrubbedBatchErrorsCount +
            scrubbedRosterPreflightsCount +
            scrubbedEmailDeliveriesCount;

          const finalized = await this.dsarRepository.markCompleted(
            dsarReq.id,
            {
              affectedCredentialsCount: erasedCredentialsCount,
              affectedEventsCount: totalEventsScrubbed,
            },
            tx,
          );

          await this.auditLogService?.record(
            {
              organizationId,
              workspaceId: null,
              action: AUDIT_ACTIONS.PRIVACY_DSAR_ERASED,
              resourceType: "dsar_request",
              resourceId: dsarReq.id,
              metadata: {
                subjectEmailHash,
                reason: dto.reason?.trim() || null,
                erasedCredentialsCount,
                scrubbedLmsEventsCount,
                scrubbedOrgInvitesCount,
                scrubbedBatchErrorsCount,
                scrubbedRosterPreflightsCount,
                scrubbedEmailDeliveriesCount,
                ...(didFallbackWarningCount > 0 ? { didFallbackWarningCount } : {}),
              },
            },
            tx,
          );

          return finalized;
        },
        { maxWait: 10_000, timeout: 15_000 },
      );

      // Strictly post-commit deletion of old rendered artifact blobs
      let deletedArtifactsCount = 0;
      for (const key of oldArtifactKeys) {
        try {
          await this.deleteOrgStorageObject(organizationId, key);
          deletedArtifactsCount += 1;
        } catch (delErr) {
          this.logger.warn(
            `Post-erasure artifact delete failed for "${key}": ${delErr instanceof Error ? delErr.message : String(delErr)}`,
          );
        }
      }

      return {
        request: this.toDto(completedReq),
        erasedCredentialsCount,
        scrubbedLmsEventsCount,
        scrubbedOrgInvitesCount,
        scrubbedBatchErrorsCount,
        deletedArtifactsCount,
      };
    } catch (err) {
      await this.dsarRepository
        .markFailed(dsarReq.id, err instanceof Error ? err.message : String(err))
        .catch(() => undefined);
      throw err;
    }
  }
}
