import { afterEach, describe, expect, it, vi } from "vitest";
import { NestFactory } from "@nestjs/core";
import {
  RuntimeFlagsService,
  ServerModule,
  TemporalClientModule,
  TemporalClientService,
} from "@credify/server";
import { runCli, runTemporalPing } from "./cli.js";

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
});
