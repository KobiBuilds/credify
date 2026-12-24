import { Injectable, Logger, Optional } from "@nestjs/common";
import {
  resolveTestCredentialRetentionDays,
  type MaintenanceCleanupResultDto,
} from "@credify/helpers";
import { PrismaService } from "../../database/prisma.service.js";
import { AsyncJobRepository } from "../../database/repositories/async-job.repository.js";
import { DataSubjectRequestRepository } from "../../database/repositories/data-subject-request.repository.js";
import { ORGANIZATION_BILLING_SELECT } from "../../database/repositories/organization.repository.js";
import { OrgStorageAccountingService } from "../../providers/storage/org-storage-accounting.service.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import { BillingService } from "../billing/billing.service.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 500;
const MAX_BATCH_SIZE = 5_000;
const DEFAULT_RETENTION_DAYS = 90;
const MIN_RETENTION_DAYS = 7;
const DEFAULT_WEBHOOK_DELETE_DAYS = 180;
const MIN_DELETE_RETENTION_DAYS = 30;
const MAX_RETENTION_DAYS = 3650;

function parseRetentionDays(envKey: string): number {
  const raw = process.env[envKey]?.trim();
  if (!raw) return DEFAULT_RETENTION_DAYS;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < MIN_RETENTION_DAYS || parsed > MAX_RETENTION_DAYS) {
    return DEFAULT_RETENTION_DAYS;
  }
  return parsed;
}

function parseWebhookDeleteDays(webhookCompactDays: number): number {
  const effectiveMin = Math.max(MIN_DELETE_RETENTION_DAYS, webhookCompactDays);
  const raw = process.env["RETENTION_WEBHOOK_DELETE_DAYS"]?.trim();
  if (!raw) return Math.max(DEFAULT_WEBHOOK_DELETE_DAYS, effectiveMin);
  const parsed = Number(raw);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_DELETE_RETENTION_DAYS ||
    parsed > MAX_RETENTION_DAYS
  ) {
    return Math.max(DEFAULT_WEBHOOK_DELETE_DAYS, effectiveMin);
  }
  return Math.max(parsed, effectiveMin);
}

function parseOptionalAuditLogRetentionDays(): number | null {
  const raw = process.env["RETENTION_AUDIT_LOG_DAYS"]?.trim();
  if (!raw) return null;
  const parsed = Number(raw);
  if (
    !Number.isInteger(parsed) ||
    parsed < MIN_DELETE_RETENTION_DAYS ||
    parsed > MAX_RETENTION_DAYS
  ) {
    return null;
  }
  return parsed;
}

@Injectable()
export class MaintenanceCleanupService {
  private readonly logger = new Logger(MaintenanceCleanupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly asyncJobRepository: AsyncJobRepository,
    private readonly storageService: StorageService,
    @Optional() private readonly dsarRepository?: DataSubjectRequestRepository,
    @Optional() private readonly orgStorageAccounting?: OrgStorageAccountingService,
    @Optional() private readonly billingService?: BillingService,
  ) {}

  private async deleteAccountedObject(organizationId: string, key: string): Promise<void> {
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.deleteForOrg(organizationId, key);
    } else {
      await this.storageService.delete(key);
    }
  }

  /**
   * Bounded batched cleanup of expired tokens, idempotency rows, expired roster preflights
   * (+ staged objects), aged webhook payloads & terminal deliveries, terminal AsyncJob rows,
   * expired DSAR export archives, optional aged AuditLog rows (global or per-org Cloud policy),
   * aged `isTest: true` sandbox credentials (+ their 6 artifacts), and nightly `storageUsedBytes`
   * reconciliation (F022 §4.3, F031 §4.5, F035 §4.4).
   *
   * Strict Law #5 Data Safety Invariant: NEVER deletes or modifies live (`isTest: false`)
   * IssuedCredential rows, StatusList, OrganizationKey, DesignTemplate, Achievement,
   * Organization, or Workspace rows! The ONLY permitted IssuedCredential cleanup is the strict
   * `isTest: true` sandbox retention sweep (F035 §4.4).
   */
  async runCleanup(options?: {
    dryRun?: boolean;
    batchSize?: number;
    now?: Date;
  }): Promise<MaintenanceCleanupResultDto> {
    const dryRun = options?.dryRun === true;
    const requestedBatchSize = options?.batchSize ?? DEFAULT_BATCH_SIZE;
    const batchSize = Math.min(MAX_BATCH_SIZE, Math.max(1, Math.trunc(requestedBatchSize)));
    const now = options?.now ?? new Date();
    const billingEnabled = this.billingService?.isBillingEnabled() === true;

    const cutoff7d = new Date(now.getTime() - 7 * DAY_MS);
    const cutoff1d = new Date(now.getTime() - 1 * DAY_MS);
    const cutoff30d = new Date(now.getTime() - 30 * DAY_MS);
    const webhookRetentionDays = parseRetentionDays("RETENTION_WEBHOOK_DAYS");
    const webhookDeleteDays = parseWebhookDeleteDays(webhookRetentionDays);
    const jobsRetentionDays = parseRetentionDays("RETENTION_JOBS_DAYS");
    const auditLogRetentionDays = parseOptionalAuditLogRetentionDays();
    const testCredentialRetentionDays = resolveTestCredentialRetentionDays({
      ...process.env,
      BILLING_ENABLED: billingEnabled ? "true" : "false",
    });
    const webhookCutoff = new Date(now.getTime() - webhookRetentionDays * DAY_MS);
    const webhookDeleteCutoff = new Date(now.getTime() - webhookDeleteDays * DAY_MS);
    const jobsCutoff = new Date(now.getTime() - jobsRetentionDays * DAY_MS);
    const auditLogCutoff =
      auditLogRetentionDays !== null
        ? new Date(now.getTime() - auditLogRetentionDays * DAY_MS)
        : null;

    let refreshTokensDeleted = 0;
    let passwordResetTokensDeleted = 0;
    let emailVerificationTokensDeleted = 0;
    let idempotencyRecordsDeleted = 0;
    let learnerMagicLinksDeleted = 0;
    let mcpAuthCodesDeleted = 0;
    let obv3AuthCodesDeleted = 0;
    let obv3TokensDeleted = 0;
    let rosterPreflightsExpired = 0;
    let rosterPreflightObjectsDeleted = 0;
    let rosterPreflightsDeleted = 0;
    let webhookDeliveriesCompacted = 0;
    let webhookDeliveriesDeleted = 0;
    let auditLogsDeleted = 0;
    let dsarExportsDeleted = 0;
    let testCredentialsPruned = 0;
    let testArtifactsDeleted = 0;
    let storageOrgsReconciled = 0;
    let orgAuditLogsDeleted = 0;

    // 1. RefreshToken: expiresAt < now - 7d OR revokedAt < now - 7d
    const refreshWhere = {
      OR: [{ expiresAt: { lt: cutoff7d } }, { revokedAt: { lt: cutoff7d } }],
    };
    if (dryRun) {
      refreshTokensDeleted = await this.prisma.refreshToken.count({ where: refreshWhere });
    } else {
      const rows = await this.prisma.refreshToken.findMany({
        where: refreshWhere,
        take: batchSize,
        select: { id: true },
      });
      if (rows.length > 0) {
        const res = await this.prisma.refreshToken.deleteMany({
          where: { id: { in: rows.map((r) => r.id) } },
        });
        refreshTokensDeleted = res.count;
      }
    }

    // 2. PasswordResetToken: expiresAt < now - 1d OR usedAt < now - 1d
    const resetWhere = {
      OR: [{ expiresAt: { lt: cutoff1d } }, { usedAt: { lt: cutoff1d } }],
    };
    if (dryRun) {
      passwordResetTokensDeleted = await this.prisma.passwordResetToken.count({
        where: resetWhere,
      });
    } else {
      const rows = await this.prisma.passwordResetToken.findMany({
        where: resetWhere,
        take: batchSize,
        select: { id: true },
      });
      if (rows.length > 0) {
        const res = await this.prisma.passwordResetToken.deleteMany({
          where: { id: { in: rows.map((r) => r.id) } },
        });
        passwordResetTokensDeleted = res.count;
      }
    }

    // 2b. EmailVerificationToken: expiresAt < now - 7d OR usedAt < now - 7d (F036 §3.1)
    if (this.prisma.emailVerificationToken) {
      const emailVerifyWhere = {
        OR: [{ expiresAt: { lt: cutoff7d } }, { usedAt: { lt: cutoff7d } }],
      };
      if (dryRun) {
        emailVerificationTokensDeleted = await this.prisma.emailVerificationToken.count({
          where: emailVerifyWhere,
        });
      } else {
        const rows = await this.prisma.emailVerificationToken.findMany({
          where: emailVerifyWhere,
          take: batchSize,
          select: { id: true },
        });
        if (rows.length > 0) {
          const res = await this.prisma.emailVerificationToken.deleteMany({
            where: { id: { in: rows.map((r) => r.id) } },
          });
          emailVerificationTokensDeleted = res.count;
        }
      }
    }

    // 3. IdempotencyRecord: expiresAt < now
    const idempWhere = { expiresAt: { lt: now } };
    if (dryRun) {
      idempotencyRecordsDeleted = await this.prisma.idempotencyRecord.count({ where: idempWhere });
    } else {
      const rows = await this.prisma.idempotencyRecord.findMany({
        where: idempWhere,
        take: batchSize,
        select: { id: true },
      });
      if (rows.length > 0) {
        const res = await this.prisma.idempotencyRecord.deleteMany({
          where: { id: { in: rows.map((r) => r.id) } },
        });
        idempotencyRecordsDeleted = res.count;
      }
    }

    // 4. LearnerMagicLinkToken: expiresAt < now - 1d OR usedAt < now - 1d
    const magicWhere = {
      OR: [{ expiresAt: { lt: cutoff1d } }, { usedAt: { lt: cutoff1d } }],
    };
    if (dryRun) {
      learnerMagicLinksDeleted = await this.prisma.learnerMagicLinkToken.count({
        where: magicWhere,
      });
    } else {
      const rows = await this.prisma.learnerMagicLinkToken.findMany({
        where: magicWhere,
        take: batchSize,
        select: { id: true },
      });
      if (rows.length > 0) {
        const res = await this.prisma.learnerMagicLinkToken.deleteMany({
          where: { id: { in: rows.map((r) => r.id) } },
        });
        learnerMagicLinksDeleted = res.count;
      }
    }

    // 5. McpOAuthAuthorizationCode: expiresAt < now - 1d OR usedAt < now - 1d
    const mcpCodeWhere = {
      OR: [{ expiresAt: { lt: cutoff1d } }, { usedAt: { lt: cutoff1d } }],
    };
    if (dryRun) {
      mcpAuthCodesDeleted = await this.prisma.mcpOAuthAuthorizationCode.count({
        where: mcpCodeWhere,
      });
    } else {
      const rows = await this.prisma.mcpOAuthAuthorizationCode.findMany({
        where: mcpCodeWhere,
        take: batchSize,
        select: { id: true },
      });
      if (rows.length > 0) {
        const res = await this.prisma.mcpOAuthAuthorizationCode.deleteMany({
          where: { id: { in: rows.map((r) => r.id) } },
        });
        mcpAuthCodesDeleted = res.count;
      }
    }

    // 5b. Obv3OAuthAuthorizationCode: expiresAt < now - 1d OR usedAt < now - 1d (F028 §4.3)
    if (this.prisma.obv3OAuthAuthorizationCode) {
      const obv3CodeWhere = {
        OR: [{ expiresAt: { lt: cutoff1d } }, { usedAt: { lt: cutoff1d } }],
      };
      if (dryRun) {
        obv3AuthCodesDeleted = await this.prisma.obv3OAuthAuthorizationCode.count({
          where: obv3CodeWhere,
        });
      } else {
        const rows = await this.prisma.obv3OAuthAuthorizationCode.findMany({
          where: obv3CodeWhere,
          take: batchSize,
          select: { id: true },
        });
        if (rows.length > 0) {
          const res = await this.prisma.obv3OAuthAuthorizationCode.deleteMany({
            where: { id: { in: rows.map((r) => r.id) } },
          });
          obv3AuthCodesDeleted = res.count;
        }
      }
    }

    // 5c. Obv3OAuthToken: refreshExpiresAt < now - 7d OR revokedAt < now - 7d (F028 §4.3)
    if (this.prisma.obv3OAuthToken) {
      const obv3TokenWhere = {
        OR: [{ refreshExpiresAt: { lt: cutoff7d } }, { revokedAt: { lt: cutoff7d } }],
      };
      if (dryRun) {
        obv3TokensDeleted = await this.prisma.obv3OAuthToken.count({
          where: obv3TokenWhere,
        });
      } else {
        const rows = await this.prisma.obv3OAuthToken.findMany({
          where: obv3TokenWhere,
          take: batchSize,
          select: { id: true },
        });
        if (rows.length > 0) {
          const res = await this.prisma.obv3OAuthToken.deleteMany({
            where: { id: { in: rows.map((r) => r.id) } },
          });
          obv3TokensDeleted = res.count;
        }
      }
    }

    // 6a. RosterPreflight: STAGED & expiresAt < now -> delete storage objects & mark EXPIRED
    const expiredStagedPreflights = await this.prisma.rosterPreflight.findMany({
      where: {
        status: "STAGED",
        expiresAt: { lt: now },
      },
      take: batchSize,
      select: {
        id: true,
        organizationId: true,
        rawStorageKey: true,
        overflowPreviewsStorageKey: true,
      },
    });
    if (dryRun) {
      rosterPreflightsExpired = expiredStagedPreflights.length;
      for (const pf of expiredStagedPreflights) {
        if (pf.rawStorageKey) rosterPreflightObjectsDeleted += 1;
        if (pf.overflowPreviewsStorageKey) rosterPreflightObjectsDeleted += 1;
      }
    } else if (expiredStagedPreflights.length > 0) {
      for (const pf of expiredStagedPreflights) {
        const keys = [pf.rawStorageKey, pf.overflowPreviewsStorageKey].filter((k): k is string =>
          Boolean(k),
        );
        for (const key of keys) {
          try {
            await this.deleteAccountedObject(pf.organizationId, key);
            rosterPreflightObjectsDeleted += 1;
          } catch (err) {
            this.logger.warn(
              `Best-effort storage cleanup failed for preflight key "${key}": ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }
      const updated = await this.prisma.rosterPreflight.updateMany({
        where: { id: { in: expiredStagedPreflights.map((p) => p.id) } },
        data: { status: "EXPIRED" },
      });
      rosterPreflightsExpired = updated.count;
    }

    // 6b. RosterPreflight: EXPIRED & createdAt < now - 30d -> delete rows
    const oldExpiredPreflightWhere = {
      status: "EXPIRED" as const,
      createdAt: { lt: cutoff30d },
    };
    if (dryRun) {
      rosterPreflightsDeleted = await this.prisma.rosterPreflight.count({
        where: oldExpiredPreflightWhere,
      });
    } else {
      const rows = await this.prisma.rosterPreflight.findMany({
        where: oldExpiredPreflightWhere,
        take: batchSize,
        select: { id: true },
      });
      if (rows.length > 0) {
        const res = await this.prisma.rosterPreflight.deleteMany({
          where: { id: { in: rows.map((r) => r.id) } },
        });
        rosterPreflightsDeleted = res.count;
      }
    }

    // 7a. WebhookDelivery: strip responseBodyPreview & compact payloadJson older than RETENTION_WEBHOOK_DAYS
    const agedWebhookWhere = {
      status: { in: ["SUCCEEDED" as const, "FAILED" as const] },
      createdAt: { lt: webhookCutoff, gte: webhookDeleteCutoff },
      OR: [
        { responseBodyPreview: { not: null } },
        { NOT: { payloadJson: { equals: { compacted: true } } } },
      ],
    };
    if (dryRun) {
      webhookDeliveriesCompacted = await this.prisma.webhookDelivery.count({
        where: agedWebhookWhere,
      });
    } else {
      const rows = await this.prisma.webhookDelivery.findMany({
        where: agedWebhookWhere,
        take: batchSize,
        select: { id: true },
      });
      if (rows.length > 0) {
        const res = await this.prisma.webhookDelivery.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: {
            responseBodyPreview: null,
            payloadJson: { compacted: true },
          },
        });
        webhookDeliveriesCompacted = res.count;
      }
    }

    // 7b. WebhookDelivery: hard-delete terminal rows older than RETENTION_WEBHOOK_DELETE_DAYS (F031 §4.5)
    const expiredWebhookWhere = {
      status: { in: ["SUCCEEDED" as const, "FAILED" as const] },
      createdAt: { lt: webhookDeleteCutoff },
    };
    if (dryRun) {
      webhookDeliveriesDeleted = await this.prisma.webhookDelivery.count({
        where: expiredWebhookWhere,
      });
    } else {
      const rows = await this.prisma.webhookDelivery.findMany({
        where: expiredWebhookWhere,
        take: batchSize,
        select: { id: true },
      });
      if (rows.length > 0) {
        const res = await this.prisma.webhookDelivery.deleteMany({
          where: { id: { in: rows.map((r) => r.id) } },
        });
        webhookDeliveriesDeleted = res.count;
      }
    }

    // 8. AsyncJob: delete terminal rows older than RETENTION_JOBS_DAYS (cascades AsyncJobEvent)
    const asyncJobsDeleted = dryRun
      ? await this.asyncJobRepository.countTerminalOlderThan(jobsCutoff)
      : await this.asyncJobRepository.deleteTerminalOlderThanBatch(jobsCutoff, batchSize);

    // 9. DataSubjectRequest: delete encrypted DSAR export archives older than 7 days (F023 §4.3)
    if (this.dsarRepository) {
      if (dryRun) {
        dsarExportsDeleted = await this.dsarRepository.countExpiredExports(cutoff7d);
      } else {
        const expiredExports = await this.dsarRepository.findExpiredExports(cutoff7d, batchSize);
        if (expiredExports.length > 0) {
          for (const exp of expiredExports) {
            if (!exp.exportStorageKey) continue;
            try {
              await this.deleteAccountedObject(exp.organizationId, exp.exportStorageKey);
            } catch (err) {
              this.logger.warn(
                `Best-effort storage cleanup failed for DSAR export key "${exp.exportStorageKey}": ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
          dsarExportsDeleted = await this.dsarRepository.clearExportStorageKeys(
            expiredExports.map((e) => e.id),
          );
        }
      }
    }

    // 10. AuditLog: per-organization Cloud retention policy OR global RETENTION_AUDIT_LOG_DAYS (F031 §4.5, F035 §4.4)
    if (billingEnabled && this.billingService && this.prisma.organization && this.prisma.auditLog) {
      const orgs = await this.prisma.organization.findMany({
        where: { deletedAt: null },
        select: ORGANIZATION_BILLING_SELECT,
      });
      let remainingBudget = batchSize;
      for (const org of orgs) {
        if (!dryRun && remainingBudget <= 0) {
          break;
        }
        const retentionDays = this.billingService.resolveEffectiveAuditLogRetentionDays(org, now);
        if (retentionDays === null) {
          continue;
        }
        const orgCutoff = new Date(now.getTime() - retentionDays * DAY_MS);
        const where = { organizationId: org.id, createdAt: { lt: orgCutoff } };
        if (dryRun) {
          orgAuditLogsDeleted += await this.prisma.auditLog.count({ where });
        } else {
          const rows = await this.prisma.auditLog.findMany({
            where,
            take: remainingBudget,
            select: { id: true },
          });
          if (rows.length > 0) {
            const res = await this.prisma.auditLog.deleteMany({
              where: { id: { in: rows.map((r) => r.id) } },
            });
            orgAuditLogsDeleted += res.count;
            remainingBudget -= res.count;
          }
        }
      }
      auditLogsDeleted = orgAuditLogsDeleted;
    } else if (auditLogCutoff && this.prisma.auditLog) {
      const agedAuditLogWhere = { createdAt: { lt: auditLogCutoff } };
      if (dryRun) {
        auditLogsDeleted = await this.prisma.auditLog.count({ where: agedAuditLogWhere });
      } else {
        const rows = await this.prisma.auditLog.findMany({
          where: agedAuditLogWhere,
          take: batchSize,
          select: { id: true },
        });
        if (rows.length > 0) {
          const res = await this.prisma.auditLog.deleteMany({
            where: { id: { in: rows.map((r) => r.id) } },
          });
          auditLogsDeleted = res.count;
        }
      }
    }

    // 11. Strict isTest: true Credential Auto-Prune (F035 §4.4 / AC-4; NEVER touches isTest: false!)
    if (testCredentialRetentionDays > 0 && this.prisma.issuedCredential) {
      const testCutoff = new Date(now.getTime() - testCredentialRetentionDays * DAY_MS);
      const expiredTestWhere = {
        isTest: true as const,
        createdAt: { lt: testCutoff },
      };
      const agedTestRows = await this.prisma.issuedCredential.findMany({
        where: expiredTestWhere,
        take: batchSize,
        select: {
          id: true,
          organizationId: true,
          certificatePdfKey: true,
          certificatePngKey: true,
          certificateSvgKey: true,
          badgePngKey: true,
          badgeSvgKey: true,
          ogImageKey: true,
        },
      });
      if (dryRun) {
        testCredentialsPruned = agedTestRows.length;
        for (const row of agedTestRows) {
          const keys = [
            row.certificatePdfKey,
            row.certificatePngKey,
            row.certificateSvgKey,
            row.badgePngKey,
            row.badgeSvgKey,
            row.ogImageKey,
          ].filter((k): k is string => Boolean(k));
          testArtifactsDeleted += keys.length;
        }
      } else if (agedTestRows.length > 0) {
        for (const row of agedTestRows) {
          const keys = [
            row.certificatePdfKey,
            row.certificatePngKey,
            row.certificateSvgKey,
            row.badgePngKey,
            row.badgeSvgKey,
            row.ogImageKey,
          ].filter((k): k is string => Boolean(k));
          for (const key of keys) {
            try {
              await this.deleteAccountedObject(row.organizationId, key);
              testArtifactsDeleted += 1;
            } catch (err) {
              this.logger.warn(
                `Best-effort storage cleanup failed for test credential artifact "${key}": ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        }
        const deleted = await this.prisma.issuedCredential.deleteMany({
          where: {
            id: { in: agedTestRows.map((r) => r.id) },
            isTest: true,
          },
        });
        testCredentialsPruned = deleted.count;
      }
    }

    // 12. Nightly storageUsedBytes reconciliation via zero-raw-SQL Prisma groupBy (F035 §4.4 / AC-5)
    if (this.orgStorageAccounting) {
      storageOrgsReconciled = await this.orgStorageAccounting.reconcileAllOrganizations(dryRun);
    }

    return {
      dryRun,
      batchSize,
      executedAt: now.toISOString(),
      refreshTokensDeleted,
      passwordResetTokensDeleted,
      emailVerificationTokensDeleted,
      idempotencyRecordsDeleted,
      learnerMagicLinksDeleted,
      mcpAuthCodesDeleted,
      obv3AuthCodesDeleted,
      obv3TokensDeleted,
      rosterPreflightsExpired,
      rosterPreflightObjectsDeleted,
      rosterPreflightsDeleted,
      webhookDeliveriesCompacted,
      webhookDeliveriesDeleted,
      asyncJobsDeleted,
      dsarExportsDeleted,
      auditLogsDeleted,
      testCredentialsPruned,
      testArtifactsDeleted,
      storageOrgsReconciled,
      orgAuditLogsDeleted,
    };
  }
}
