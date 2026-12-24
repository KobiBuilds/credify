import { afterEach, describe, expect, it, vi } from "vitest";
import { NestFactory } from "@nestjs/core";
import { AUDIT_ACTIONS } from "@credify/helpers";
import {
  AuditLogService,
  BillingService,
  EmailSuppressionRepository,
  MaintenanceCleanupService,
  McpSessionService,
  OrganizationRepository,
  QaSeedService,
  RuntimeFlagsService,
  ServerModule,
  TemporalClientModule,
  TemporalClientService,
  UserRepository,
} from "@credify/server";
import {
  parseBillingOrgGrantCreditsArgs,
  parseBillingOrgSetPlanArgs,
  parseBillingOrgSetTrialArgs,
  parseMailSuppressionListArgs,
  parseMaintenanceCleanupArgs,
  parseOrgSuspendArgs,
  parseQaSeedArgs,
  parseUserSuspendArgs,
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

  it("parses and executes all 5 F034 billing:org:* operator CLI commands via ServerModule (AC-7)", async () => {
    expect(parseBillingOrgSetPlanArgs(["org_1", "pro_v2", "--force"])).toEqual({
      orgId: "org_1",
      planKey: "pro_v2",
      force: true,
    });
    expect(parseBillingOrgSetPlanArgs(["org_1"]).error).toBeDefined();
    expect(
      parseBillingOrgGrantCreditsArgs(["org_1", "-50", "--reason", "Pilot correction"]),
    ).toEqual({
      orgId: "org_1",
      delta: -50,
      reason: "Pilot correction",
    });
    expect(parseBillingOrgGrantCreditsArgs(["org_1", "0", "--reason", "Zero"]).error).toBeDefined();
    expect(parseBillingOrgSetTrialArgs(["org_1", "pro_v2", "--days=14"])).toEqual({
      orgId: "org_1",
      planKey: "pro_v2",
      days: 14,
    });
    expect(parseBillingOrgSetTrialArgs(["org_1", "pro_v2", "--days", "0"]).error).toBeDefined();

    const snapshot = { organizationId: "org_1", planKey: "pro_v2", extraCredits: 250 };
    const billingMock = {
      adminShowOrganizationBilling: vi.fn().mockResolvedValue(snapshot),
      adminSetOrganizationPlan: vi.fn().mockResolvedValue(snapshot),
      adminSetOrganizationOverrides: vi.fn().mockResolvedValue(snapshot),
      adminGrantOrganizationCredits: vi.fn().mockResolvedValue(snapshot),
      adminSetOrganizationTrial: vi.fn().mockResolvedValue(snapshot),
    };
    const close = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(NestFactory, "createApplicationContext").mockResolvedValue({
      get: (token: unknown) => {
        expect(token).toBe(BillingService);
        return billingMock;
      },
      close,
    } as never);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await runCli(["node", "cli.js", "billing:org:show", "org_1"])).toBe(0);
    expect(billingMock.adminShowOrganizationBilling).toHaveBeenCalledWith("org_1");

    expect(
      await runCli(["node", "cli.js", "billing:org:set-plan", "org_1", "pro_v2", "--force"]),
    ).toBe(0);
    expect(billingMock.adminSetOrganizationPlan).toHaveBeenCalledWith("org_1", "pro_v2", true);

    expect(
      await runCli([
        "node",
        "cli.js",
        "billing:org:set-overrides",
        "org_1",
        '{"quotas":{"designs":25}}',
      ]),
    ).toBe(0);
    expect(billingMock.adminSetOrganizationOverrides).toHaveBeenCalledWith("org_1", {
      quotas: { designs: 25 },
    });

    expect(await runCli(["node", "cli.js", "billing:org:set-overrides", "org_1", "clear"])).toBe(0);
    expect(billingMock.adminSetOrganizationOverrides).toHaveBeenCalledWith("org_1", null);

    expect(
      await runCli(["node", "cli.js", "billing:org:set-overrides", "org_1", "{bad-json"]),
    ).toBe(1);
    expect(errorSpy).toHaveBeenCalled();

    expect(
      await runCli([
        "node",
        "cli.js",
        "billing:org:grant-credits",
        "org_1",
        "250",
        "--reason",
        "University pilot",
      ]),
    ).toBe(0);
    expect(billingMock.adminGrantOrganizationCredits).toHaveBeenCalledWith(
      "org_1",
      250,
      "University pilot",
    );

    expect(
      await runCli(["node", "cli.js", "billing:org:set-trial", "org_1", "pro_v2", "--days", "30"]),
    ).toBe(0);
    expect(billingMock.adminSetOrganizationTrial).toHaveBeenCalledWith("org_1", "pro_v2", 30);

    expect(logSpy).toHaveBeenCalledWith(JSON.stringify(snapshot, null, 2));
    expect(close).toHaveBeenCalledTimes(6);
  });

  it("parses and executes org:suspend, org:unsuspend, user:suspend, and user:unsuspend with audit logs and MCP session revocation (F035 AC-7)", async () => {
    expect(
      parseOrgSuspendArgs([
        "org_abuse_1",
        "--reason",
        "Phishing credentials",
        "--quarantine-portal",
      ]),
    ).toEqual({
      orgId: "org_abuse_1",
      reason: "Phishing credentials",
      quarantinePortal: true,
    });
    expect(parseOrgSuspendArgs(["org_abuse_1"]).error).toBeDefined();
    expect(parseOrgSuspendArgs(["org_abuse_1", "--reason=Spam", "--unknown"]).error).toBeDefined();

    expect(parseUserSuspendArgs(["usr_abuse_1", "--reason=Account takeover"])).toEqual({
      userId: "usr_abuse_1",
      reason: "Account takeover",
    });
    expect(parseUserSuspendArgs(["usr_abuse_1"]).error).toBeDefined();

    const orgRepo = {
      suspendOrganization: vi.fn().mockResolvedValue({
        found: true,
        revokedMcpFamilyIds: ["fam_1", "fam_2"],
      }),
      unsuspendOrganization: vi.fn().mockResolvedValue({ found: true }),
    };
    const userRepo = {
      suspendUser: vi.fn().mockResolvedValue({
        found: true,
        revokedRefreshTokens: 3,
        revokedMcpTokens: 2,
        revokedMcpFamilyIds: ["fam_u1"],
        organizationIds: ["org_abuse_1"],
      }),
      unsuspendUser: vi.fn().mockResolvedValue({
        found: true,
        organizationIds: ["org_abuse_1"],
      }),
    };
    const mcpSessionService = {
      revokePrincipalSessions: vi.fn().mockResolvedValue(undefined),
    };
    const auditLogService = {
      recordBestEffort: vi.fn().mockResolvedValue(undefined),
    };
    const close = vi.fn().mockResolvedValue(undefined);

    vi.spyOn(NestFactory, "createApplicationContext").mockResolvedValue({
      get: (token: unknown) => {
        if (token === OrganizationRepository) return orgRepo;
        if (token === UserRepository) return userRepo;
        if (token === McpSessionService) return mcpSessionService;
        if (token === AuditLogService) return auditLogService;
        throw new Error(`Unexpected token: ${String(token)}`);
      },
      close,
    } as never);

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(
      await runCli([
        "node",
        "cli.js",
        "org:suspend",
        "org_abuse_1",
        "--reason",
        "Phishing campaign",
        "--quarantine-portal",
      ]),
    ).toBe(0);
    expect(orgRepo.suspendOrganization).toHaveBeenCalledWith(
      "org_abuse_1",
      "Phishing campaign",
      true,
    );
    expect(mcpSessionService.revokePrincipalSessions).toHaveBeenCalledWith("oauth:fam_1");
    expect(mcpSessionService.revokePrincipalSessions).toHaveBeenCalledWith("oauth:fam_2");
    expect(auditLogService.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org_abuse_1",
        actorType: "SYSTEM",
        action: AUDIT_ACTIONS.ORG_SUSPENDED,
      }),
    );

    expect(await runCli(["node", "cli.js", "org:unsuspend", "org_abuse_1"])).toBe(0);
    expect(orgRepo.unsuspendOrganization).toHaveBeenCalledWith("org_abuse_1");
    expect(auditLogService.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org_abuse_1",
        actorType: "SYSTEM",
        action: AUDIT_ACTIONS.ORG_UNSUSPENDED,
      }),
    );

    expect(
      await runCli([
        "node",
        "cli.js",
        "user:suspend",
        "usr_abuse_1",
        "--reason",
        "Compromised password",
      ]),
    ).toBe(0);
    expect(userRepo.suspendUser).toHaveBeenCalledWith("usr_abuse_1", "Compromised password");
    expect(mcpSessionService.revokePrincipalSessions).toHaveBeenCalledWith("oauth:fam_u1");
    expect(auditLogService.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org_abuse_1",
        actorType: "SYSTEM",
        action: AUDIT_ACTIONS.USER_SUSPENDED,
        resourceId: "usr_abuse_1",
      }),
    );

    expect(await runCli(["node", "cli.js", "user:unsuspend", "usr_abuse_1"])).toBe(0);
    expect(userRepo.unsuspendUser).toHaveBeenCalledWith("usr_abuse_1");
    expect(auditLogService.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org_abuse_1",
        actorType: "SYSTEM",
        action: AUDIT_ACTIONS.USER_UNSUSPENDED,
        resourceId: "usr_abuse_1",
      }),
    );

    expect(await runCli(["node", "cli.js", "org:suspend", "org_abuse_1"])).toBe(1);
    expect(errorSpy).toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledTimes(4);
    expect(close).toHaveBeenCalledTimes(4);
  });

  it("parses and executes F036 mail:suppression:list and mail:suppression:remove via ServerModule (AC-5)", async () => {
    expect(
      parseMailSuppressionListArgs([
        "--limit",
        "25",
        "--reason",
        "HARD_BOUNCE",
        "--domain",
        "Example.EDU",
      ]),
    ).toEqual({
      limit: 25,
      reason: "HARD_BOUNCE",
      domain: "example.edu",
    });
    expect(() => parseMailSuppressionListArgs(["--limit", "0"])).toThrow();
    expect(() => parseMailSuppressionListArgs(["--reason", "BOGUS"])).toThrow();

    const suppressionRepo = {
      listSuppressions: vi.fn().mockResolvedValue([
        {
          id: "sup_1",
          emailHash: "a".repeat(64),
          domainPreview: "example.edu",
          reason: "HARD_BOUNCE",
          provider: "resend",
          sourceEventId: "ev_1",
          diagnosticCode: "550 5.1.1",
          createdAt: new Date("2026-12-20T00:00:00.000Z"),
          expiresAt: null,
        },
      ]),
      removeByEmailOrHash: vi.fn().mockResolvedValue({
        deletedCount: 1,
        emailHash: "a".repeat(64),
      }),
    };
    const close = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(NestFactory, "createApplicationContext").mockResolvedValue({
      get: (token: unknown) => {
        expect(token).toBe(EmailSuppressionRepository);
        return suppressionRepo;
      },
      close,
    } as never);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(
      await runCli([
        "node",
        "cli.js",
        "mail:suppression:list",
        "--limit",
        "25",
        "--reason",
        "HARD_BOUNCE",
      ]),
    ).toBe(0);
    expect(suppressionRepo.listSuppressions).toHaveBeenCalledWith({
      limit: 25,
      reason: "HARD_BOUNCE",
      domainPreview: undefined,
    });

    expect(await runCli(["node", "cli.js", "mail:suppression:remove", "bounced@example.edu"])).toBe(
      0,
    );
    expect(suppressionRepo.removeByEmailOrHash).toHaveBeenCalledWith("bounced@example.edu");

    expect(await runCli(["node", "cli.js", "mail:suppression:remove"])).toBe(1);
    expect(errorSpy).toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(2);
  });
});
