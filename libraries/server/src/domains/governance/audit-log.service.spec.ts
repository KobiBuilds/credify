import { afterEach, describe, expect, it, vi } from "vitest";
import { AUDIT_ACTIONS } from "@credify/helpers";
import type { AuditLogRepository } from "../../database/repositories/audit-log.repository.js";
import { RequestContextStore } from "../../observability/request-context.store.js";
import { AuditLogService, computeKeyedIpHash } from "./audit-log.service.js";

describe("AuditLogService (F023)", () => {
  const originalSalt = process.env.AUDIT_IP_HASH_SALT;
  const originalJwtSecret = process.env.JWT_SECRET;

  afterEach(() => {
    if (originalSalt === undefined) delete process.env.AUDIT_IP_HASH_SALT;
    else process.env.AUDIT_IP_HASH_SALT = originalSalt;

    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  });

  it("derives deterministic keyed HMAC-SHA256 ipHash without storing raw IP", () => {
    process.env.AUDIT_IP_HASH_SALT = "test-audit-salt-0123456789abcdef";
    const ip = "203.0.113.42";
    const hash1 = computeKeyedIpHash(ip);
    const hash2 = computeKeyedIpHash(" 203.0.113.42 ");

    expect(hash1).toMatch(/^[a-f0-9]{64}$/);
    expect(hash1).toBe(hash2);
    expect(hash1).not.toContain(ip);

    process.env.AUDIT_IP_HASH_SALT = "different-salt-0123456789abcdef";
    const hash3 = computeKeyedIpHash(ip);
    expect(hash3).not.toBe(hash1);
  });

  it("falls back to HKDF-derived JWT_SECRET key when AUDIT_IP_HASH_SALT is unset", () => {
    delete process.env.AUDIT_IP_HASH_SALT;
    process.env.JWT_SECRET = ["unit", "test", "jwt", "fallback", "placeholder", "value"].join("-");
    const hash = computeKeyedIpHash("198.51.100.7");
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).not.toContain("198.51.100.7");
  });

  it("never uses a hardcoded fallback key when neither AUDIT_IP_HASH_SALT nor JWT_SECRET is set (Law #10)", () => {
    const prevNodeEnv = process.env.NODE_ENV;
    delete process.env.AUDIT_IP_HASH_SALT;
    delete process.env.JWT_SECRET;
    try {
      process.env.NODE_ENV = "test";
      expect(computeKeyedIpHash("198.51.100.7")).toBeNull();

      process.env.NODE_ENV = "production";
      expect(() => computeKeyedIpHash("198.51.100.7")).toThrow(
        /AUDIT_IP_HASH_SALT or JWT_SECRET must be configured in production/,
      );
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it("enriches actor, requestId, traceId, and ipHash from RequestContextStore and redacts secret metadata", async () => {
    process.env.AUDIT_IP_HASH_SALT = "test-audit-salt-0123456789abcdef";
    const appended: unknown[] = [];
    const repo = {
      append: vi.fn(async (data: Record<string, unknown>) => {
        appended.push(data);
        return {
          id: "audit-1",
          organizationId: data.organizationId as string,
          workspaceId: (data.workspaceId as string | null) ?? null,
          actorType: data.actorType as string,
          actorId: (data.actorId as string | null) ?? null,
          actorLabel: (data.actorLabel as string | null) ?? null,
          action: data.action as string,
          resourceType: data.resourceType as string,
          resourceId: (data.resourceId as string | null) ?? null,
          metadataJson: data.metadataJson ?? null,
          ipHash: (data.ipHash as string | null) ?? null,
          requestId: (data.requestId as string | null) ?? null,
          traceId: (data.traceId as string | null) ?? null,
          createdAt: new Date("2026-12-01T00:00:00.000Z"),
        };
      }),
    } as unknown as AuditLogRepository;

    const service = new AuditLogService(repo);

    const dto = await RequestContextStore.run(
      {
        requestId: "req-123",
        traceId: "trace-456",
        actorType: "USER",
        actorId: "user-1",
        actorLabel: "user:user-1",
        ipAddress: "203.0.113.9",
      },
      () =>
        service.record({
          organizationId: "org-1",
          workspaceId: "ws-1",
          action: AUDIT_ACTIONS.API_KEY_CREATED,
          resourceType: "api_key",
          resourceId: "key-1",
          metadata: {
            token: "cred_live_supersecret123456",
            smtpPassword: "secret-password",
            safeLabel: "CI Key",
          },
        }),
    );

    expect(dto.requestId).toBe("req-123");
    expect(dto.traceId).toBe("trace-456");
    expect(dto.actorType).toBe("USER");
    expect(dto.actorId).toBe("user-1");
    expect(dto.ipHash).toMatch(/^[a-f0-9]{64}$/);
    const serialized = JSON.stringify(dto.metadataJson);
    expect(serialized).not.toContain("cred_live_supersecret123456");
    expect(serialized).not.toContain("secret-password");
    expect(serialized).toContain("CI Key");
  });

  it("exports formula-safe CSV and valid NDJSON", async () => {
    const repo = {
      listForExport: vi.fn(async () => [
        {
          id: "audit-1",
          organizationId: "org-1",
          workspaceId: null,
          actorType: "USER",
          actorId: "user-1",
          actorLabel: "=SUM(A1:A2)",
          action: AUDIT_ACTIONS.ORG_UPDATED,
          resourceType: "organization",
          resourceId: "org-1",
          metadataJson: { note: "+cmd" },
          ipHash: "abc123",
          requestId: "req-1",
          traceId: "trace-1",
          createdAt: new Date("2026-12-01T10:00:00.000Z"),
        },
      ]),
    } as unknown as AuditLogRepository;

    const service = new AuditLogService(repo);
    const csvRes = await service.exportLogs("org-1", { format: "csv" });
    expect(csvRes.contentType).toContain("text/csv");
    expect(csvRes.body).toContain("'=SUM(A1:A2)");

    const ndjsonRes = await service.exportLogs("org-1", { format: "ndjson" });
    expect(ndjsonRes.contentType).toContain("application/x-ndjson");
    const parsed = JSON.parse(ndjsonRes.body.trim()) as { action: string };
    expect(parsed.action).toBe(AUDIT_ACTIONS.ORG_UPDATED);
  });

  it("batch-resolves actorName for USER audit entries while returning null for SYSTEM and API_KEY (QA-013)", async () => {
    const sampleRows = [
      {
        id: "audit-u1",
        organizationId: "org-1",
        workspaceId: "ws-1",
        actorType: "USER",
        actorId: "user-1",
        actorLabel: "user:user-1",
        action: AUDIT_ACTIONS.ORG_UPDATED,
        resourceType: "organization",
        resourceId: "org-1",
        metadataJson: null,
        ipHash: null,
        requestId: "req-1",
        traceId: null,
        createdAt: new Date("2026-12-01T10:00:00.000Z"),
      },
      {
        id: "audit-sys",
        organizationId: "org-1",
        workspaceId: null,
        actorType: "SYSTEM",
        actorId: null,
        actorLabel: "system",
        action: AUDIT_ACTIONS.ORG_UPDATED,
        resourceType: "organization",
        resourceId: "org-1",
        metadataJson: null,
        ipHash: null,
        requestId: "req-2",
        traceId: null,
        createdAt: new Date("2026-12-01T10:01:00.000Z"),
      },
      {
        id: "audit-key",
        organizationId: "org-1",
        workspaceId: "ws-1",
        actorType: "API_KEY",
        actorId: "key-9",
        actorLabel: "cred_live_xxxx",
        action: AUDIT_ACTIONS.API_KEY_CREATED,
        resourceType: "api_key",
        resourceId: "key-9",
        metadataJson: null,
        ipHash: null,
        requestId: "req-3",
        traceId: null,
        createdAt: new Date("2026-12-01T10:02:00.000Z"),
      },
    ];

    const repo = {
      listPaginated: vi.fn(async () => ({ items: sampleRows, total: sampleRows.length })),
      listCursor: vi.fn(async () => sampleRows),
    } as unknown as AuditLogRepository;

    const findNamesByIds = vi.fn(
      async (ids: readonly string[]) => new Map(ids.map((id) => [id, "Ada Lovelace"])),
    );
    const userRepo = { findNamesByIds };

    const service = new AuditLogService(repo, userRepo as never);
    const listed = await service.listLogs("org-1", { page: 1, limit: 25 });

    expect(findNamesByIds).toHaveBeenCalledTimes(1);
    expect(findNamesByIds).toHaveBeenCalledWith(["user-1"]);
    expect(listed.items[0]?.actorName).toBe("Ada Lovelace");
    expect(listed.items[1]?.actorName).toBeNull();
    expect(listed.items[2]?.actorName).toBeNull();

    const cursored = await service.listLogsCursor("org-1", { limit: 25 });
    expect(cursored.data[0]?.actorName).toBe("Ada Lovelace");
    expect(cursored.data[1]?.actorName).toBeNull();
    expect(cursored.data[2]?.actorName).toBeNull();
  });
});
