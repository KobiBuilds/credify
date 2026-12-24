import { describe, expect, it, vi } from "vitest";
import { MaintenanceCleanupService } from "./maintenance-cleanup.service.js";

function createMockPrisma() {
  return {
    refreshToken: {
      findMany: vi.fn().mockResolvedValue([{ id: "rt-1" }, { id: "rt-2" }]),
      deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      count: vi.fn().mockResolvedValue(2),
    },
    passwordResetToken: {
      findMany: vi.fn().mockResolvedValue([{ id: "prt-1" }]),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn().mockResolvedValue(1),
    },
    idempotencyRecord: {
      findMany: vi.fn().mockResolvedValue([{ id: "idem-1" }]),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn().mockResolvedValue(1),
    },
    learnerMagicLinkToken: {
      findMany: vi.fn().mockResolvedValue([{ id: "ml-1" }]),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn().mockResolvedValue(1),
    },
    mcpOAuthAuthorizationCode: {
      findMany: vi.fn().mockResolvedValue([{ id: "code-1" }]),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn().mockResolvedValue(1),
    },
    obv3OAuthAuthorizationCode: {
      findMany: vi.fn().mockResolvedValue([{ id: "obv3-code-1" }]),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn().mockResolvedValue(1),
    },
    obv3OAuthToken: {
      findMany: vi.fn().mockResolvedValue([{ id: "obv3-tok-1" }, { id: "obv3-tok-2" }]),
      deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      count: vi.fn().mockResolvedValue(2),
    },
    rosterPreflight: {
      findMany: vi
        .fn()
        .mockResolvedValueOnce([
          {
            id: "pf-1",
            rawStorageKey: "rosters/org-1/pf-1/raw.csv",
            overflowPreviewsStorageKey: "rosters/org-1/pf-1/overflow.json",
          },
        ])
        .mockResolvedValueOnce([{ id: "pf-old" }]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(1),
    },
    webhookDelivery: {
      findMany: vi
        .fn()
        .mockResolvedValueOnce([{ id: "wh-1" }])
        .mockResolvedValueOnce([{ id: "wh-old-1" }, { id: "wh-old-2" }]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      count: vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2),
    },
    auditLog: {
      findMany: vi.fn().mockResolvedValue([{ id: "aud-old-1" }]),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn().mockResolvedValue(1),
    },
    // Protected Law #5 tables: live (isTest: false) IssuedCredential, StatusList, and OrganizationKey
    // must NEVER be queried or mutated; F035 §4.4 permits pruning ONLY aged isTest: true sandbox credentials.
    issuedCredential: { deleteMany: vi.fn(), updateMany: vi.fn() },
    statusList: { deleteMany: vi.fn(), updateMany: vi.fn() },
    organizationKey: { deleteMany: vi.fn(), updateMany: vi.fn() },
  };
}

describe("MaintenanceCleanupService (F022 / F031)", () => {
  it("reports counts without deleting rows or storage objects when dryRun=true", async () => {
    const prevAuditDays = process.env["RETENTION_AUDIT_LOG_DAYS"];
    delete process.env["RETENTION_AUDIT_LOG_DAYS"];
    try {
      const prisma = createMockPrisma();
      const asyncJobRepo = {
        countTerminalOlderThan: vi.fn().mockResolvedValue(3),
        deleteTerminalOlderThanBatch: vi.fn().mockResolvedValue(0),
      };
      const storage = { delete: vi.fn().mockResolvedValue(undefined) };
      const dsarRepo = {
        countExpiredExports: vi.fn().mockResolvedValue(2),
        findExpiredExports: vi.fn().mockResolvedValue([]),
        clearExportStorageKeys: vi.fn().mockResolvedValue(0),
      };
      const service = new MaintenanceCleanupService(
        prisma as never,
        asyncJobRepo as never,
        storage as never,
        dsarRepo as never,
      );

      const res = await service.runCleanup({ dryRun: true, batchSize: 100 });
      expect(res.dryRun).toBe(true);
      expect(res.batchSize).toBe(100);
      expect(res.refreshTokensDeleted).toBe(2);
      expect(res.obv3AuthCodesDeleted).toBe(1);
      expect(res.obv3TokensDeleted).toBe(2);
      expect(res.rosterPreflightsExpired).toBe(1);
      expect(res.webhookDeliveriesCompacted).toBe(1);
      expect(res.webhookDeliveriesDeleted).toBe(2);
      expect(res.asyncJobsDeleted).toBe(3);
      expect(res.dsarExportsDeleted).toBe(2);
      expect(res.auditLogsDeleted).toBe(0);
      expect(prisma.refreshToken.deleteMany).not.toHaveBeenCalled();
      expect(prisma.obv3OAuthAuthorizationCode.deleteMany).not.toHaveBeenCalled();
      expect(prisma.obv3OAuthToken.deleteMany).not.toHaveBeenCalled();
      expect(prisma.rosterPreflight.updateMany).not.toHaveBeenCalled();
      expect(prisma.webhookDelivery.updateMany).not.toHaveBeenCalled();
      expect(prisma.webhookDelivery.deleteMany).not.toHaveBeenCalled();
      expect(prisma.auditLog.count).not.toHaveBeenCalled();
      expect(prisma.auditLog.deleteMany).not.toHaveBeenCalled();
      expect(asyncJobRepo.deleteTerminalOlderThanBatch).not.toHaveBeenCalled();
      expect(dsarRepo.clearExportStorageKeys).not.toHaveBeenCalled();
      expect(storage.delete).not.toHaveBeenCalled();
      expect(prisma.issuedCredential.deleteMany).not.toHaveBeenCalled();
      expect(prisma.statusList.deleteMany).not.toHaveBeenCalled();
      expect(prisma.organizationKey.deleteMany).not.toHaveBeenCalled();
    } finally {
      if (prevAuditDays === undefined) {
        delete process.env["RETENTION_AUDIT_LOG_DAYS"];
      } else {
        process.env["RETENTION_AUDIT_LOG_DAYS"] = prevAuditDays;
      }
    }
  });

  it("purges expired tokens, expires RosterPreflights + deletes staged objects, compacts & deletes aged webhooks, purges old jobs & DSAR exports, and preserves Law #5 tables", async () => {
    const prevAuditDays = process.env["RETENTION_AUDIT_LOG_DAYS"];
    delete process.env["RETENTION_AUDIT_LOG_DAYS"];
    try {
      const prisma = createMockPrisma();
      const asyncJobRepo = {
        countTerminalOlderThan: vi.fn().mockResolvedValue(0),
        deleteTerminalOlderThanBatch: vi.fn().mockResolvedValue(4),
      };
      const dsarRepo = {
        countExpiredExports: vi.fn().mockResolvedValue(0),
        findExpiredExports: vi
          .fn()
          .mockResolvedValue([{ id: "dsar-1", exportStorageKey: "private/dsar/org-1/dsar-1.enc" }]),
        clearExportStorageKeys: vi.fn().mockResolvedValue(1),
      };
      const storage = { delete: vi.fn().mockResolvedValue(undefined) };
      const service = new MaintenanceCleanupService(
        prisma as never,
        asyncJobRepo as never,
        storage as never,
        dsarRepo as never,
      );

      const res = await service.runCleanup({ dryRun: false, batchSize: 250 });
      expect(res.dryRun).toBe(false);
      expect(res.refreshTokensDeleted).toBe(2);
      expect(res.passwordResetTokensDeleted).toBe(1);
      expect(res.idempotencyRecordsDeleted).toBe(1);
      expect(res.learnerMagicLinksDeleted).toBe(1);
      expect(res.mcpAuthCodesDeleted).toBe(1);
      expect(res.obv3AuthCodesDeleted).toBe(1);
      expect(res.obv3TokensDeleted).toBe(2);
      expect(res.rosterPreflightsExpired).toBe(1);
      expect(res.rosterPreflightsDeleted).toBe(1);
      expect(res.rosterPreflightObjectsDeleted).toBe(2);
      expect(res.webhookDeliveriesCompacted).toBe(1);
      expect(res.webhookDeliveriesDeleted).toBe(2);
      expect(res.asyncJobsDeleted).toBe(4);
      expect(res.dsarExportsDeleted).toBe(1);
      expect(res.auditLogsDeleted).toBe(0);

      expect(storage.delete).toHaveBeenCalledWith("rosters/org-1/pf-1/raw.csv");
      expect(storage.delete).toHaveBeenCalledWith("rosters/org-1/pf-1/overflow.json");
      expect(storage.delete).toHaveBeenCalledWith("private/dsar/org-1/dsar-1.enc");
      expect(dsarRepo.clearExportStorageKeys).toHaveBeenCalledWith(["dsar-1"]);
      expect(prisma.webhookDelivery.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            responseBodyPreview: null,
            payloadJson: { compacted: true },
          }),
        }),
      );
      expect(prisma.webhookDelivery.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ["wh-old-1", "wh-old-2"] } },
      });
      expect(prisma.auditLog.deleteMany).not.toHaveBeenCalled();
      expect(prisma.issuedCredential.deleteMany).not.toHaveBeenCalled();
      expect(prisma.issuedCredential.updateMany).not.toHaveBeenCalled();
      expect(prisma.statusList.deleteMany).not.toHaveBeenCalled();
      expect(prisma.organizationKey.deleteMany).not.toHaveBeenCalled();
    } finally {
      if (prevAuditDays === undefined) {
        delete process.env["RETENTION_AUDIT_LOG_DAYS"];
      } else {
        process.env["RETENTION_AUDIT_LOG_DAYS"] = prevAuditDays;
      }
    }
  });

  it("deletes aged AuditLog rows when RETENTION_AUDIT_LOG_DAYS is configured (F031 AC-7)", async () => {
    const prevAuditDays = process.env["RETENTION_AUDIT_LOG_DAYS"];
    process.env["RETENTION_AUDIT_LOG_DAYS"] = "365";
    try {
      const prisma = createMockPrisma();
      const asyncJobRepo = {
        countTerminalOlderThan: vi.fn().mockResolvedValue(0),
        deleteTerminalOlderThanBatch: vi.fn().mockResolvedValue(0),
      };
      const storage = { delete: vi.fn().mockResolvedValue(undefined) };
      const service = new MaintenanceCleanupService(
        prisma as never,
        asyncJobRepo as never,
        storage as never,
      );

      const res = await service.runCleanup({ dryRun: false, batchSize: 100 });
      expect(res.auditLogsDeleted).toBe(1);
      expect(prisma.auditLog.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ["aud-old-1"] } },
      });
    } finally {
      if (prevAuditDays === undefined) {
        delete process.env["RETENTION_AUDIT_LOG_DAYS"];
      } else {
        process.env["RETENTION_AUDIT_LOG_DAYS"] = prevAuditDays;
      }
    }
  });
});
