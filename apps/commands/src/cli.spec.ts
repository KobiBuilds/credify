import { afterEach, describe, expect, it, vi } from "vitest";
import { NestFactory } from "@nestjs/core";
import {
  MaintenanceCleanupService,
  QaSeedService,
  RuntimeFlagsService,
  ServerModule,
  TemporalClientModule,
  TemporalClientService,
} from "@credify/server";
import {
  parseMaintenanceCleanupArgs,
  parseQaSeedArgs,
  runCli,
  runQaSeed,
  runTemporalPing,
} from "./cli.js";

describe("apps/commands CLI", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("bootstraps client-only TemporalClientModule for temporal:ping, prints JSON, and closes cleanly", async () => {
    const mockResult = {
      workflowVersion: "v1" as const,
      correlationId: "cli-test-1",
      queues: {
        main: {
          queue: "main" as const,
          ok: true as const,
          workerPid: 100,
          checkedAtIso: "2026-11-25T00:00:00.000Z",
          systemRoleCount: 4,
        },
        render: {
          queue: "render" as const,
          ok: true as const,
          workerPid: 100,
          checkedAtIso: "2026-11-25T00:00:00.000Z",
          storageProvider: "local",
        },
        email: {
          queue: "email" as const,
          ok: true as const,
          workerPid: 100,
          checkedAtIso: "2026-11-25T00:00:00.000Z",
          emailProvider: "console",
        },
        webhooks: {
          queue: "webhooks" as const,
          ok: true as const,
          workerPid: 100,
          checkedAtIso: "2026-11-25T00:00:00.000Z",
          billingEnabled: false,
        },
      },
    };
    const executeSystemPing = vi.fn().mockResolvedValue(mockResult);
    const close = vi.fn().mockResolvedValue(undefined);
    const createContextSpy = vi.spyOn(NestFactory, "createApplicationContext").mockResolvedValue({
      get: (token: unknown) => {
        expect(token).toBe(TemporalClientService);
        return { executeSystemPing };
      },
      close,
    } as never);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const code = await runTemporalPing("cli-test-1");
    expect(code).toBe(0);
    expect(createContextSpy).toHaveBeenCalledWith(TemporalClientModule, {
      logger: ["error", "warn"],
    });
    expect(executeSystemPing).toHaveBeenCalledWith({ correlationId: "cli-test-1" });
    expect(logSpy).toHaveBeenCalledWith(JSON.stringify(mockResult, null, 2));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("returns exit code 1 and still closes context when temporal:ping fails", async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(NestFactory, "createApplicationContext").mockResolvedValue({
      get: () => ({
        executeSystemPing: vi.fn().mockRejectedValue(new Error("Workflow timed out")),
      }),
      close,
    } as never);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const code = await runCli(["node", "cli.js", "temporal:ping"]);
    expect(code).toBe(1);
    expect(errorSpy).toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("executes flags:list and flags:set via ServerModule and rejects invalid keys/values (F019)", async () => {
    const snapshot = {
      maintenance_mode: false,
      batch_ingestion_enabled: true,
      public_registration_enabled: true,
      mcp_transport_enabled: true,
      lms_auto_issuance_enabled: true,
      wallet_passes_enabled: true,
    };
    const getSnapshot = vi.fn().mockResolvedValue(snapshot);
    const setFlag = vi.fn().mockResolvedValue({ ...snapshot, maintenance_mode: true });
    const close = vi.fn().mockResolvedValue(undefined);
    const createContextSpy = vi.spyOn(NestFactory, "createApplicationContext").mockResolvedValue({
      get: (token: unknown) => {
        expect(token).toBe(RuntimeFlagsService);
        return { getSnapshot, setFlag };
      },
      close,
    } as never);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(["node", "cli.js", "flags:list"])).toBe(0);
    expect(createContextSpy).toHaveBeenCalledWith(ServerModule, { logger: ["error", "warn"] });
    expect(getSnapshot).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(JSON.stringify(snapshot, null, 2));

    expect(await runCli(["node", "cli.js", "flags:set", "maintenance_mode", "true"])).toBe(0);
    expect(setFlag).toHaveBeenCalledWith("maintenance_mode", true);
    expect(close).toHaveBeenCalledTimes(2);

    expect(await runCli(["node", "cli.js", "flags:set", "unknown_flag", "true"])).toBe(1);
    expect(await runCli(["node", "cli.js", "flags:set", "maintenance_mode", "maybe"])).toBe(1);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("parses multi-flag arguments and executes maintenance:cleanup via ServerModule (F022)", async () => {
    expect(parseMaintenanceCleanupArgs(["--dry-run", "--batch-size", "250"])).toEqual({
      dryRun: true,
      batchSize: 250,
    });
    expect(parseMaintenanceCleanupArgs(["--batch-size=100"])).toEqual({
      dryRun: false,
      batchSize: 100,
    });
    expect(parseMaintenanceCleanupArgs(["--batch-size", "0"]).error).toBeDefined();
    expect(parseMaintenanceCleanupArgs(["--bad-flag"]).error).toBeDefined();

    const cleanupResult = {
      dryRun: true,
      batchSize: 250,
      executedAt: "2026-12-01T00:00:00.000Z",
      refreshTokensDeleted: 2,
      passwordResetTokensDeleted: 1,
      idempotencyRecordsDeleted: 3,
      learnerMagicLinksDeleted: 0,
      mcpAuthCodesDeleted: 0,
      rosterPreflightsExpired: 1,
      rosterPreflightObjectsDeleted: 2,
      rosterPreflightsDeleted: 0,
      webhookDeliveriesCompacted: 4,
      asyncJobsDeleted: 5,
      dsarExportsDeleted: 0,
    };
    const runCleanup = vi.fn().mockResolvedValue(cleanupResult);
    const close = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(NestFactory, "createApplicationContext").mockResolvedValue({
      get: (token: unknown) => {
        expect(token).toBe(MaintenanceCleanupService);
        return { runCleanup };
      },
      close,
    } as never);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(
      await runCli(["node", "cli.js", "maintenance:cleanup", "--dry-run", "--batch-size", "250"]),
    ).toBe(0);
    expect(runCleanup).toHaveBeenCalledWith({ dryRun: true, batchSize: 250 });
    expect(logSpy).toHaveBeenCalledWith(JSON.stringify(cleanupResult, null, 2));
    expect(close).toHaveBeenCalledTimes(1);

    expect(await runCli(["node", "cli.js", "maintenance:cleanup", "--unknown"])).toBe(1);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("parses qa:seed flags, fails closed in NODE_ENV=production without CREDIFY_QA_SEED_ALLOW, and executes QaSeedService (F024)", async () => {
    expect(parseQaSeedArgs(["--org-slug", "my-demo"])).toEqual({ orgSlug: "my-demo" });
    expect(parseQaSeedArgs(["--org-slug=my-demo-2"])).toEqual({ orgSlug: "my-demo-2" });
    expect(parseQaSeedArgs(["--org-slug"]).error).toBeDefined();
    expect(parseQaSeedArgs(["--bad"]).error).toBeDefined();

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const createSpy = vi.spyOn(NestFactory, "createApplicationContext");
    expect(await runQaSeed(["--org-slug", "demo"], { NODE_ENV: "production" })).toBe(1);
    expect(createSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();

    const seedResult = {
      orgSlug: "demo-qa",
      organizationId: "org-1",
      workspaceId: "ws-1",
      adminEmail: "qa-admin@credify.demo",
      createdAdminUser: true,
      generatedPassword: "ephemeral-password",
      designsCount: 4,
      achievementsCount: 3,
      credentialsCount: 4,
      batchesCount: 2,
      asyncJobsCount: 2,
      auditLogsCount: 1,
    };
    const runSeed = vi.fn().mockResolvedValue(seedResult);
    const close = vi.fn().mockResolvedValue(undefined);
    createSpy.mockResolvedValue({
      get: (token: unknown) => {
        expect(token).toBe(QaSeedService);
        return { runSeed };
      },
      close,
    } as never);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(
      await runQaSeed(["--org-slug", "demo-qa"], {
        NODE_ENV: "production",
        CREDIFY_QA_SEED_ALLOW: "true",
      }),
    ).toBe(0);
    expect(runSeed).toHaveBeenCalledWith(expect.objectContaining({ orgSlug: "demo-qa" }));
    expect(logSpy).toHaveBeenCalledWith(JSON.stringify(seedResult, null, 2));
    expect(close).toHaveBeenCalledTimes(1);
  });
});
