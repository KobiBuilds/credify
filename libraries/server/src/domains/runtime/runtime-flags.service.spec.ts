import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceUnavailableException } from "@nestjs/common";
import { RuntimeFlagsService } from "./runtime-flags.service.js";
import type { SystemMetaRepository } from "../../database/repositories/system-meta.repository.js";

describe("RuntimeFlagsService (F019 §4.4)", () => {
  const originalEnv = { ...process.env };
  let repoMock: {
    findByKeys: ReturnType<typeof vi.fn>;
    upsertFlag: ReturnType<typeof vi.fn>;
  };
  let service: RuntimeFlagsService;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.CREDIFY_MAINTENANCE_MODE;
    delete process.env.CREDIFY_FLAG_MAINTENANCE_MODE;
    delete process.env.CREDIFY_FLAG_BATCH_INGESTION_ENABLED;
    delete process.env.CREDIFY_FLAG_PUBLIC_REGISTRATION_ENABLED;
    delete process.env.CREDIFY_FLAG_MCP_TRANSPORT_ENABLED;
    delete process.env.CREDIFY_FLAG_LMS_AUTO_ISSUANCE_ENABLED;
    delete process.env.CREDIFY_FLAG_WALLET_PASSES_ENABLED;

    repoMock = {
      findByKeys: vi.fn().mockResolvedValue([]),
      upsertFlag: vi
        .fn()
        .mockResolvedValue({ key: "flag:maintenance_mode", value: "true", updatedAt: new Date() }),
    };
    service = new RuntimeFlagsService(repoMock as unknown as SystemMetaRepository);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("returns safe defaults when no DB or env overrides exist and caches DB reads for 5s", async () => {
    const first = await service.getSnapshot();
    const second = await service.getSnapshot();

    expect(first).toEqual({
      maintenance_mode: false,
      batch_ingestion_enabled: true,
      public_registration_enabled: true,
      mcp_transport_enabled: true,
      lms_auto_issuance_enabled: true,
      wallet_passes_enabled: true,
    });
    expect(second).toEqual(first);
    expect(repoMock.findByKeys).toHaveBeenCalledTimes(1);
  });

  it("applies env overrides over DB flags and updates DB + invalidates cache on setFlag()", async () => {
    repoMock.findByKeys.mockResolvedValue([
      { key: "flag:maintenance_mode", value: "true", updatedAt: new Date() },
      { key: "flag:wallet_passes_enabled", value: "false", updatedAt: new Date() },
    ]);

    process.env.CREDIFY_MAINTENANCE_MODE = "false";
    const snap = await service.getSnapshot();
    expect(snap.maintenance_mode).toBe(false);
    expect(snap.wallet_passes_enabled).toBe(false);

    await expect(service.assertFeatureEnabled("wallet_passes_enabled")).rejects.toThrow(
      ServiceUnavailableException,
    );

    delete process.env.CREDIFY_MAINTENANCE_MODE;
    await service.setFlag("wallet_passes_enabled", true);
    expect(repoMock.upsertFlag).toHaveBeenCalledWith("flag:wallet_passes_enabled", "true");
    expect(repoMock.findByKeys).toHaveBeenCalledTimes(2);
  });
});
