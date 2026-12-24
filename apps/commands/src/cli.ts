import "reflect-metadata";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { NestFactory } from "@nestjs/core";
import {
  AUDIT_ACTIONS,
  ConfigurationChecker,
  RUNTIME_FLAG_KEYS,
  isRuntimeFlagKey,
  resolveAppVersion,
  type EmailSuppressionReasonValue,
} from "@credify/helpers";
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
  assertQaSeedAllowed,
} from "@credify/server";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
for (const envPath of new Set([
  path.resolve(process.cwd(), ".env"),
  path.resolve(__dirname, "../../../.env"),
])) {
  if (existsSync(envPath)) {
    dotenv.config({ path: envPath, quiet: true });
  }
}

export function runConfigCheck(env: Record<string, string | undefined> = process.env): number {
  const checker = new ConfigurationChecker(env, {
    readFileSync: (filePath) => readFileSync(filePath, "utf8"),
  });
  const issues = checker.check();

  if (issues.length === 0) {
    console.log(
      `[credify-commands v${resolveAppVersion(env)}] Configuration check passed (0 issues).`,
    );
    return 0;
  }

  for (const issue of issues) {
    const prefix = issue.severity === "error" ? "ERROR" : "WARN";
    console.log(`[${prefix}] ${issue.key}: ${issue.message}`);
  }

  return checker.hasErrors() ? 1 : 0;
}

export async function runTemporalPing(correlationId?: string): Promise<number> {
  const appCtx = await NestFactory.createApplicationContext(TemporalClientModule, {
    logger: ["error", "warn"],
  });

  try {
    const temporalClient = appCtx.get(TemporalClientService);
    const result = await temporalClient.executeSystemPing(
      correlationId ? { correlationId } : undefined,
    );
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] temporal:ping failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runBillingSyncMeters(
  env: Record<string, string | undefined> = process.env,
  snapshotBucketKey?: string,
): Promise<number> {
  if (env.BILLING_ENABLED?.trim() !== "true") {
    console.log("Billing is disabled (self-hosted mode); 0 meter events reported.");
    return 0;
  }

  const appCtx = await NestFactory.createApplicationContext(TemporalClientModule, {
    logger: ["error", "warn"],
  });

  try {
    const temporalClient = appCtx.get(TemporalClientService);
    const result = await temporalClient.executeFlushBillingMeters({
      includeActiveHostedSnapshot: true,
      ...(snapshotBucketKey ? { snapshotBucketKey } : {}),
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion(env)}] billing:sync-meters failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runFlagsList(): Promise<number> {
  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const flagsService = appCtx.get(RuntimeFlagsService);
    const snapshot = await flagsService.getSnapshot();
    console.log(JSON.stringify(snapshot, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] flags:list failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runFlagsSet(flagKey?: string, rawValue?: string): Promise<number> {
  if (!flagKey || !isRuntimeFlagKey(flagKey)) {
    console.error(
      `Invalid runtime flag key "${flagKey ?? ""}". Allowed keys: ${RUNTIME_FLAG_KEYS.join(", ")}`,
    );
    return 1;
  }

  const normalizedVal = rawValue?.trim().toLowerCase();
  if (normalizedVal !== "true" && normalizedVal !== "false") {
    console.error(`Invalid boolean value "${rawValue ?? ""}". Expected "true" or "false".`);
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const flagsService = appCtx.get(RuntimeFlagsService);
    const updated = await flagsService.setFlag(flagKey, normalizedVal === "true");
    console.log(JSON.stringify(updated, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] flags:set failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export function parseMaintenanceCleanupArgs(args: string[]): {
  dryRun: boolean;
  batchSize?: number;
  error?: string;
} {
  let dryRun = false;
  let batchSize: number | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "--") continue;
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--batch-size") {
      const next = args[i + 1];
      const parsed = Number(next);
      if (!next || !Number.isInteger(parsed) || parsed < 1 || parsed > 10_000) {
        return {
          dryRun,
          error: `Invalid --batch-size "${next ?? ""}". Expected integer between 1 and 10000.`,
        };
      }
      batchSize = parsed;
      i += 1;
      continue;
    }
    if (token.startsWith("--batch-size=")) {
      const raw = token.slice("--batch-size=".length);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10_000) {
        return {
          dryRun,
          error: `Invalid --batch-size "${raw}". Expected integer between 1 and 10000.`,
        };
      }
      batchSize = parsed;
      continue;
    }
    return {
      dryRun,
      error: `Unknown argument "${token}" for maintenance:cleanup. Supported flags: --dry-run, --batch-size <n>`,
    };
  }

  return { dryRun, batchSize };
}

export async function runMaintenanceCleanup(args: string[] = []): Promise<number> {
  const parsed = parseMaintenanceCleanupArgs(args);
  if (parsed.error) {
    console.error(`[credify-commands v${resolveAppVersion()}] ${parsed.error}`);
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const cleanupService = appCtx.get(MaintenanceCleanupService);
    const result = await cleanupService.runCleanup({
      dryRun: parsed.dryRun,
      batchSize: parsed.batchSize,
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] maintenance:cleanup failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export function parseQaSeedArgs(args: string[]): {
  orgSlug?: string;
  error?: string;
} {
  let orgSlug: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "--") continue;
    if (token === "--org-slug") {
      const next = args[i + 1]?.trim();
      if (!next || next.startsWith("--")) {
        return { error: "Missing value for --org-slug." };
      }
      orgSlug = next;
      i += 1;
      continue;
    }
    if (token.startsWith("--org-slug=")) {
      const raw = token.slice("--org-slug=".length).trim();
      if (!raw) {
        return { error: "Missing value for --org-slug." };
      }
      orgSlug = raw;
      continue;
    }
    return {
      error: `Unknown argument "${token}" for qa:seed. Supported flags: --org-slug <slug>`,
    };
  }

  return { orgSlug };
}

export async function runQaSeed(
  args: string[] = [],
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  const parsed = parseQaSeedArgs(args);
  if (parsed.error) {
    console.error(`[credify-commands v${resolveAppVersion(env)}] ${parsed.error}`);
    return 1;
  }

  try {
    assertQaSeedAllowed(env);
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion(env)}] qa:seed blocked: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const seedService = appCtx.get(QaSeedService);
    const result = await seedService.runSeed({ orgSlug: parsed.orgSlug, env });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion(env)}] qa:seed failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export function parseBillingOrgSetPlanArgs(args: string[]): {
  orgId?: string;
  planKey?: string;
  force: boolean;
  error?: string;
} {
  let force = false;
  const positional: string[] = [];

  for (const token of args) {
    if (token === "--") continue;
    if (token === "--force") {
      force = true;
      continue;
    }
    if (token.startsWith("--")) {
      return {
        force,
        error: `Unknown argument "${token}" for billing:org:set-plan. Usage: billing:org:set-plan <orgId> <planKey> [--force]`,
      };
    }
    positional.push(token);
  }

  if (positional.length !== 2) {
    return {
      force,
      error: "Usage: billing:org:set-plan <orgId> <planKey> [--force]",
    };
  }

  return { orgId: positional[0], planKey: positional[1], force };
}

export function parseBillingOrgGrantCreditsArgs(args: string[]): {
  orgId?: string;
  delta?: number;
  reason?: string;
  error?: string;
} {
  const positional: string[] = [];
  let reason: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "--") continue;
    if (token === "--reason") {
      const next = args[i + 1];
      if (!next || next.startsWith("--")) {
        return { error: "Missing value for --reason." };
      }
      reason = next;
      i += 1;
      continue;
    }
    if (token.startsWith("--reason=")) {
      const raw = token.slice("--reason=".length);
      if (!raw.trim()) {
        return { error: "Missing value for --reason." };
      }
      reason = raw;
      continue;
    }
    if (token.startsWith("--")) {
      return {
        error: `Unknown argument "${token}" for billing:org:grant-credits. Usage: billing:org:grant-credits <orgId> <delta> --reason <text>`,
      };
    }
    positional.push(token);
  }

  if (positional.length !== 2) {
    return { error: "Usage: billing:org:grant-credits <orgId> <delta> --reason <text>" };
  }

  const parsedDelta = Number(positional[1]);
  if (!Number.isSafeInteger(parsedDelta) || parsedDelta === 0) {
    return { error: `Invalid credit delta "${positional[1]}". Expected a non-zero integer.` };
  }
  if (!reason || !reason.trim()) {
    return { error: "Missing required --reason <text>." };
  }

  return { orgId: positional[0], delta: parsedDelta, reason: reason.trim() };
}

export function parseBillingOrgSetTrialArgs(args: string[]): {
  orgId?: string;
  planKey?: string;
  days?: number;
  error?: string;
} {
  const positional: string[] = [];
  let days: number | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "--") continue;
    if (token === "--days") {
      const next = args[i + 1];
      const parsed = Number(next);
      if (!next || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > 365) {
        return { error: `Invalid --days "${next ?? ""}". Expected integer between 1 and 365.` };
      }
      days = parsed;
      i += 1;
      continue;
    }
    if (token.startsWith("--days=")) {
      const raw = token.slice("--days=".length);
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 365) {
        return { error: `Invalid --days "${raw}". Expected integer between 1 and 365.` };
      }
      days = parsed;
      continue;
    }
    if (token.startsWith("--")) {
      return {
        error: `Unknown argument "${token}" for billing:org:set-trial. Usage: billing:org:set-trial <orgId> <planKey> --days <n>`,
      };
    }
    positional.push(token);
  }

  if (positional.length !== 2) {
    return { error: "Usage: billing:org:set-trial <orgId> <planKey> --days <n>" };
  }
  if (days === undefined) {
    return { error: "Missing required --days <n>." };
  }

  return { orgId: positional[0], planKey: positional[1], days };
}

export async function runBillingOrgShow(args: string[] = []): Promise<number> {
  const positional = args.filter((a) => a !== "--");
  if (positional.length !== 1 || !positional[0]?.trim()) {
    console.error("Usage: billing:org:show <orgId>");
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const billingService = appCtx.get(BillingService);
    const snapshot = await billingService.adminShowOrganizationBilling(positional[0].trim());
    console.log(JSON.stringify(snapshot, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] billing:org:show failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runBillingOrgSetPlan(args: string[] = []): Promise<number> {
  const parsed = parseBillingOrgSetPlanArgs(args);
  if (parsed.error || !parsed.orgId || !parsed.planKey) {
    console.error(`[credify-commands v${resolveAppVersion()}] ${parsed.error ?? "Invalid args."}`);
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const billingService = appCtx.get(BillingService);
    const snapshot = await billingService.adminSetOrganizationPlan(
      parsed.orgId,
      parsed.planKey,
      parsed.force,
    );
    console.log(JSON.stringify(snapshot, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] billing:org:set-plan failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runBillingOrgSetOverrides(args: string[] = []): Promise<number> {
  const positional = args.filter((a) => a !== "--");
  if (positional.length !== 2 || !positional[0]?.trim() || !positional[1]?.trim()) {
    console.error("Usage: billing:org:set-overrides <orgId> <jsonOrClear>");
    return 1;
  }

  const orgId = positional[0].trim();
  const rawOverrides = positional[1].trim();
  let parsedOverrides: unknown | null = null;
  if (rawOverrides.toLowerCase() !== "clear") {
    try {
      parsedOverrides = JSON.parse(rawOverrides) as unknown;
    } catch (err) {
      console.error(
        `[credify-commands v${resolveAppVersion()}] billing:org:set-overrides invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 1;
    }
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const billingService = appCtx.get(BillingService);
    const snapshot = await billingService.adminSetOrganizationOverrides(orgId, parsedOverrides);
    console.log(JSON.stringify(snapshot, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] billing:org:set-overrides failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runBillingOrgGrantCredits(args: string[] = []): Promise<number> {
  const parsed = parseBillingOrgGrantCreditsArgs(args);
  if (parsed.error || !parsed.orgId || parsed.delta === undefined || !parsed.reason) {
    console.error(`[credify-commands v${resolveAppVersion()}] ${parsed.error ?? "Invalid args."}`);
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const billingService = appCtx.get(BillingService);
    const snapshot = await billingService.adminGrantOrganizationCredits(
      parsed.orgId,
      parsed.delta,
      parsed.reason,
    );
    console.log(JSON.stringify(snapshot, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] billing:org:grant-credits failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runBillingOrgSetTrial(args: string[] = []): Promise<number> {
  const parsed = parseBillingOrgSetTrialArgs(args);
  if (parsed.error || !parsed.orgId || !parsed.planKey || parsed.days === undefined) {
    console.error(`[credify-commands v${resolveAppVersion()}] ${parsed.error ?? "Invalid args."}`);
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const billingService = appCtx.get(BillingService);
    const snapshot = await billingService.adminSetOrganizationTrial(
      parsed.orgId,
      parsed.planKey,
      parsed.days,
    );
    console.log(JSON.stringify(snapshot, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] billing:org:set-trial failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export function parseOrgSuspendArgs(args: string[]): {
  orgId?: string;
  reason?: string;
  quarantinePortal: boolean;
  error?: string;
} {
  let quarantinePortal = false;
  let reason: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "--") continue;
    if (token === "--quarantine-portal") {
      quarantinePortal = true;
      continue;
    }
    if (token === "--reason") {
      const next = args[i + 1];
      if (!next || next.startsWith("--")) {
        return { quarantinePortal, error: "Missing value for --reason." };
      }
      reason = next;
      i += 1;
      continue;
    }
    if (token.startsWith("--reason=")) {
      const raw = token.slice("--reason=".length);
      if (!raw.trim()) {
        return { quarantinePortal, error: "Missing value for --reason." };
      }
      reason = raw;
      continue;
    }
    if (token.startsWith("--")) {
      return {
        quarantinePortal,
        error: `Unknown argument "${token}" for org:suspend. Usage: org:suspend <orgId> --reason <text> [--quarantine-portal]`,
      };
    }
    positional.push(token);
  }

  if (positional.length !== 1 || !positional[0]?.trim()) {
    return {
      quarantinePortal,
      error: "Usage: org:suspend <orgId> --reason <text> [--quarantine-portal]",
    };
  }
  if (!reason || !reason.trim()) {
    return { quarantinePortal, error: "Missing required --reason <text>." };
  }

  return { orgId: positional[0].trim(), reason: reason.trim(), quarantinePortal };
}

export function parseUserSuspendArgs(args: string[]): {
  userId?: string;
  reason?: string;
  error?: string;
} {
  let reason: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "--") continue;
    if (token === "--reason") {
      const next = args[i + 1];
      if (!next || next.startsWith("--")) {
        return { error: "Missing value for --reason." };
      }
      reason = next;
      i += 1;
      continue;
    }
    if (token.startsWith("--reason=")) {
      const raw = token.slice("--reason=".length);
      if (!raw.trim()) {
        return { error: "Missing value for --reason." };
      }
      reason = raw;
      continue;
    }
    if (token.startsWith("--")) {
      return {
        error: `Unknown argument "${token}" for user:suspend. Usage: user:suspend <usrId> --reason <text>`,
      };
    }
    positional.push(token);
  }

  if (positional.length !== 1 || !positional[0]?.trim()) {
    return { error: "Usage: user:suspend <usrId> --reason <text>" };
  }
  if (!reason || !reason.trim()) {
    return { error: "Missing required --reason <text>." };
  }

  return { userId: positional[0].trim(), reason: reason.trim() };
}

export async function runOrgSuspend(args: string[] = []): Promise<number> {
  const parsed = parseOrgSuspendArgs(args);
  if (parsed.error || !parsed.orgId || !parsed.reason) {
    console.error(`[credify-commands v${resolveAppVersion()}] ${parsed.error ?? "Invalid args."}`);
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const orgRepo = appCtx.get(OrganizationRepository);
    const mcpSessionService = appCtx.get(McpSessionService);
    const auditLogService = appCtx.get(AuditLogService);

    const res = await orgRepo.suspendOrganization(
      parsed.orgId,
      parsed.reason,
      parsed.quarantinePortal,
    );
    if (!res.found) {
      console.error(
        `[credify-commands v${resolveAppVersion()}] org:suspend failed: Organization "${parsed.orgId}" not found.`,
      );
      return 1;
    }

    for (const familyId of res.revokedMcpFamilyIds) {
      await mcpSessionService.revokePrincipalSessions(`oauth:${familyId}`).catch(() => undefined);
    }

    await auditLogService.recordBestEffort({
      organizationId: parsed.orgId,
      workspaceId: null,
      actorType: "SYSTEM",
      actorLabel: "cli:org:suspend",
      action: AUDIT_ACTIONS.ORG_SUSPENDED,
      resourceType: "organization",
      resourceId: parsed.orgId,
      metadata: {
        reason: parsed.reason,
        quarantinePublicPortal: parsed.quarantinePortal,
        revokedMcpFamilies: res.revokedMcpFamilyIds.length,
      },
    });

    console.log(
      JSON.stringify(
        {
          organizationId: parsed.orgId,
          suspended: true,
          reason: parsed.reason,
          quarantinePublicPortal: parsed.quarantinePortal,
          revokedMcpFamilies: res.revokedMcpFamilyIds.length,
        },
        null,
        2,
      ),
    );
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] org:suspend failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runOrgUnsuspend(args: string[] = []): Promise<number> {
  const positional = args.filter((a) => a !== "--");
  if (positional.length !== 1 || !positional[0]?.trim()) {
    console.error("Usage: org:unsuspend <orgId>");
    return 1;
  }
  const orgId = positional[0].trim();

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const orgRepo = appCtx.get(OrganizationRepository);
    const auditLogService = appCtx.get(AuditLogService);

    const res = await orgRepo.unsuspendOrganization(orgId);
    if (!res.found) {
      console.error(
        `[credify-commands v${resolveAppVersion()}] org:unsuspend failed: Organization "${orgId}" not found.`,
      );
      return 1;
    }

    await auditLogService.recordBestEffort({
      organizationId: orgId,
      workspaceId: null,
      actorType: "SYSTEM",
      actorLabel: "cli:org:unsuspend",
      action: AUDIT_ACTIONS.ORG_UNSUSPENDED,
      resourceType: "organization",
      resourceId: orgId,
      metadata: {},
    });

    console.log(JSON.stringify({ organizationId: orgId, suspended: false }, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] org:unsuspend failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runUserSuspend(args: string[] = []): Promise<number> {
  const parsed = parseUserSuspendArgs(args);
  if (parsed.error || !parsed.userId || !parsed.reason) {
    console.error(`[credify-commands v${resolveAppVersion()}] ${parsed.error ?? "Invalid args."}`);
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const userRepo = appCtx.get(UserRepository);
    const mcpSessionService = appCtx.get(McpSessionService);
    const auditLogService = appCtx.get(AuditLogService);

    const res = await userRepo.suspendUser(parsed.userId, parsed.reason);
    if (!res.found) {
      console.error(
        `[credify-commands v${resolveAppVersion()}] user:suspend failed: User "${parsed.userId}" not found.`,
      );
      return 1;
    }

    for (const familyId of res.revokedMcpFamilyIds) {
      await mcpSessionService.revokePrincipalSessions(`oauth:${familyId}`).catch(() => undefined);
    }

    for (const organizationId of res.organizationIds) {
      await auditLogService.recordBestEffort({
        organizationId,
        workspaceId: null,
        actorType: "SYSTEM",
        actorLabel: "cli:user:suspend",
        action: AUDIT_ACTIONS.USER_SUSPENDED,
        resourceType: "user",
        resourceId: parsed.userId,
        metadata: {
          reason: parsed.reason,
          revokedRefreshTokens: res.revokedRefreshTokens,
          revokedMcpTokens: res.revokedMcpTokens,
        },
      });
    }

    console.log(
      JSON.stringify(
        {
          userId: parsed.userId,
          suspended: true,
          reason: parsed.reason,
          revokedRefreshTokens: res.revokedRefreshTokens,
          revokedMcpTokens: res.revokedMcpTokens,
          revokedMcpFamilies: res.revokedMcpFamilyIds.length,
        },
        null,
        2,
      ),
    );
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] user:suspend failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runUserUnsuspend(args: string[] = []): Promise<number> {
  const positional = args.filter((a) => a !== "--");
  if (positional.length !== 1 || !positional[0]?.trim()) {
    console.error("Usage: user:unsuspend <usrId>");
    return 1;
  }
  const userId = positional[0].trim();

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const userRepo = appCtx.get(UserRepository);
    const auditLogService = appCtx.get(AuditLogService);

    const res = await userRepo.unsuspendUser(userId);
    if (!res.found) {
      console.error(
        `[credify-commands v${resolveAppVersion()}] user:unsuspend failed: User "${userId}" not found.`,
      );
      return 1;
    }

    for (const organizationId of res.organizationIds) {
      await auditLogService.recordBestEffort({
        organizationId,
        workspaceId: null,
        actorType: "SYSTEM",
        actorLabel: "cli:user:unsuspend",
        action: AUDIT_ACTIONS.USER_UNSUSPENDED,
        resourceType: "user",
        resourceId: userId,
        metadata: {},
      });
    }

    console.log(JSON.stringify({ userId, suspended: false }, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] user:unsuspend failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export function parseMailSuppressionListArgs(args: string[]): {
  limit?: number;
  reason?: EmailSuppressionReasonValue;
  domain?: string;
} {
  let limit: number | undefined;
  let reason: EmailSuppressionReasonValue | undefined;
  let domain: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "--") continue;
    if (token === "--limit") {
      const next = args[++i]?.trim();
      const parsed = next ? Number(next) : Number.NaN;
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
        throw new Error("--limit must be an integer between 1 and 500.");
      }
      limit = parsed;
    } else if (token === "--reason") {
      const next = args[++i]?.trim().toUpperCase();
      if (next !== "HARD_BOUNCE" && next !== "COMPLAINT" && next !== "MANUAL") {
        throw new Error("--reason must be HARD_BOUNCE, COMPLAINT, or MANUAL.");
      }
      reason = next;
    } else if (token === "--domain") {
      const next = args[++i]?.trim().toLowerCase();
      if (!next) {
        throw new Error("--domain requires a domain value.");
      }
      domain = next;
    } else {
      throw new Error(`Unknown argument "${token}".`);
    }
  }

  return { limit, reason, domain };
}

export async function runMailSuppressionList(args: string[] = []): Promise<number> {
  let parsed: ReturnType<typeof parseMailSuppressionListArgs>;
  try {
    parsed = parseMailSuppressionListArgs(args);
  } catch (err) {
    console.error(
      `Usage: mail:suppression:list [--limit <1-500>] [--reason HARD_BOUNCE|COMPLAINT|MANUAL] [--domain <host>]\n${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const repo = appCtx.get(EmailSuppressionRepository);
    const items = await repo.listSuppressions({
      limit: parsed.limit,
      reason: parsed.reason,
      domainPreview: parsed.domain,
    });
    console.log(
      JSON.stringify(
        {
          count: items.length,
          items: items.map((row) => ({
            id: row.id,
            emailHash: row.emailHash,
            domainPreview: row.domainPreview,
            reason: row.reason,
            provider: row.provider,
            sourceEventId: row.sourceEventId,
            diagnosticCode: row.diagnosticCode,
            createdAt: row.createdAt.toISOString(),
            expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
          })),
        },
        null,
        2,
      ),
    );
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] mail:suppression:list failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runMailSuppressionRemove(args: string[] = []): Promise<number> {
  const positional = args.filter((a) => a !== "--");
  if (positional.length !== 1 || !positional[0]?.trim()) {
    console.error("Usage: mail:suppression:remove <email-or-sha256-hash>");
    return 1;
  }
  const target = positional[0].trim();

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const repo = appCtx.get(EmailSuppressionRepository);
    const result = await repo.removeByEmailOrHash(target);
    console.log(
      JSON.stringify(
        {
          removed: result.deletedCount > 0,
          deletedCount: result.deletedCount,
          emailHash: result.emailHash,
        },
        null,
        2,
      ),
    );
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] mail:suppression:remove failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runCli(argv: string[] = process.argv): Promise<number> {
  const [, , command = "config:check", ...restArgs] = argv;
  const [arg1, arg2] = restArgs;

  switch (command) {
    case "config:check":
      return runConfigCheck();
    case "temporal:ping":
      return runTemporalPing(arg1);
    case "billing:sync-meters":
      return runBillingSyncMeters(process.env, arg1);
    case "billing:org:show":
      return runBillingOrgShow(restArgs);
    case "billing:org:set-plan":
      return runBillingOrgSetPlan(restArgs);
    case "billing:org:set-overrides":
      return runBillingOrgSetOverrides(restArgs);
    case "billing:org:grant-credits":
      return runBillingOrgGrantCredits(restArgs);
    case "billing:org:set-trial":
      return runBillingOrgSetTrial(restArgs);
    case "org:suspend":
      return runOrgSuspend(restArgs);
    case "org:unsuspend":
      return runOrgUnsuspend(restArgs);
    case "user:suspend":
      return runUserSuspend(restArgs);
    case "user:unsuspend":
      return runUserUnsuspend(restArgs);
    case "mail:suppression:list":
      return runMailSuppressionList(restArgs);
    case "mail:suppression:remove":
      return runMailSuppressionRemove(restArgs);
    case "flags:list":
      return runFlagsList();
    case "flags:set":
      return runFlagsSet(arg1, arg2);
    case "maintenance:cleanup":
      return runMaintenanceCleanup(restArgs);
    case "qa:seed":
      return runQaSeed(restArgs);
    default:
      console.error(
        `Unknown command "${command}". Available commands: config:check, temporal:ping, billing:sync-meters, billing:org:show, billing:org:set-plan, billing:org:set-overrides, billing:org:grant-credits, billing:org:set-trial, org:suspend, org:unsuspend, user:suspend, user:unsuspend, mail:suppression:list, mail:suppression:remove, flags:list, flags:set, maintenance:cleanup, qa:seed`,
      );
      return 1;
  }
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("/cli.js") || process.argv[1].endsWith("\\cli.js"));

if (isEntrypoint) {
  void runCli().then((exitCode) => {
    process.exit(exitCode);
  });
}
