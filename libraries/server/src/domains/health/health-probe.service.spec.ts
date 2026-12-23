import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HealthProbeService } from "./health-probe.service.js";
import type { SystemMetaRepository } from "../../database/repositories/system-meta.repository.js";
import type { RateLimiterService } from "../auth/rate-limiter.service.js";
import type { TemporalClientService } from "../../temporal/temporal-client.service.js";
import type { EncryptionService } from "../../providers/encryption/encryption.service.js";
import type { StorageService } from "../../providers/storage/storage.service.js";

describe("HealthProbeService (F019 §4.2)", () => {
  beforeEach(() => {
    vi.stubEnv("SHUTDOWN_GRACE_MS", "0");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function createProbe(overrides?: {
    dbPing?: () => Promise<void>;
    redisCheck?: () => Promise<{
      status: "ok" | "error";
      mode: "redis" | "memory";
      detail?: string;
    }>;
    temporalCheck?: () => Promise<{ connected: boolean; address: string; namespace: string }>;
    encryptionCheck?: () => Promise<void>;
    storageCheck?: () => Promise<void>;
  }) {
    const repo = { ping: overrides?.dbPing ?? vi.fn().mockResolvedValue(undefined) };
    const limiter = {
      checkHealth:
        overrides?.redisCheck ??
        vi.fn().mockResolvedValue({ status: "ok" as const, mode: "memory" as const }),
    };
    const temporal = {
      checkHealth:
        overrides?.temporalCheck ??
        vi
          .fn()
          .mockResolvedValue({ connected: true, address: "127.0.0.1:7233", namespace: "default" }),
    };
    const encryption = {
      verifyHealth: overrides?.encryptionCheck ?? vi.fn().mockResolvedValue(undefined),
    };
    const storage = {
      verifyHealth: overrides?.storageCheck ?? vi.fn().mockResolvedValue(undefined),
    };

    return new HealthProbeService(
      repo as unknown as SystemMetaRepository,
      limiter as unknown as RateLimiterService,
      temporal as unknown as TemporalClientService,
      encryption as unknown as EncryptionService,
      storage as unknown as StorageService,
    );
  }

  it("reports ok when all dependencies pass and flips to degraded when draining", async () => {
    const probe = createProbe();
    const healthy = await probe.checkBackendReadiness();
    expect(healthy.status).toBe("ok");
    expect(healthy.draining).toBe(false);
    expect(healthy.checks.database?.status).toBe("ok");
    expect(healthy.checks.redis?.status).toBe("ok");
    expect(healthy.checks.temporal?.status).toBe("ok");
    expect(healthy.checks.encryption?.status).toBe("ok");
    expect(healthy.checks.storage?.status).toBe("ok");

    const onDrain = vi.fn();
    probe.setDrainCallback(onDrain);
    await probe.beforeApplicationShutdown();
    expect(probe.isDraining()).toBe(true);
    expect(onDrain).toHaveBeenCalledTimes(1);

    const draining = await probe.checkBackendReadiness();
    expect(draining.status).toBe("degraded");
    expect(draining.draining).toBe(true);
  });

  it("sanitizes dependency errors and never leaks credentials or connection strings", async () => {
    const probe = createProbe({
      dbPing: () =>
        Promise.reject(
          new Error("connect ECONNREFUSED postgresql://postgres:supersecret@10.0.0.5:5432/prod"),
        ),
      storageCheck: () => Promise.reject(new Error("AccessDenied for secret-key-xyz")),
    });

    const readiness = await probe.checkBackendReadiness();
    expect(readiness.status).toBe("degraded");
    expect(readiness.checks.database?.status).toBe("error");
    expect(readiness.checks.database?.detail).toBe("Database connectivity check failed");
    expect(readiness.checks.storage?.status).toBe("error");
    expect(readiness.checks.storage?.detail).toBe("Storage provider health check failed");
    expect(JSON.stringify(readiness)).not.toContain("supersecret");
    expect(JSON.stringify(readiness)).not.toContain("secret-key-xyz");
  });
});
