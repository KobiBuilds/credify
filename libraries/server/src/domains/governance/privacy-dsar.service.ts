import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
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
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import type { DsarEraseRequestDto } from "../../dtos/governance/governance.dto.js";
import { CredentialStandardManager } from "../../providers/credentials/credential-standard.manager.js";
import { EncryptionService } from "../../providers/encryption/encryption.service.js";
import { StorageService } from "../../providers/storage/storage.service.js";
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

    const subjectEmailHash = sha256Hex(normalizedEmail);
    const requestId = randomUUID();
    const exportStorageKey = `private/dsar/${organizationId}/${requestId}.enc`;
    const portalOrigin = await this.resolvePortalOrigin(organizationId);

    const [credentials, lmsEvents, orgInvites] = await Promise.all([
      this.prisma.issuedCredential.findMany({
        where: {
          organizationId,
          recipientEmail: { equals: normalizedEmail, mode: "insensitive" },
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          workspaceId: true,
          standardType: true,
          status: true,
          revision: true,
          recipientName: true,
          recipientEmail: true,
          achievementName: true,
          achievementDescription: true,
          issuedAt: true,
          expiresAt: true,
          revokedAt: true,
          revocationReason: true,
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
        revision: c.revision,
        recipientName: c.recipientName,
        recipientEmail: c.recipientEmail,
        achievementName: c.achievementName,
        achievementDescription: c.achievementDescription,
        portalUrl: `${portalOrigin}/c/${encodeURIComponent(c.id)}`,
        issuedAt: c.issuedAt.toISOString(),
        expiresAt: c.expiresAt ? c.expiresAt.toISOString() : null,
        revokedAt: c.revokedAt ? c.revokedAt.toISOString() : null,
        revocationReason: c.revocationReason,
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
    };

    const plaintext = JSON.stringify(payload, null, 2);
    const encryptedEnvelope = await this.encryptionService.encrypt(
      plaintext,
      buildDsarExportAad(organizationId, requestId),
    );

    await this.storageService.upload({
      key: exportStorageKey,
      body: Buffer.from(encryptedEnvelope, "utf8"),
      contentType: "application/octet-stream",
    });

    const affectedEventsCount = lmsEvents.length + orgInvites.length;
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

  /**
   * GDPR Article 17 OBv3-Safe Right-to-Erasure (F023 §4.3, AC-6, Law #5).
   * Irreversibly scrubs plaintext recipient PII across IssuedCredential, LmsIssuanceEvent,
   * OrgInvite, IssuanceBatch.errorsJson, LearnerCredentialVisibility, and AppleWalletDeviceRegistration,
   * cryptographically re-signs OBv3 envelopes preserving revocation/status lists (deletedAt remains null),
   * and deletes rendered binary artifacts strictly after DB commit.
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

    try {
      // Ensure active Ed25519 key exists and resolve issuer profile URLs before transaction
      const signingKey = await this.signingKeyService.getActiveSigningMaterial(organizationId);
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

      const completedReq = await this.prisma.$transaction(async (tx) => {
        const credentials = await tx.issuedCredential.findMany({
          where: {
            organizationId,
            recipientEmail: { equals: normalizedEmail, mode: "insensitive" },
            erasedAt: null,
          },
          select: {
            id: true,
            standardType: true,
            revision: true,
            statusListId: true,
            statusListIndex: true,
            achievementName: true,
            achievementDescription: true,
            achievementCriteriaNarrative: true,
            achievementImageUrl: true,
            signedPayloadJson: true,
            issuedAt: true,
            expiresAt: true,
            pdfKey: true,
            pngKey: true,
            svgKey: true,
            ogImageKey: true,
          },
        });

        const erasedCredIds: string[] = [];

        for (const cred of credentials) {
          if (cred.pdfKey) oldArtifactKeys.push(cred.pdfKey);
          if (cred.pngKey) oldArtifactKeys.push(cred.pngKey);
          if (cred.svgKey) oldArtifactKeys.push(cred.svgKey);
          if (cred.ogImageKey) oldArtifactKeys.push(cred.ogImageKey);

          const nextIdentitySalt = randomBytes(16).toString("hex");
          const anonymizedEmail = `erased-${sha256Hex(cred.id).slice(0, 16)}@erased.invalid`;
          const anonymizedName = "Redacted Recipient";
          const normalizedAchievementImageUrl = resolveAbsoluteCredentialAssetUrl(
            cred.achievementImageUrl,
            baseOrigin,
          );

          const provider = this.credentialStandardManager.getProvider(
            cred.standardType as CredentialStandardKey,
          );
          const statusListUrl = this.statusListService.buildStatusListUrl(
            org.slug,
            cred.statusListId,
          );
          const credentialUri = this.buildPublicCredentialUrl(cred.id);
          const prevValidFrom = extractStoredValidFrom(cred.signedPayloadJson, cred.issuedAt);
          const nextValidFrom = await computeNextMonotonicValidFrom({
            previousValidFrom: prevValidFrom,
            expiresAt: cred.expiresAt,
          });

          const envelope = await provider.sign({
            credentialId: cred.id,
            credentialUri,
            refreshServiceUrl: credentialUri,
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
              achievementName: cred.achievementName,
              achievementDescription: cred.achievementDescription,
              ...(cred.achievementCriteriaNarrative
                ? { achievementCriteriaNarrative: cred.achievementCriteriaNarrative }
                : {}),
              ...(normalizedAchievementImageUrl
                ? { achievementImageUrl: normalizedAchievementImageUrl }
                : {}),
              awardedAt: cred.issuedAt,
              issuedAt: nextValidFrom,
              ...(cred.expiresAt ? { expiresAt: cred.expiresAt } : {}),
              statusListEntry: {
                id: `${statusListUrl}#${cred.statusListIndex}`,
                statusListCredential: statusListUrl,
                statusListIndex: String(cred.statusListIndex),
                statusPurpose: "revocation",
              },
            },
            signingKey,
          });

          // Law #5: NEVER touch status, statusListId, statusListIndex, revokedAt, revocationReason, or deletedAt!
          await tx.issuedCredential.update({
            where: { id: cred.id },
            data: {
              signingKeyId: signingKey.keyId,
              recipientName: anonymizedName,
              recipientEmail: anonymizedEmail,
              identitySalt: envelope.identitySalt,
              customFieldsJson: Prisma.JsonNull,
              evidenceJson: Prisma.JsonNull,
              claimedAt: null,
              signedPayloadJson: envelope.signedPayloadJson as Prisma.InputJsonValue,
              proofSummaryJson: envelope.proofSummaryJson as Prisma.InputJsonValue,
              revision: cred.revision + 1,
              erasedAt: now,
              pdfKey: null,
              pngKey: null,
              svgKey: null,
              ogImageKey: null,
            },
            select: { id: true },
          });

          erasedCredIds.push(cred.id);
        }

        erasedCredentialsCount = erasedCredIds.length;

        if (erasedCredIds.length > 0) {
          await tx.learnerCredentialVisibility.deleteMany({
            where: { credentialId: { in: erasedCredIds } },
          });
          await tx.appleWalletDeviceRegistration.deleteMany({
            where: { credentialId: { in: erasedCredIds } },
          });
        }

        // Scrub org-scoped LMS issuance events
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

        // Revoke & redact matching org invites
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

        // Scrub matching email strings in org-scoped IssuanceBatch.errorsJson
        const batchesWithErrors = await tx.issuanceBatch.findMany({
          where: {
            organizationId,
            errorsJson: { not: Prisma.JsonNull },
          },
          select: { id: true, errorsJson: true },
        });
        for (const batch of batchesWithErrors) {
          if (!Array.isArray(batch.errorsJson)) continue;
          let dirty = false;
          const scrubbedErrors = batch.errorsJson.map((entry) => {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
            const rec = { ...(entry as Record<string, unknown>) };
            if (
              typeof rec.recipientEmail === "string" &&
              normalizeEmail(rec.recipientEmail) === normalizedEmail
            ) {
              rec.recipientEmail = "[REDACTED]";
              dirty = true;
            }
            if (
              typeof rec.reason === "string" &&
              rec.reason.toLowerCase().includes(normalizedEmail)
            ) {
              rec.reason = rec.reason.replace(
                new RegExp(normalizedEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
                "[REDACTED]",
              );
              dirty = true;
            }
            return rec;
          });
          if (dirty) {
            await tx.issuanceBatch.update({
              where: { id: batch.id },
              data: { errorsJson: scrubbedErrors as unknown as Prisma.InputJsonValue },
              select: { id: true },
            });
            scrubbedBatchErrorsCount += 1;
          }
        }

        const totalEventsScrubbed =
          scrubbedLmsEventsCount + scrubbedOrgInvitesCount + scrubbedBatchErrorsCount;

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
            },
          },
          tx,
        );

        return finalized;
      });

      // Strictly post-commit deletion of old rendered artifact blobs
      let deletedArtifactsCount = 0;
      for (const key of oldArtifactKeys) {
        try {
          await this.storageService.delete(key);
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
