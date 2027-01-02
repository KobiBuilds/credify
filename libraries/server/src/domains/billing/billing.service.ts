import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  DEFAULT_CLOUD_ENTITLEMENTS,
  ISSUANCE_QUOTA_KEYS,
  PLAN_QUOTA_KEYS,
  UNLIMITED_PLAN_QUOTAS,
  generatePrefixedId,
  isValidPlanKey,
  resolveCloudEntitlementsMap,
  resolvePlanQuotasMap,
  resolveSafetyQuotaCeiling,
  validateOrganizationPlanOverrides,
  type BillingCreditPackDto,
  type BillingInterval,
  type BillingOverageConfig,
  type BillingPlanCatalogItemDto,
  type CloudEntitlementKey,
  type CloudEntitlementsMap,
  type OrganizationPlanOverrides,
  type PlanQuotaKey,
  type PlanQuotasMap,
  type PlanUsageMap,
} from "@credify/helpers";
import { Prisma } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import {
  ORGANIZATION_BILLING_SELECT,
  OrganizationRepository,
  type OrganizationBillingRecord,
} from "../../database/repositories/organization.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import { OrgMemberRepository } from "../../database/repositories/org-member.repository.js";
import { OrgInviteRepository } from "../../database/repositories/org-invite.repository.js";
import { CustomDomainRepository } from "../../database/repositories/custom-domain.repository.js";
import {
  BillingWebhookEventRepository,
  sanitizeWebhookErrorMessage,
} from "../../database/repositories/billing-webhook-event.repository.js";
import { MetricsService } from "../../observability/metrics.service.js";
import type { BillingProvider } from "../../providers/billing/billing-provider.interface.js";
import { BillingProviderManager } from "../../providers/billing/billing-provider.manager.js";
import { EmailService } from "../../providers/mail/email.service.js";
import { TemporalClientService } from "../../temporal/temporal-client.service.js";
import type { CreateBillingCheckoutDto } from "../../dtos/billing/create-billing-checkout.dto.js";
import type { CreateCreditPackCheckoutDto } from "../../dtos/billing/create-credit-pack-checkout.dto.js";
import type { CreateBillingPortalDto } from "../../dtos/billing/create-billing-portal.dto.js";
import { RateLimiterService } from "../auth/rate-limiter.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import type {
  BillingEmailPort,
  BillingStorageQuotaPort,
  EmailDailyQuotaOutcome,
} from "./billing.tokens.js";
import { PlanEntitlementRequiredException } from "./plan-entitlement-required.exception.js";
import { PlanLimitExceededException } from "./plan-limit-exceeded.exception.js";
import {
  SafetyLimitExceededException,
  markQuotaRejectionRecorded,
  type SafetyLimitErrorCode,
} from "./safety-limit-exceeded.exception.js";

const MONTHLY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const ANNUAL_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;
const GRACE_ALERT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const MAX_CREDIT_PACK_CREDITS = 1_000_000;
const BYTES_PER_MIB = 1024 * 1024;
const ISSUANCE_QUOTA_SET = new Set<string>(ISSUANCE_QUOTA_KEYS);

/** Dimensions whose breaches ALWAYS emit HTTP 429 RATE_LIMIT_EXCEEDED + Retry-After (F035 §4.1 #23-#24). */
const RATE_LIMIT_QUOTA_SET = new Set<PlanQuotaKey>(["apiRateLimitPerMin", "mcpRateLimitPerMin"]);

/** Pure Layer-2 safety dimensions whose breaches ALWAYS emit HTTP 429 SAFETY_LIMIT_EXCEEDED (F035 §4.1). */
const SAFETY_ONLY_QUOTA_SET = new Set<PlanQuotaKey>([
  "maxConcurrentBatches",
  "rerendersPerDay",
  "dsarExportsPerDay",
  "signingKeys",
  "stagedRosters",
  "emailsPerDay",
  "webhookDeliveriesPerDay",
]);

/** Persistent count/volume dimensions evaluated for over-quota downgrade status (F035 §4.5). */
const OVER_QUOTA_CHECK_KEYS: readonly PlanQuotaKey[] = [
  "monthlyIssued",
  "annualIssued",
  "activeHosted",
  "designs",
  "achievements",
  "workspaces",
  "members",
  "customDomains",
  "apiKeys",
  "webhooks",
  "lmsRegistrations",
  "lmsCourseRules",
  "storageMb",
];

type DbClient = PrismaService | Prisma.TransactionClient;

export type PlanLimitMetric = PlanQuotaKey | "credentials";
export type DailySafetyMetric =
  "rerendersPerDay" | "dsarExportsPerDay" | "emailsPerDay" | "webhookDeliveriesPerDay";
export type OrgRateLimitMetric = "apiRateLimitPerMin" | "mcpRateLimitPerMin";

export interface ResolvedDimensionPolicy {
  limit: number | null;
  source: "plan" | "safety" | "unlimited";
  httpCode: "PLAN_LIMIT_EXCEEDED" | SafetyLimitErrorCode;
}

export interface OrgRateLimitOutcome {
  allowed: boolean;
  limit: number | null;
  remaining: number;
  retryAfterSeconds: number;
  resetAtUnix: number;
  currentCount: number;
}

export interface DowngradeOverQuotaNotice {
  organizationId: string;
  organizationName: string;
  previousPlanKey: string;
  newPlanKey: string;
  overQuotaMetrics: PlanQuotaKey[];
  excessCustomDomains: boolean;
}

export interface ResolvedEffectivePlan {
  mode: "self-hosted" | "cloud";
  planKey: string;
  planLabel: string;
  isHiddenPlan: boolean;
  isTrialActive: boolean;
  trialPlanKey: string | null;
  quotas: PlanQuotasMap;
  entitlements: CloudEntitlementsMap;
  overage: BillingOverageConfig;
  overrides: OrganizationPlanOverrides | null;
}

export interface GraceBufferAlertPayload {
  organizationId: string;
  organizationName: string;
  planKey: string;
  metric: PlanQuotaKey;
  currentUsage: number;
  softLimit: number;
  hardCeiling: number;
}

export interface CredentialsReservationOutcome {
  meterQueued: boolean;
  graceAlert: GraceBufferAlertPayload | null;
}

export interface BillingSummaryResponse {
  billingEnabled: boolean;
  meteredOverageEnabled: boolean;
  mode: "self-hosted" | "cloud";
  planKey: string;
  planLabel: string;
  isHiddenPlan: boolean;
  billingInterval: BillingInterval | null;
  hasHadSubscription: boolean;
  trialEndsAt: Date | null;
  overage: BillingOverageConfig;
  inGraceBuffer: boolean;
  extraCredits: number;
  storageUsedBytes: number;
  overQuotaMetrics: PlanQuotaKey[];
  hasBillingCustomer: boolean;
  hasActiveSubscription: boolean;
  billingPeriodStart: Date | null;
  billingPeriodEnd: Date | null;
  annualPeriodStart: Date | null;
  annualPeriodEnd: Date | null;
  quotas: PlanQuotasMap;
  usage: PlanUsageMap;
  entitlements: CloudEntitlementsMap;
  availablePlans: BillingPlanCatalogItemDto[];
  availableCreditPacks: BillingCreditPackDto[];
}

export interface FlushBillingMeterEventsResult {
  billingEnabled: boolean;
  reportedCount: number;
  failedCount: number;
}

export interface SnapshotActiveHostedMeterResult {
  billingEnabled: boolean;
  snapshotsQueued: number;
}

export interface StripeWebhookResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

export interface AdminOrgBillingSnapshot {
  organizationId: string;
  name: string;
  billingEnabled: boolean;
  planKey: string;
  planLabel: string;
  isHiddenPlan: boolean;
  billingInterval: string | null;
  hasHadSubscription: boolean;
  hasActiveSubscription: boolean;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  trialEndsAt: string | null;
  extraCredits: number;
  periodCredentialsIssued: number;
  periodTestCredentialsIssued: number;
  annualCredentialsIssued: number;
  activeDesignsCount: number;
  storageUsedBytes: number;
  storageUsedMb: number;
  suspendedAt: string | null;
  quarantinePublicPortal: boolean;
  billingPeriodStart: string | null;
  billingPeriodEnd: string | null;
  annualPeriodStart: string | null;
  annualPeriodEnd: string | null;
  planOverridesJson: OrganizationPlanOverrides | null;
  effectiveQuotas: PlanQuotasMap;
  effectiveEntitlements: CloudEntitlementsMap;
  effectiveOverage: BillingOverageConfig;
}

class UnresolvableOrganizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnresolvableOrganizationError";
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asUnixDate(value: unknown): Date | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value * 1000);
  }
  return null;
}

function asBillingInterval(value: unknown): BillingInterval | null {
  return value === "month" || value === "year" ? value : null;
}

function getUtcDayBucket(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function getSecondsUntilUtcMidnight(now = new Date()): number {
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0,
    0,
  );
  return Math.max(1, Math.ceil((nextMidnight - now.getTime()) / 1000));
}

function bytesToRoundedMb(bytes: number): number {
  if (bytes <= 0) return 0;
  return Math.round((bytes / BYTES_PER_MIB) * 100) / 100;
}

function validateRelativeRedirectPath(
  rawPath: string | undefined,
  defaultPath: string,
  fieldName: string,
): string {
  const path = rawPath === undefined ? defaultPath : rawPath.trim();
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    throw new BadRequestException(
      `${fieldName} must be a relative path starting with "/" and must not contain "//" or "\\".`,
    );
  }
  return path;
}

function parseStoredOverrides(raw: Prisma.JsonValue | null): OrganizationPlanOverrides | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const validated = validateOrganizationPlanOverrides(raw);
  return validated.ok ? validated.overrides : null;
}

function computeAxisBounds(
  baseLimit: number | null,
  extraCredits: number,
  overage: BillingOverageConfig,
  metric: PlanQuotaKey,
): { softLimit: number | null; hardCeiling: number | null } {
  if (baseLimit === null) {
    return { softLimit: null, hardCeiling: null };
  }
  if (!ISSUANCE_QUOTA_SET.has(metric)) {
    return { softLimit: baseLimit, hardCeiling: baseLimit };
  }
  const softLimit = baseLimit + extraCredits;
  if (overage.mode === "grace_buffer" && overage.gracePercent && overage.gracePercent > 0) {
    const hardCeiling =
      Math.floor((baseLimit * (100 + overage.gracePercent) + 99) / 100) + extraCredits;
    return { softLimit, hardCeiling };
  }
  return { softLimit, hardCeiling: softLimit };
}

@Injectable()
export class BillingService implements BillingEmailPort, BillingStorageQuotaPort {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly providerManager: BillingProviderManager,
    private readonly organizationRepository: OrganizationRepository,
    private readonly workspaceRepository: WorkspaceRepository,
    private readonly orgMemberRepository: OrgMemberRepository,
    private readonly orgInviteRepository: OrgInviteRepository,
    private readonly webhookEventRepository: BillingWebhookEventRepository,
    @Optional() private readonly temporalClient?: TemporalClientService,
    @Optional() private readonly metricsService?: MetricsService,
    @Optional() private readonly auditLogService?: AuditLogService,
    @Optional() private readonly customDomainRepository?: CustomDomainRepository,
    @Optional() private readonly emailService?: EmailService,
    @Optional() private readonly rateLimiter?: RateLimiterService,
  ) {}

  isBillingEnabled(): boolean {
    return this.providerManager.getActiveProvider().isBillingEnabled();
  }

  /**
   * Resolves an organization's effective plan, quotas, entitlements, and overage mode.
   * Always returns unlimited quotas and all entitlements enabled when BILLING_ENABLED !== "true" (Law #3).
   */
  async resolveEffectivePlan(
    organizationId: string,
    db: DbClient = this.prisma,
    now = new Date(),
  ): Promise<ResolvedEffectivePlan> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return {
        mode: "self-hosted",
        planKey: "self-hosted",
        planLabel: "Self-Hosted · Unlimited",
        isHiddenPlan: false,
        isTrialActive: false,
        trialPlanKey: null,
        quotas: { ...UNLIMITED_PLAN_QUOTAS },
        entitlements: { ...DEFAULT_CLOUD_ENTITLEMENTS },
        overage: { mode: "hard_block" },
        overrides: null,
      };
    }

    const org =
      db === this.prisma
        ? await this.organizationRepository.findBillingById(organizationId)
        : await db.organization.findFirst({
            where: { id: organizationId, deletedAt: null },
            select: ORGANIZATION_BILLING_SELECT,
          });
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    return this.resolveEffectivePlanFromOrg(org, provider, now);
  }

  resolveEffectivePlanFromOrg(
    org: Pick<OrganizationBillingRecord, "id" | "planKey" | "trialEndsAt" | "planOverridesJson">,
    provider: BillingProvider = this.providerManager.getActiveProvider(),
    now = new Date(),
  ): ResolvedEffectivePlan {
    if (!provider.isBillingEnabled()) {
      return {
        mode: "self-hosted",
        planKey: org.planKey,
        planLabel: "Self-Hosted · Unlimited",
        isHiddenPlan: false,
        isTrialActive: false,
        trialPlanKey: null,
        quotas: { ...UNLIMITED_PLAN_QUOTAS },
        entitlements: { ...DEFAULT_CLOUD_ENTITLEMENTS },
        overage: { mode: "hard_block" },
        overrides: null,
      };
    }

    const catalog = provider.getCatalog();
    if (!catalog) {
      return {
        mode: "self-hosted",
        planKey: org.planKey,
        planLabel: "Self-Hosted · Unlimited",
        isHiddenPlan: false,
        isTrialActive: false,
        trialPlanKey: null,
        quotas: { ...UNLIMITED_PLAN_QUOTAS },
        entitlements: { ...DEFAULT_CLOUD_ENTITLEMENTS },
        overage: { mode: "hard_block" },
        overrides: null,
      };
    }

    const overrides = parseStoredOverrides(org.planOverridesJson);
    const defaultPlan = catalog.plans[catalog.defaultPlanKey]!;
    let basePlan = Object.prototype.hasOwnProperty.call(catalog.plans, org.planKey)
      ? catalog.plans[org.planKey]!
      : undefined;

    if (!basePlan) {
      this.logger.error(
        `Organization ${org.id} references unknown planKey "${org.planKey}"; falling back safely to defaultPlanKey "${catalog.defaultPlanKey}".`,
      );
      basePlan = defaultPlan;
    }

    let isTrialActive = false;
    let activeTrialPlanKey: string | null = null;
    if (
      org.trialEndsAt !== null &&
      org.trialEndsAt.getTime() > now.getTime() &&
      overrides?.trialPlanKey &&
      Object.prototype.hasOwnProperty.call(catalog.plans, overrides.trialPlanKey)
    ) {
      basePlan = catalog.plans[overrides.trialPlanKey]!;
      isTrialActive = true;
      activeTrialPlanKey = basePlan.key;
    }

    const mergedQuotas = resolvePlanQuotasMap(basePlan.quotas);
    if (overrides?.quotas) {
      for (const [key, val] of Object.entries(overrides.quotas)) {
        if (val !== undefined) {
          mergedQuotas[key as PlanQuotaKey] = val;
        }
      }
    }

    const mergedEntitlements = resolveCloudEntitlementsMap(basePlan.entitlements);
    if (overrides?.entitlements) {
      for (const [key, val] of Object.entries(overrides.entitlements)) {
        if (typeof val === "boolean") {
          mergedEntitlements[key as CloudEntitlementKey] = val;
        }
      }
    }

    const effectiveOverage: BillingOverageConfig = overrides?.overage
      ? { ...overrides.overage }
      : basePlan.overage
        ? { ...basePlan.overage }
        : { mode: "hard_block" };

    return {
      mode: "cloud",
      planKey: basePlan.key,
      planLabel: basePlan.label,
      isHiddenPlan: basePlan.visibility === "hidden",
      isTrialActive,
      trialPlanKey: activeTrialPlanKey,
      quotas: mergedQuotas,
      entitlements: mergedEntitlements,
      overage: effectiveOverage,
      overrides,
    };
  }

  async getEffectiveEntitlements(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<CloudEntitlementsMap> {
    if (!this.isBillingEnabled()) {
      return { ...DEFAULT_CLOUD_ENTITLEMENTS };
    }
    const effective = await this.resolveEffectivePlan(organizationId, db);
    return effective.entitlements;
  }

  async assertEntitlement(
    organizationId: string,
    entitlement: CloudEntitlementKey,
    db: DbClient = this.prisma,
  ): Promise<void> {
    if (!this.isBillingEnabled()) {
      return;
    }
    const effective = await this.resolveEffectivePlan(organizationId, db);
    if (!effective.entitlements[entitlement]) {
      throw new PlanEntitlementRequiredException({
        entitlement,
        planKey: effective.planKey,
      });
    }
  }

  /**
   * Counts strictly live (`isTest: false`, `deletedAt: null`) non-revoked, non-expired
   * credentials (`status IN ("ACTIVE", "SUSPENDED")`, including future-scheduled `validFrom > now`)
   * for an organization (F018 §4.1, F032 §4.2, Law #5).
   */
  async countActiveHostedCredentials(
    organizationId: string,
    db: DbClient = this.prisma,
    now = new Date(),
  ): Promise<number> {
    if (!db?.issuedCredential || typeof db.issuedCredential.count !== "function") {
      return 0;
    }
    return db.issuedCredential.count({
      where: {
        organizationId,
        isTest: false,
        deletedAt: null,
        status: { in: ["ACTIVE", "SUSPENDED"] },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    });
  }

  async countCredentialsIssuedInWindow(
    organizationId: string,
    isTest: boolean,
    windowStart: Date,
    db: DbClient = this.prisma,
  ): Promise<number> {
    if (!db?.issuedCredential || typeof db.issuedCredential.count !== "function") {
      return 0;
    }
    return db.issuedCredential.count({
      where: {
        organizationId,
        isTest,
        deletedAt: null,
        issuedAt: { gte: windowStart },
      },
    });
  }

  async loadReservedAndActiveHostedCredentials(
    organizationId: string,
    db: DbClient = this.prisma,
    now = new Date(),
  ): Promise<number> {
    const activeCount = await this.countActiveHostedCredentials(organizationId, db, now);
    if (!db?.issuanceBatch || typeof db.issuanceBatch.findMany !== "function") {
      return activeCount;
    }

    const inFlightBatches = await db.issuanceBatch.findMany({
      where: {
        organizationId,
        isTest: false,
        status: { in: ["QUEUED", "PROCESSING"] },
      },
      select: {
        totalCount: true,
        processedCount: true,
        failedCount: true,
      },
    });

    let reservedInFlight = 0;
    for (const batch of inFlightBatches) {
      reservedInFlight += Math.max(0, batch.totalCount - batch.processedCount - batch.failedCount);
    }
    return activeCount + reservedInFlight;
  }

  getEffectiveMonthlyIssued(
    org: Pick<OrganizationBillingRecord, "periodCredentialsIssued" | "billingPeriodEnd">,
    now = new Date(),
  ): number {
    if (org.billingPeriodEnd !== null && now.getTime() >= org.billingPeriodEnd.getTime()) {
      return 0;
    }
    return org.periodCredentialsIssued;
  }

  getEffectiveAnnualIssued(
    org: Pick<OrganizationBillingRecord, "annualCredentialsIssued" | "annualPeriodEnd">,
    now = new Date(),
  ): number {
    if (org.annualPeriodEnd !== null && now.getTime() >= org.annualPeriodEnd.getTime()) {
      return 0;
    }
    return org.annualCredentialsIssued;
  }

  getEffectiveTestMonthlyIssued(
    org: Pick<OrganizationBillingRecord, "periodTestCredentialsIssued" | "testPeriodStart">,
    now = new Date(),
  ): number {
    const start = org.testPeriodStart ?? null;
    if (start !== null && now.getTime() >= start.getTime() + MONTHLY_WINDOW_MS) {
      return 0;
    }
    return org.periodTestCredentialsIssued ?? 0;
  }

  getDefaultPlanKey(): string {
    return this.providerManager.getActiveProvider().getDefaultPlanKey();
  }

  recordQuotaRejection(
    code: "PLAN_LIMIT_EXCEEDED" | SafetyLimitErrorCode,
    metric: string,
    httpStatus: number,
    organizationId: string | null,
    userId?: string,
  ): void {
    this.metricsService?.recordQuotaRejection(code, metric);
    this.logger.warn("Quota or safety limit rejected request.", {
      event: "quota.rejected",
      errorCode: code,
      metric,
      httpStatus,
      organizationId,
      ...(userId ? { userId } : {}),
    });
  }

  private buildPlanLimitException(
    organizationId: string,
    details: {
      metric: PlanQuotaKey | string;
      planKey: string;
      currentUsage: number;
      requestedDelta: number;
      effectiveLimit: number;
    },
  ): PlanLimitExceededException {
    this.recordQuotaRejection("PLAN_LIMIT_EXCEEDED", details.metric, 402, organizationId);
    return markQuotaRejectionRecorded(new PlanLimitExceededException(details));
  }

  private buildSafetyLimitException(
    organizationId: string,
    details: {
      code: SafetyLimitErrorCode;
      metric: PlanQuotaKey | string;
      currentUsage: number;
      effectiveLimit: number;
      retryAfterSeconds: number;
      resetAtUnix?: number;
      message?: string;
    },
  ): SafetyLimitExceededException {
    this.recordQuotaRejection(details.code, details.metric, 429, organizationId);
    return markQuotaRejectionRecorded(new SafetyLimitExceededException(details));
  }

  /**
   * Resolves Layer-1 (Commercial Plan) vs. Layer-2 (Anti-Abuse Safety Ceiling) policy for any
   * of the 25 unified organization dimensions (F035 §4.1).
   */
  resolveDimensionPolicy(
    effective: ResolvedEffectivePlan,
    metric: PlanQuotaKey,
    billingEnabled: boolean,
  ): ResolvedDimensionPolicy {
    const planLimit = billingEnabled ? effective.quotas[metric] : null;
    const safetyLimit = resolveSafetyQuotaCeiling(metric);

    if (RATE_LIMIT_QUOTA_SET.has(metric)) {
      if (planLimit !== null) {
        return { limit: planLimit, source: "plan", httpCode: "RATE_LIMIT_EXCEEDED" };
      }
      if (safetyLimit !== null) {
        return { limit: safetyLimit, source: "safety", httpCode: "RATE_LIMIT_EXCEEDED" };
      }
      return { limit: null, source: "unlimited", httpCode: "RATE_LIMIT_EXCEEDED" };
    }

    if (SAFETY_ONLY_QUOTA_SET.has(metric)) {
      if (planLimit !== null) {
        return { limit: planLimit, source: "plan", httpCode: "SAFETY_LIMIT_EXCEEDED" };
      }
      if (safetyLimit !== null) {
        return { limit: safetyLimit, source: "safety", httpCode: "SAFETY_LIMIT_EXCEEDED" };
      }
      return { limit: null, source: "unlimited", httpCode: "SAFETY_LIMIT_EXCEEDED" };
    }

    if (planLimit !== null) {
      return { limit: planLimit, source: "plan", httpCode: "PLAN_LIMIT_EXCEEDED" };
    }

    if (safetyLimit !== null) {
      return { limit: safetyLimit, source: "safety", httpCode: "SAFETY_LIMIT_EXCEEDED" };
    }

    return { limit: null, source: "unlimited", httpCode: "PLAN_LIMIT_EXCEEDED" };
  }

  resolveEffectiveAuditLogRetentionDays(
    org: Pick<OrganizationBillingRecord, "id" | "planKey" | "trialEndsAt" | "planOverridesJson">,
    now = new Date(),
  ): number | null {
    const provider = this.providerManager.getActiveProvider();
    if (provider.isBillingEnabled()) {
      const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
      if (effective.quotas.auditLogRetentionDays !== null) {
        return effective.quotas.auditLogRetentionDays;
      }
    }
    const envRaw = process.env.RETENTION_AUDIT_LOG_DAYS?.trim();
    if (!envRaw) {
      return null;
    }
    const parsed = Number(envRaw);
    return Number.isSafeInteger(parsed) && parsed >= 30 && parsed <= 3650 ? parsed : null;
  }

  private isPaidMeteredOverageEligible(
    org: Pick<OrganizationBillingRecord, "planKey" | "stripeCustomerId" | "stripeSubscriptionId">,
    effective: ResolvedEffectivePlan,
    provider: BillingProvider,
  ): boolean {
    return (
      effective.overage.mode === "stripe_metered" &&
      org.planKey !== provider.getDefaultPlanKey() &&
      Boolean(org.stripeCustomerId) &&
      Boolean(org.stripeSubscriptionId)
    );
  }

  private buildEffectiveDisplayQuotas(
    effective: ResolvedEffectivePlan,
    extraCredits: number,
    billingEnabled: boolean,
  ): PlanQuotasMap {
    const result = { ...UNLIMITED_PLAN_QUOTAS };
    for (const key of PLAN_QUOTA_KEYS) {
      const base = billingEnabled ? effective.quotas[key] : null;
      if (base !== null) {
        result[key] = ISSUANCE_QUOTA_SET.has(key) ? base + extraCredits : base;
      } else {
        result[key] = resolveSafetyQuotaCeiling(key);
      }
    }
    return result;
  }

  private computeOverQuotaMetrics(
    quotas: PlanQuotasMap,
    usage: PlanUsageMap,
    storageUsedBytes: number,
    billingEnabled: boolean,
  ): PlanQuotaKey[] {
    if (!billingEnabled) {
      return [];
    }
    const over: PlanQuotaKey[] = [];
    for (const key of OVER_QUOTA_CHECK_KEYS) {
      const limit = quotas[key];
      if (limit === null) {
        continue;
      }
      if (key === "storageMb") {
        if (storageUsedBytes > limit * BYTES_PER_MIB) {
          over.push(key);
        }
      } else if (usage[key] > limit) {
        over.push(key);
      }
    }
    return over;
  }

  async getBillingSummary(organizationId: string): Promise<BillingSummaryResponse> {
    const provider = this.providerManager.getActiveProvider();
    const billingEnabled = provider.isBillingEnabled();
    const now = new Date();

    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
    const effectiveQuotas = this.buildEffectiveDisplayQuotas(
      effective,
      org.extraCredits,
      billingEnabled,
    );
    const storageUsedBytes = Number(org.storageUsedBytes ?? 0n);
    const utcDay = getUtcDayBucket(now);
    const monthlyWindowStart = new Date(now.getTime() - MONTHLY_WINDOW_MS);
    const annualWindowStart = new Date(now.getTime() - ANNUAL_WINDOW_MS);
    const fallbackTestCount =
      !billingEnabled && resolveSafetyQuotaCeiling("testCredentialsMonthly") === null;

    const [
      activeHostedCount,
      selfHostedMonthlyIssued,
      selfHostedAnnualIssued,
      selfHostedTestMonthlyIssued,
      workspacesCount,
      activeMembersCount,
      pendingInvitesCount,
      customDomainsCount,
      achievementsCount,
      apiKeysCount,
      webhooksCount,
      lmsRegistrationsCount,
      lmsCourseRulesCount,
      signingKeysCount,
      stagedRostersCount,
      concurrentBatchesCount,
      rerendersToday,
      dsarExportsToday,
      emailsToday,
      webhookDeliveriesToday,
      apiRateCurrent,
      mcpRateCurrent,
    ] = await Promise.all([
      this.countActiveHostedCredentials(organizationId, this.prisma, now),
      billingEnabled
        ? Promise.resolve(0)
        : this.countCredentialsIssuedInWindow(
            organizationId,
            false,
            monthlyWindowStart,
            this.prisma,
          ),
      billingEnabled
        ? Promise.resolve(0)
        : this.countCredentialsIssuedInWindow(
            organizationId,
            false,
            annualWindowStart,
            this.prisma,
          ),
      fallbackTestCount
        ? this.countCredentialsIssuedInWindow(organizationId, true, monthlyWindowStart, this.prisma)
        : Promise.resolve(0),
      this.workspaceRepository.countActiveInOrg(organizationId),
      this.orgMemberRepository.countActiveByOrganization(organizationId),
      this.orgInviteRepository.countPendingUnexpiredByOrganization(organizationId),
      this.countActiveCustomDomains(organizationId, this.prisma),
      this.countActiveAchievements(organizationId, this.prisma),
      this.countActiveApiKeys(organizationId, this.prisma),
      this.countActiveWebhooks(organizationId, this.prisma),
      this.countActiveLmsRegistrations(organizationId, this.prisma),
      this.countActiveLmsCourseRules(organizationId, this.prisma),
      this.countActiveSigningKeys(organizationId, this.prisma),
      this.countStagedRosters(organizationId, this.prisma),
      this.countConcurrentBatches(organizationId, this.prisma),
      this.readRateCounter(`org:${organizationId}:rerendersPerDay:${utcDay}`),
      this.readRateCounter(`org:${organizationId}:dsarExportsPerDay:${utcDay}`),
      this.readRateCounter(`org:${organizationId}:emailsPerDay:${utcDay}`),
      this.readRateCounter(`org:${organizationId}:webhookDeliveriesPerDay:${utcDay}`),
      this.readRateCounter(`org:${organizationId}:apiRateLimitPerMin`),
      this.readRateCounter(`org:${organizationId}:mcpRateLimitPerMin`),
    ]);

    const usage: PlanUsageMap = {
      monthlyIssued: billingEnabled
        ? this.getEffectiveMonthlyIssued(org, now)
        : selfHostedMonthlyIssued,
      annualIssued: billingEnabled
        ? this.getEffectiveAnnualIssued(org, now)
        : selfHostedAnnualIssued,
      activeHosted: activeHostedCount,
      testCredentialsMonthly: fallbackTestCount
        ? selfHostedTestMonthlyIssued
        : this.getEffectiveTestMonthlyIssued(org, now),
      maxBatchSize: 0,
      maxConcurrentBatches: concurrentBatchesCount,
      rerendersPerDay: rerendersToday,
      dsarExportsPerDay: dsarExportsToday,
      designs: org.activeDesignsCount,
      achievements: achievementsCount,
      workspaces: workspacesCount,
      members: activeMembersCount + pendingInvitesCount,
      customDomains: customDomainsCount,
      apiKeys: apiKeysCount,
      webhooks: webhooksCount,
      lmsRegistrations: lmsRegistrationsCount,
      lmsCourseRules: lmsCourseRulesCount,
      signingKeys: signingKeysCount,
      stagedRosters: stagedRostersCount,
      storageMb: bytesToRoundedMb(storageUsedBytes),
      emailsPerDay: emailsToday,
      webhookDeliveriesPerDay: webhookDeliveriesToday,
      apiRateLimitPerMin: apiRateCurrent,
      mcpRateLimitPerMin: mcpRateCurrent,
      auditLogRetentionDays: effective.quotas.auditLogRetentionDays ?? 0,
    };

    let inGraceBuffer = false;
    if (billingEnabled && effective.overage.mode === "grace_buffer") {
      for (const axis of ISSUANCE_QUOTA_KEYS) {
        const softLimit = effectiveQuotas[axis];
        if (softLimit !== null && usage[axis] > softLimit) {
          inGraceBuffer = true;
          break;
        }
      }
    }

    const overQuotaMetrics = this.computeOverQuotaMetrics(
      effectiveQuotas,
      usage,
      storageUsedBytes,
      billingEnabled,
    );

    return {
      billingEnabled,
      meteredOverageEnabled: billingEnabled && effective.overage.mode === "stripe_metered",
      mode: billingEnabled ? "cloud" : "self-hosted",
      planKey: effective.planKey,
      planLabel: effective.planLabel,
      isHiddenPlan: effective.isHiddenPlan,
      billingInterval: asBillingInterval(org.billingInterval),
      hasHadSubscription: org.hasHadSubscription,
      trialEndsAt: effective.isTrialActive ? org.trialEndsAt : null,
      overage: effective.overage,
      inGraceBuffer,
      extraCredits: org.extraCredits,
      storageUsedBytes,
      overQuotaMetrics,
      hasBillingCustomer: Boolean(org.stripeCustomerId),
      hasActiveSubscription: Boolean(org.stripeSubscriptionId),
      billingPeriodStart: org.billingPeriodStart,
      billingPeriodEnd: org.billingPeriodEnd,
      annualPeriodStart: org.annualPeriodStart,
      annualPeriodEnd: org.annualPeriodEnd,
      quotas: effectiveQuotas,
      usage,
      entitlements: effective.entitlements,
      availablePlans: provider.getPublicPlanCatalog(),
      availableCreditPacks: provider.getPublicCreditPacks(),
    };
  }

  async assertPlanLimit(
    organizationId: string,
    metric: PlanLimitMetric,
    requestedDelta = 1,
  ): Promise<void> {
    if (!Number.isInteger(requestedDelta) || requestedDelta < 1) {
      throw new BadRequestException("Requested quota delta must be a positive integer.");
    }

    const provider = this.providerManager.getActiveProvider();
    const billingEnabled = provider.isBillingEnabled();

    // Pure commercial credential issuance is bypassed when self-hosted (Law #3).
    if (metric === "credentials" && !billingEnabled) {
      return;
    }

    if (metric !== "credentials" && !billingEnabled && resolveSafetyQuotaCeiling(metric) === null) {
      return;
    }

    const now = new Date();
    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
    const overageEligible =
      billingEnabled && this.isPaidMeteredOverageEligible(org, effective, provider);

    if (metric === "credentials") {
      if (overageEligible) {
        return;
      }

      for (const axis of ISSUANCE_QUOTA_KEYS) {
        const { hardCeiling } = computeAxisBounds(
          effective.quotas[axis],
          org.extraCredits,
          effective.overage,
          axis,
        );
        if (hardCeiling === null) {
          continue;
        }
        const currentUsage = await this.loadCurrentUsage(organizationId, org, axis, now);
        if (currentUsage + requestedDelta > hardCeiling) {
          throw this.buildPlanLimitException(organizationId, {
            metric: axis,
            planKey: effective.planKey,
            currentUsage,
            requestedDelta,
            effectiveLimit: hardCeiling,
          });
        }
      }
      return;
    }

    if (ISSUANCE_QUOTA_SET.has(metric) && overageEligible) {
      return;
    }

    const policy = this.resolveDimensionPolicy(effective, metric, billingEnabled);
    if (policy.limit === null) {
      return;
    }

    const effectiveCeiling = ISSUANCE_QUOTA_SET.has(metric)
      ? (computeAxisBounds(policy.limit, org.extraCredits, effective.overage, metric).hardCeiling ??
        policy.limit)
      : policy.limit;

    const currentUsage = await this.loadCurrentUsage(organizationId, org, metric, now);
    if (currentUsage + requestedDelta > effectiveCeiling) {
      if (policy.httpCode === "PLAN_LIMIT_EXCEEDED") {
        throw this.buildPlanLimitException(organizationId, {
          metric,
          planKey: effective.planKey,
          currentUsage,
          requestedDelta,
          effectiveLimit: effectiveCeiling,
        });
      }

      const retryAfterSeconds =
        metric === "maxConcurrentBatches"
          ? 30
          : metric === "testCredentialsMonthly"
            ? this.computeTestWindowRetryAfterSeconds(org, now)
            : 3_600;
      throw this.buildSafetyLimitException(organizationId, {
        code: policy.httpCode,
        metric,
        currentUsage,
        effectiveLimit: effectiveCeiling,
        retryAfterSeconds,
        resetAtUnix: Math.ceil(now.getTime() / 1000) + retryAfterSeconds,
      });
    }
  }

  private computeTestWindowRetryAfterSeconds(
    org: Pick<OrganizationBillingRecord, "testPeriodStart">,
    now: Date,
  ): number {
    if (!org.testPeriodStart) {
      return 3_600;
    }
    const endMs = org.testPeriodStart.getTime() + MONTHLY_WINDOW_MS;
    return Math.max(1, Math.ceil((endMs - now.getTime()) / 1000));
  }

  /**
   * Atomically reserves `testCredentialsMonthly` quota under an `Organization` row lock using
   * a uniform rolling 30-day `testPeriodStart` window (F035 §4.1 #4 / AC-4).
   */
  async reserveTestCredentialsQuota(
    tx: Prisma.TransactionClient,
    organizationId: string,
    count: number,
  ): Promise<void> {
    if (!Number.isInteger(count) || count < 1) {
      throw new BadRequestException(
        "Test credential reservation count must be a positive integer.",
      );
    }

    const provider = this.providerManager.getActiveProvider();
    const billingEnabled = provider.isBillingEnabled();
    const safetyLimit = resolveSafetyQuotaCeiling("testCredentialsMonthly");

    // Still track counter when tx supports organization updates, or skip quickly if self-hosted unlimited without test tracking
    if (!billingEnabled && safetyLimit === null) {
      return;
    }

    const org = await this.lockActiveOrganizationTx(tx, organizationId);
    const now = new Date();
    const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
    const policy = this.resolveDimensionPolicy(effective, "testCredentialsMonthly", billingEnabled);

    const existingStart = org.testPeriodStart ?? null;
    const isWindowExpired =
      existingStart !== null && now.getTime() >= existingStart.getTime() + MONTHLY_WINDOW_MS;
    const needsRoll = existingStart === null || isWindowExpired;
    const effectiveTestIssued = needsRoll ? 0 : (org.periodTestCredentialsIssued ?? 0);
    const nextTestStart = needsRoll ? now : existingStart;

    if (policy.limit !== null && effectiveTestIssued + count > policy.limit) {
      if (policy.httpCode === "PLAN_LIMIT_EXCEEDED") {
        throw this.buildPlanLimitException(organizationId, {
          metric: "testCredentialsMonthly",
          planKey: effective.planKey,
          currentUsage: effectiveTestIssued,
          requestedDelta: count,
          effectiveLimit: policy.limit,
        });
      }
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((nextTestStart.getTime() + MONTHLY_WINDOW_MS - now.getTime()) / 1000),
      );
      throw this.buildSafetyLimitException(organizationId, {
        code: policy.httpCode,
        metric: "testCredentialsMonthly",
        currentUsage: effectiveTestIssued,
        effectiveLimit: policy.limit,
        retryAfterSeconds,
        resetAtUnix: Math.ceil(now.getTime() / 1000) + retryAfterSeconds,
      });
    }

    await tx.organization.update({
      where: { id: organizationId },
      data: {
        periodTestCredentialsIssued: effectiveTestIssued + count,
        testPeriodStart: nextTestStart,
      },
      select: { id: true },
    });
  }

  /**
   * Enforces `#5 maxBatchSize`: hard transport surface cap returns `400`;
   * commercial plan limit returns `402 PLAN_LIMIT_EXCEEDED`; Layer-2 safety cap returns `429 SAFETY_LIMIT_EXCEEDED`.
   */
  async assertBatchSizeLimit(
    organizationId: string,
    itemCount: number,
    surfaceCap: number,
  ): Promise<void> {
    if (!Number.isInteger(itemCount) || itemCount < 1) {
      throw new BadRequestException("Batch must contain at least 1 item.");
    }
    if (itemCount > surfaceCap) {
      throw new BadRequestException(
        `Batch items must contain between 1 and ${surfaceCap} entries.`,
      );
    }

    const provider = this.providerManager.getActiveProvider();
    const billingEnabled = provider.isBillingEnabled();
    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const effective = this.resolveEffectivePlanFromOrg(org, provider);
    const policy = this.resolveDimensionPolicy(effective, "maxBatchSize", billingEnabled);
    if (policy.limit === null || itemCount <= policy.limit) {
      return;
    }

    if (policy.httpCode === "PLAN_LIMIT_EXCEEDED") {
      throw this.buildPlanLimitException(organizationId, {
        metric: "maxBatchSize",
        planKey: effective.planKey,
        currentUsage: itemCount,
        requestedDelta: itemCount,
        effectiveLimit: policy.limit,
      });
    }

    throw this.buildSafetyLimitException(organizationId, {
      code: policy.httpCode,
      metric: "maxBatchSize",
      currentUsage: itemCount,
      effectiveLimit: policy.limit,
      retryAfterSeconds: 60,
      resetAtUnix: Math.ceil(Date.now() / 1000) + 60,
    });
  }

  async assertConcurrentBatchesLimit(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<void> {
    const provider = this.providerManager.getActiveProvider();
    const billingEnabled = provider.isBillingEnabled();
    const org =
      db === this.prisma
        ? await this.organizationRepository.findBillingById(organizationId)
        : await db.organization.findFirst({
            where: { id: organizationId, deletedAt: null },
            select: ORGANIZATION_BILLING_SELECT,
          });
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const effective = this.resolveEffectivePlanFromOrg(org, provider);
    const policy = this.resolveDimensionPolicy(effective, "maxConcurrentBatches", billingEnabled);
    if (policy.limit === null) {
      return;
    }

    const current = await this.countConcurrentBatches(organizationId, db);
    if (current + 1 > policy.limit) {
      throw this.buildSafetyLimitException(organizationId, {
        code: "SAFETY_LIMIT_EXCEEDED",
        metric: "maxConcurrentBatches",
        currentUsage: current,
        effectiveLimit: policy.limit,
        retryAfterSeconds: 30,
        resetAtUnix: Math.ceil(Date.now() / 1000) + 30,
      });
    }
  }

  async assertStorageQuota(organizationId: string, additionalBytes: number): Promise<void> {
    if (additionalBytes <= 0) {
      return;
    }
    const provider = this.providerManager.getActiveProvider();
    const billingEnabled = provider.isBillingEnabled();
    if (!billingEnabled && resolveSafetyQuotaCeiling("storageMb") === null) {
      return;
    }

    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const effective = this.resolveEffectivePlanFromOrg(org, provider);
    const policy = this.resolveDimensionPolicy(effective, "storageMb", billingEnabled);
    if (policy.limit === null) {
      return;
    }

    const currentBytes = Number(org.storageUsedBytes ?? 0n);
    const limitBytes = policy.limit * BYTES_PER_MIB;
    if (currentBytes + additionalBytes <= limitBytes) {
      return;
    }

    const currentMb = bytesToRoundedMb(currentBytes);
    const deltaMb = Math.max(1, Math.ceil(additionalBytes / BYTES_PER_MIB));
    if (policy.httpCode === "PLAN_LIMIT_EXCEEDED") {
      throw this.buildPlanLimitException(organizationId, {
        metric: "storageMb",
        planKey: effective.planKey,
        currentUsage: currentMb,
        requestedDelta: deltaMb,
        effectiveLimit: policy.limit,
      });
    }

    throw this.buildSafetyLimitException(organizationId, {
      code: policy.httpCode,
      metric: "storageMb",
      currentUsage: currentMb,
      effectiveLimit: policy.limit,
      retryAfterSeconds: 3_600,
      resetAtUnix: Math.ceil(Date.now() / 1000) + 3_600,
    });
  }

  async consumeDailySafetyQuota(
    organizationId: string,
    metric: DailySafetyMetric,
    count = 1,
    mode: "sync" | "async" = "sync",
  ): Promise<EmailDailyQuotaOutcome> {
    const provider = this.providerManager.getActiveProvider();
    const billingEnabled = provider.isBillingEnabled();
    const now = new Date();
    const retryFallback = getSecondsUntilUtcMidnight(now);
    const resetFallback = Math.ceil(now.getTime() / 1000) + retryFallback;

    let effectiveLimit: number | null = resolveSafetyQuotaCeiling(metric);
    if (billingEnabled) {
      const org = await this.organizationRepository.findBillingById(organizationId);
      if (org) {
        const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
        effectiveLimit = this.resolveDimensionPolicy(effective, metric, billingEnabled).limit;
      }
    }

    if (effectiveLimit === null || !this.rateLimiter) {
      return {
        allowed: true,
        currentUsage: 0,
        effectiveLimit,
        retryAfterSeconds: retryFallback,
        resetAtUnix: resetFallback,
      };
    }

    const key = `org:${organizationId}:${metric}:${getUtcDayBucket(now)}`;
    const result = await this.rateLimiter.consume(key, effectiveLimit, retryFallback, count);
    const currentUsage = result.currentCount ?? effectiveLimit - result.remaining;

    if (!result.allowed) {
      if (mode === "sync") {
        throw this.buildSafetyLimitException(organizationId, {
          code: "SAFETY_LIMIT_EXCEEDED",
          metric,
          currentUsage,
          effectiveLimit,
          retryAfterSeconds: result.retryAfterSeconds,
          resetAtUnix: result.resetAtUnix,
        });
      }
      this.recordQuotaRejection("SAFETY_LIMIT_EXCEEDED", metric, 429, organizationId);
    }

    return {
      allowed: result.allowed,
      currentUsage,
      effectiveLimit,
      retryAfterSeconds: result.retryAfterSeconds,
      resetAtUnix: result.resetAtUnix,
    };
  }

  async consumeEmailDailyQuota(
    organizationId: string,
    count = 1,
    mode: "sync" | "async" = "sync",
  ): Promise<EmailDailyQuotaOutcome> {
    return this.consumeDailySafetyQuota(organizationId, "emailsPerDay", count, mode);
  }

  async consumeWebhookDeliveryQuota(
    organizationId: string,
    count = 1,
    mode: "sync" | "async" = "sync",
  ): Promise<EmailDailyQuotaOutcome> {
    return this.consumeDailySafetyQuota(organizationId, "webhookDeliveriesPerDay", count, mode);
  }

  async consumeOrgRateLimit(
    organizationId: string,
    metric: OrgRateLimitMetric,
    cost = 1,
  ): Promise<OrgRateLimitOutcome> {
    const provider = this.providerManager.getActiveProvider();
    const billingEnabled = provider.isBillingEnabled();
    const now = new Date();

    let effectiveLimit: number | null = resolveSafetyQuotaCeiling(metric);
    if (billingEnabled) {
      const org = await this.organizationRepository.findBillingById(organizationId);
      if (org) {
        const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
        effectiveLimit = this.resolveDimensionPolicy(effective, metric, billingEnabled).limit;
      }
    }

    const fallbackReset = Math.ceil(now.getTime() / 1000) + 60;
    if (effectiveLimit === null || !this.rateLimiter) {
      return {
        allowed: true,
        limit: effectiveLimit,
        remaining: effectiveLimit ?? 999_999,
        retryAfterSeconds: 60,
        resetAtUnix: fallbackReset,
        currentCount: 0,
      };
    }

    const key = `org:${organizationId}:${metric}`;
    const result = await this.rateLimiter.consume(key, effectiveLimit, 60, cost);
    const currentCount = result.currentCount ?? effectiveLimit - result.remaining;
    if (!result.allowed) {
      this.recordQuotaRejection("RATE_LIMIT_EXCEEDED", metric, 429, organizationId);
    }

    return {
      allowed: result.allowed,
      limit: effectiveLimit,
      remaining: result.remaining,
      retryAfterSeconds: result.retryAfterSeconds,
      resetAtUnix: result.resetAtUnix,
      currentCount,
    };
  }

  /**
   * Lock-free read-only pre-flight quota check invoked BEFORE Cloud KMS key decryption and
   * status-list slot allocation so already-over-quota callers fail fast (402 / 429) without
   * burning KMS RPCs, signing CPU, or bitstring slots. Step 3's row-locked reservation remains
   * the authoritative atomic concurrency gate.
   */
  async preflightCredentialsQuota(
    organizationId: string,
    count: number,
    isTest = false,
  ): Promise<void> {
    if (!Number.isInteger(count) || count < 1) {
      throw new BadRequestException("Credential reservation count must be a positive integer.");
    }

    const provider = this.providerManager.getActiveProvider();
    const billingEnabled = provider.isBillingEnabled();

    if (isTest) {
      const safetyLimit = resolveSafetyQuotaCeiling("testCredentialsMonthly");
      if (!billingEnabled && safetyLimit === null) {
        return;
      }
      const org = await this.prisma.organization.findFirst({
        where: { id: organizationId, deletedAt: null },
        select: ORGANIZATION_BILLING_SELECT,
      });
      if (!org) {
        throw new NotFoundException("Organization not found.");
      }
      const now = new Date();
      const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
      const policy = this.resolveDimensionPolicy(
        effective,
        "testCredentialsMonthly",
        billingEnabled,
      );
      const existingStart = org.testPeriodStart ?? null;
      const isWindowExpired =
        existingStart !== null && now.getTime() >= existingStart.getTime() + MONTHLY_WINDOW_MS;
      const needsRoll = existingStart === null || isWindowExpired;
      const effectiveTestIssued = needsRoll ? 0 : (org.periodTestCredentialsIssued ?? 0);
      const nextTestStart = needsRoll ? now : existingStart;

      if (policy.limit !== null && effectiveTestIssued + count > policy.limit) {
        if (policy.httpCode === "PLAN_LIMIT_EXCEEDED") {
          throw this.buildPlanLimitException(organizationId, {
            metric: "testCredentialsMonthly",
            planKey: effective.planKey,
            currentUsage: effectiveTestIssued,
            requestedDelta: count,
            effectiveLimit: policy.limit,
          });
        }
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((nextTestStart.getTime() + MONTHLY_WINDOW_MS - now.getTime()) / 1000),
        );
        throw this.buildSafetyLimitException(organizationId, {
          code: policy.httpCode,
          metric: "testCredentialsMonthly",
          currentUsage: effectiveTestIssued,
          effectiveLimit: policy.limit,
          retryAfterSeconds,
          resetAtUnix: Math.ceil(now.getTime() / 1000) + retryAfterSeconds,
        });
      }
      return;
    }

    if (!billingEnabled) {
      return;
    }

    const org = await this.prisma.organization.findFirst({
      where: { id: organizationId, deletedAt: null },
      select: ORGANIZATION_BILLING_SELECT,
    });
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const now = new Date();
    const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
    if (this.isPaidMeteredOverageEligible(org, effective, provider)) {
      return;
    }

    let nextExtraCredits = org.extraCredits;

    const isMonthlyWindowExpired =
      org.billingPeriodEnd !== null && now.getTime() >= org.billingPeriodEnd.getTime();
    const needsMonthlyRoll =
      org.billingPeriodStart === null || org.billingPeriodEnd === null || isMonthlyWindowExpired;
    if (isMonthlyWindowExpired && effective.quotas.monthlyIssued !== null) {
      const monthlyOverage = Math.max(
        0,
        org.periodCredentialsIssued - effective.quotas.monthlyIssued,
      );
      nextExtraCredits = Math.max(0, nextExtraCredits - monthlyOverage);
    }
    const effectiveMonthlyIssued = needsMonthlyRoll ? 0 : org.periodCredentialsIssued;

    const isAnnualWindowExpired =
      org.annualPeriodEnd !== null && now.getTime() >= org.annualPeriodEnd.getTime();
    const needsAnnualRoll =
      org.annualPeriodStart === null || org.annualPeriodEnd === null || isAnnualWindowExpired;
    if (
      isAnnualWindowExpired &&
      effective.quotas.monthlyIssued === null &&
      effective.quotas.annualIssued !== null
    ) {
      const annualOverage = Math.max(
        0,
        org.annualCredentialsIssued - effective.quotas.annualIssued,
      );
      nextExtraCredits = Math.max(0, nextExtraCredits - annualOverage);
    }
    const effectiveAnnualIssued = needsAnnualRoll ? 0 : org.annualCredentialsIssued;

    const monthlyBounds = computeAxisBounds(
      effective.quotas.monthlyIssued,
      nextExtraCredits,
      effective.overage,
      "monthlyIssued",
    );
    if (
      monthlyBounds.hardCeiling !== null &&
      effectiveMonthlyIssued + count > monthlyBounds.hardCeiling
    ) {
      throw this.buildPlanLimitException(organizationId, {
        metric: "monthlyIssued",
        planKey: effective.planKey,
        currentUsage: effectiveMonthlyIssued,
        requestedDelta: count,
        effectiveLimit: monthlyBounds.hardCeiling,
      });
    }

    const annualBounds = computeAxisBounds(
      effective.quotas.annualIssued,
      nextExtraCredits,
      effective.overage,
      "annualIssued",
    );
    if (
      annualBounds.hardCeiling !== null &&
      effectiveAnnualIssued + count > annualBounds.hardCeiling
    ) {
      throw this.buildPlanLimitException(organizationId, {
        metric: "annualIssued",
        planKey: effective.planKey,
        currentUsage: effectiveAnnualIssued,
        requestedDelta: count,
        effectiveLimit: annualBounds.hardCeiling,
      });
    }

    const activeHostedBounds = computeAxisBounds(
      effective.quotas.activeHosted,
      nextExtraCredits,
      effective.overage,
      "activeHosted",
    );
    if (activeHostedBounds.hardCeiling !== null) {
      const currentActiveAndReserved = await this.loadReservedAndActiveHostedCredentials(
        organizationId,
        this.prisma,
        now,
      );
      if (currentActiveAndReserved + count > activeHostedBounds.hardCeiling) {
        throw this.buildPlanLimitException(organizationId, {
          metric: "activeHosted",
          planKey: effective.planKey,
          currentUsage: currentActiveAndReserved,
          requestedDelta: count,
          effectiveLimit: activeHostedBounds.hardCeiling,
        });
      }
    }
  }

  async reserveCredentialsQuota(
    tx: Prisma.TransactionClient,
    organizationId: string,
    count: number,
    meterIdempotencyKey = `reserve:${randomUUID()}`,
  ): Promise<CredentialsReservationOutcome> {
    if (!Number.isInteger(count) || count < 1) {
      throw new BadRequestException("Credential reservation count must be a positive integer.");
    }

    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return { meterQueued: false, graceAlert: null };
    }

    // Acquire row lock first to serialize concurrent issuance checks & period rollovers
    const org = await this.lockActiveOrganizationTx(tx, organizationId);
    const now = new Date();
    const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
    const overageEligible = this.isPaidMeteredOverageEligible(org, effective, provider);

    let nextExtraCredits = org.extraCredits;

    // Rolling 30-day monthly window settlement (Free orgs & annual-billed orgs without monthly Stripe invoices)
    const isMonthlyWindowExpired =
      org.billingPeriodEnd !== null && now.getTime() >= org.billingPeriodEnd.getTime();
    const needsMonthlyRoll =
      org.billingPeriodStart === null || org.billingPeriodEnd === null || isMonthlyWindowExpired;

    if (isMonthlyWindowExpired && effective.quotas.monthlyIssued !== null) {
      const monthlyOverage = Math.max(
        0,
        org.periodCredentialsIssued - effective.quotas.monthlyIssued,
      );
      nextExtraCredits = Math.max(0, nextExtraCredits - monthlyOverage);
    }

    const nextBillingStart = needsMonthlyRoll ? now : org.billingPeriodStart!;
    const nextBillingEnd = needsMonthlyRoll
      ? new Date(now.getTime() + MONTHLY_WINDOW_MS)
      : org.billingPeriodEnd!;
    const effectiveMonthlyIssued = needsMonthlyRoll ? 0 : org.periodCredentialsIssued;

    // Rolling 365-day annual window settlement
    const isAnnualWindowExpired =
      org.annualPeriodEnd !== null && now.getTime() >= org.annualPeriodEnd.getTime();
    const needsAnnualRoll =
      org.annualPeriodStart === null || org.annualPeriodEnd === null || isAnnualWindowExpired;

    if (
      isAnnualWindowExpired &&
      effective.quotas.monthlyIssued === null &&
      effective.quotas.annualIssued !== null
    ) {
      const annualOverage = Math.max(
        0,
        org.annualCredentialsIssued - effective.quotas.annualIssued,
      );
      nextExtraCredits = Math.max(0, nextExtraCredits - annualOverage);
    }

    const nextAnnualStart = needsAnnualRoll ? now : org.annualPeriodStart!;
    const nextAnnualEnd = needsAnnualRoll
      ? new Date(now.getTime() + ANNUAL_WINDOW_MS)
      : org.annualPeriodEnd!;
    const effectiveAnnualIssued = needsAnnualRoll ? 0 : org.annualCredentialsIssued;

    let enteredGrace: {
      metric: PlanQuotaKey;
      currentUsage: number;
      softLimit: number;
      hardCeiling: number;
    } | null = null;

    if (!overageEligible) {
      const monthlyBounds = computeAxisBounds(
        effective.quotas.monthlyIssued,
        nextExtraCredits,
        effective.overage,
        "monthlyIssued",
      );
      if (
        monthlyBounds.hardCeiling !== null &&
        effectiveMonthlyIssued + count > monthlyBounds.hardCeiling
      ) {
        throw this.buildPlanLimitException(organizationId, {
          metric: "monthlyIssued",
          planKey: effective.planKey,
          currentUsage: effectiveMonthlyIssued,
          requestedDelta: count,
          effectiveLimit: monthlyBounds.hardCeiling,
        });
      }
      if (
        effective.overage.mode === "grace_buffer" &&
        monthlyBounds.softLimit !== null &&
        monthlyBounds.hardCeiling !== null &&
        effectiveMonthlyIssued + count > monthlyBounds.softLimit
      ) {
        enteredGrace = {
          metric: "monthlyIssued",
          currentUsage: effectiveMonthlyIssued + count,
          softLimit: monthlyBounds.softLimit,
          hardCeiling: monthlyBounds.hardCeiling,
        };
      }

      const annualBounds = computeAxisBounds(
        effective.quotas.annualIssued,
        nextExtraCredits,
        effective.overage,
        "annualIssued",
      );
      if (
        annualBounds.hardCeiling !== null &&
        effectiveAnnualIssued + count > annualBounds.hardCeiling
      ) {
        throw this.buildPlanLimitException(organizationId, {
          metric: "annualIssued",
          planKey: effective.planKey,
          currentUsage: effectiveAnnualIssued,
          requestedDelta: count,
          effectiveLimit: annualBounds.hardCeiling,
        });
      }
      if (
        !enteredGrace &&
        effective.overage.mode === "grace_buffer" &&
        annualBounds.softLimit !== null &&
        annualBounds.hardCeiling !== null &&
        effectiveAnnualIssued + count > annualBounds.softLimit
      ) {
        enteredGrace = {
          metric: "annualIssued",
          currentUsage: effectiveAnnualIssued + count,
          softLimit: annualBounds.softLimit,
          hardCeiling: annualBounds.hardCeiling,
        };
      }

      const activeHostedBounds = computeAxisBounds(
        effective.quotas.activeHosted,
        nextExtraCredits,
        effective.overage,
        "activeHosted",
      );
      if (activeHostedBounds.hardCeiling !== null) {
        const currentActiveAndReserved = await this.loadReservedAndActiveHostedCredentials(
          organizationId,
          tx,
          now,
        );
        if (currentActiveAndReserved + count > activeHostedBounds.hardCeiling) {
          throw this.buildPlanLimitException(organizationId, {
            metric: "activeHosted",
            planKey: effective.planKey,
            currentUsage: currentActiveAndReserved,
            requestedDelta: count,
            effectiveLimit: activeHostedBounds.hardCeiling,
          });
        }
        if (
          !enteredGrace &&
          effective.overage.mode === "grace_buffer" &&
          activeHostedBounds.softLimit !== null &&
          currentActiveAndReserved + count > activeHostedBounds.softLimit
        ) {
          enteredGrace = {
            metric: "activeHosted",
            currentUsage: currentActiveAndReserved + count,
            softLimit: activeHostedBounds.softLimit,
            hardCeiling: activeHostedBounds.hardCeiling,
          };
        }
      }
    }

    const shouldAlertGrace =
      enteredGrace !== null &&
      (org.quotaGraceAlertedAt === null ||
        now.getTime() - org.quotaGraceAlertedAt.getTime() >= GRACE_ALERT_COOLDOWN_MS);

    await tx.organization.update({
      where: { id: organizationId },
      data: {
        extraCredits: nextExtraCredits,
        periodCredentialsIssued: effectiveMonthlyIssued + count,
        billingPeriodStart: nextBillingStart,
        billingPeriodEnd: nextBillingEnd,
        annualCredentialsIssued: effectiveAnnualIssued + count,
        annualPeriodStart: nextAnnualStart,
        annualPeriodEnd: nextAnnualEnd,
        ...(shouldAlertGrace ? { quotaGraceAlertedAt: now } : {}),
      },
      select: { id: true },
    });

    const graceAlert: GraceBufferAlertPayload | null =
      shouldAlertGrace && enteredGrace
        ? {
            organizationId,
            organizationName: org.name,
            planKey: effective.planKey,
            metric: enteredGrace.metric,
            currentUsage: enteredGrace.currentUsage,
            softLimit: enteredGrace.softLimit,
            hardCeiling: enteredGrace.hardCeiling,
          }
        : null;

    // Single deterministic BillingMeterDelivery outbox row strictly for active paid subscriptions on stripe_metered overage
    const issuedEventName = provider.getIssuedMeterEventName();
    if (overageEligible && issuedEventName && tx.billingMeterDelivery) {
      await tx.billingMeterDelivery.create({
        data: {
          id: generatePrefixedId("bmd"),
          organizationId,
          meterEventName: issuedEventName,
          idempotencyIdentifier: meterIdempotencyKey.slice(0, 100),
          value: count,
          status: "PENDING",
          eventTimestamp: now,
        },
        select: { id: true },
      });
      return { meterQueued: true, graceAlert };
    }

    return { meterQueued: false, graceAlert };
  }

  /**
   * Atomically refunds reserved live credentials quota when batch workflow dispatch fails
   * after DB commit (F040 §4.4), flooring counters at 0 and voiding unsent meter deliveries.
   */
  async refundCredentialsQuota(
    organizationId: string,
    batchId: string,
    count: number,
  ): Promise<void> {
    if (!Number.isInteger(count) || count < 1) {
      return;
    }
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      const org = await this.lockActiveOrganizationTx(tx, organizationId);
      await tx.organization.update({
        where: { id: organizationId },
        data: {
          periodCredentialsIssued: Math.max(0, org.periodCredentialsIssued - count),
          annualCredentialsIssued: Math.max(0, org.annualCredentialsIssued - count),
        },
        select: { id: true },
      });

      if (tx.billingMeterDelivery) {
        const meterKey = `batch:${batchId}`.slice(0, 100);
        await tx.billingMeterDelivery.deleteMany({
          where: {
            organizationId,
            idempotencyIdentifier: meterKey,
            status: { in: ["PENDING", "FAILED"] },
          },
        });
      }
    });
  }

  /**
   * Atomically refunds reserved test credentials quota when batch workflow dispatch fails
   * after DB commit (F040 §4.4), flooring `periodTestCredentialsIssued` at 0.
   */
  async refundTestCredentialsQuota(organizationId: string, count: number): Promise<void> {
    if (!Number.isInteger(count) || count < 1) {
      return;
    }
    const provider = this.providerManager.getActiveProvider();
    const billingEnabled = provider.isBillingEnabled();
    const safetyLimit = resolveSafetyQuotaCeiling("testCredentialsMonthly");
    if (!billingEnabled && safetyLimit === null) {
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      const org = await this.lockActiveOrganizationTx(tx, organizationId);
      await tx.organization.update({
        where: { id: organizationId },
        data: {
          periodTestCredentialsIssued: Math.max(0, (org.periodTestCredentialsIssued ?? 0) - count),
        },
        select: { id: true },
      });
    });
  }

  /**
   * Executes strictly post-commit side effects for a committed credential reservation:
   * - Triggers best-effort Stripe meter flush workflow
   * - Records `billing.quota_grace_entered` audit log and notifies active org owners by email
   *   strictly outside database row locks (F034 §4.3).
   */
  async flushPostCommitReservationEffects(outcome: CredentialsReservationOutcome): Promise<void> {
    if (outcome.meterQueued) {
      this.triggerMeterFlushBestEffort();
    }
    if (outcome.graceAlert) {
      await this.dispatchGraceBufferAlertPostCommit(outcome.graceAlert);
    }
  }

  async dispatchGraceBufferAlertPostCommit(alert: GraceBufferAlertPayload): Promise<void> {
    await this.auditLogService?.recordBestEffort({
      organizationId: alert.organizationId,
      workspaceId: null,
      actorType: "SYSTEM",
      actorId: "billing",
      actorLabel: "system:billing",
      action: AUDIT_ACTIONS.BILLING_QUOTA_GRACE_ENTERED,
      resourceType: "organization",
      resourceId: alert.organizationId,
      metadata: {
        planKey: alert.planKey,
        metric: alert.metric,
        currentUsage: alert.currentUsage,
        softLimit: alert.softLimit,
        hardCeiling: alert.hardCeiling,
      },
    });

    if (!this.emailService) {
      return;
    }

    try {
      const owners = await this.organizationRepository.findActiveOwnerEmails(alert.organizationId);
      if (owners.length === 0) {
        return;
      }
      const billingUrl = `${this.getFrontendBaseUrl()}/billing`;
      for (const owner of owners) {
        await this.emailService
          .send({
            to: owner.email,
            subject: `[${alert.organizationName}] Quota grace buffer active (${alert.metric})`,
            text:
              `Hello ${owner.name},\n\n` +
              `Your organization "${alert.organizationName}" (plan: ${alert.planKey}) has exceeded its base ${alert.metric} quota ` +
              `(${alert.currentUsage.toLocaleString()} / ${alert.softLimit.toLocaleString()}) and is now issuing inside its temporary grace buffer ` +
              `(hard ceiling: ${alert.hardCeiling.toLocaleString()}).\n\n` +
              `Upgrade your plan or add a one-time Credit Pack to avoid interruption:\n${billingUrl}\n`,
            html:
              `<p>Hello ${owner.name.replace(/[<>&"]/g, "")},</p>` +
              `<p>Your organization <strong>${alert.organizationName.replace(/[<>&"]/g, "")}</strong> (plan: <code>${alert.planKey}</code>) has exceeded its base <code>${alert.metric}</code> quota (${alert.currentUsage.toLocaleString()} / ${alert.softLimit.toLocaleString()}) and is currently inside its grace buffer (hard ceiling: ${alert.hardCeiling.toLocaleString()}).</p>` +
              `<p><a href="${billingUrl}">Manage your plan or add a Credit Pack</a> to avoid interruption.</p>`,
          })
          .catch((err) => {
            this.logger.warn(
              `Failed to send grace buffer owner alert email for org ${alert.organizationId}: ${sanitizeWebhookErrorMessage(err)}`,
            );
          });
      }
    } catch (err) {
      this.logger.warn(
        `Unable to load owners for grace buffer alert email (org ${alert.organizationId}): ${sanitizeWebhookErrorMessage(err)}`,
      );
    }
  }

  triggerMeterFlushBestEffort(): void {
    if (!this.temporalClient || !this.isBillingEnabled()) {
      return;
    }
    void this.temporalClient.startFlushBillingMetersBestEffort().catch(() => undefined);
  }

  async flushPendingBillingMeterEvents(batchSize = 100): Promise<FlushBillingMeterEventsResult> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return { billingEnabled: false, reportedCount: 0, failedCount: 0 };
    }

    const safeLimit = Math.max(1, Math.min(500, Math.floor(batchSize)));
    const rows = await this.prisma.billingMeterDelivery.findMany({
      where: {
        status: { in: ["PENDING", "FAILED"] },
        attemptCount: { lt: 10 },
      },
      orderBy: { createdAt: "asc" },
      take: safeLimit,
      select: {
        id: true,
        meterEventName: true,
        idempotencyIdentifier: true,
        value: true,
        eventTimestamp: true,
        organization: {
          select: {
            id: true,
            stripeCustomerId: true,
            deletedAt: true,
          },
        },
      },
    });

    let reportedCount = 0;
    let failedCount = 0;

    for (const row of rows) {
      if (
        !row.organization ||
        row.organization.deletedAt !== null ||
        !row.organization.stripeCustomerId
      ) {
        await this.prisma.billingMeterDelivery.update({
          where: { id: row.id },
          data: {
            status: "SKIPPED",
            errorMessage: "Organization deleted or missing Stripe customer ID.",
          },
          select: { id: true },
        });
        continue;
      }

      try {
        await provider.reportMeterEvent({
          stripeCustomerId: row.organization.stripeCustomerId,
          eventName: row.meterEventName,
          value: row.value,
          identifier: row.idempotencyIdentifier,
          timestamp: row.eventTimestamp,
        });
        await this.prisma.billingMeterDelivery.update({
          where: { id: row.id },
          data: {
            status: "REPORTED",
            attemptCount: { increment: 1 },
            reportedAt: new Date(),
            errorMessage: null,
          },
          select: { id: true },
        });
        reportedCount += 1;
        this.metricsService?.recordBillingMeterDelivery("reported");
      } catch (err) {
        const sanitized = sanitizeWebhookErrorMessage(err).slice(0, 500);
        await this.prisma.billingMeterDelivery.update({
          where: { id: row.id },
          data: {
            status: "FAILED",
            attemptCount: { increment: 1 },
            errorMessage: sanitized,
          },
          select: { id: true },
        });
        failedCount += 1;
        this.metricsService?.recordBillingMeterDelivery("failed");
      }
    }

    return {
      billingEnabled: true,
      reportedCount,
      failedCount,
    };
  }

  async snapshotActiveHostedCredentialsMeter(
    snapshotBucketKey?: string,
    now = new Date(),
  ): Promise<SnapshotActiveHostedMeterResult> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return { billingEnabled: false, snapshotsQueued: 0 };
    }

    const activeHostedEventName = provider.getActiveHostedMeterEventName();
    if (!activeHostedEventName) {
      return { billingEnabled: true, snapshotsQueued: 0 };
    }

    const bucket = snapshotBucketKey?.trim() || now.toISOString().slice(0, 13);
    const orgs = await this.prisma.organization.findMany({
      where: {
        deletedAt: null,
        stripeCustomerId: { not: null },
        stripeSubscriptionId: { not: null },
      },
      select: ORGANIZATION_BILLING_SELECT,
    });

    if (orgs.length === 0) {
      return { billingEnabled: true, snapshotsQueued: 0 };
    }

    const entries: Array<{
      id: string;
      organizationId: string;
      meterEventName: string;
      idempotencyIdentifier: string;
      value: number;
      status: "PENDING";
      eventTimestamp: Date;
    }> = [];

    for (const org of orgs) {
      const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
      if (!this.isPaidMeteredOverageEligible(org, effective, provider)) {
        continue;
      }
      const activeCount = await this.countActiveHostedCredentials(org.id, this.prisma, now);
      entries.push({
        id: generatePrefixedId("bmd"),
        organizationId: org.id,
        meterEventName: activeHostedEventName,
        idempotencyIdentifier: `active:${org.id}:${bucket}`.slice(0, 100),
        value: activeCount,
        status: "PENDING",
        eventTimestamp: now,
      });
    }

    if (entries.length === 0) {
      return { billingEnabled: true, snapshotsQueued: 0 };
    }

    const created = await this.prisma.billingMeterDelivery.createMany({
      data: entries,
      skipDuplicates: true,
    });

    return {
      billingEnabled: true,
      snapshotsQueued: created.count,
    };
  }

  async reserveDesignsQuota(
    tx: Prisma.TransactionClient,
    organizationId: string,
    count = 1,
  ): Promise<void> {
    if (!Number.isInteger(count) || count < 1) {
      throw new BadRequestException("Design reservation count must be a positive integer.");
    }

    const provider = this.providerManager.getActiveProvider();
    const org = await tx.organization.findFirst({
      where: { id: organizationId, deletedAt: null },
      select: ORGANIZATION_BILLING_SELECT,
    });
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    if (!provider.isBillingEnabled()) {
      await tx.organization.update({
        where: { id: organizationId },
        data: { activeDesignsCount: { increment: count } },
        select: { id: true },
      });
      return;
    }

    const effective = this.resolveEffectivePlanFromOrg(org, provider);
    const effectiveLimit = effective.quotas.designs;
    if (effectiveLimit === null) {
      await tx.organization.update({
        where: { id: organizationId },
        data: { activeDesignsCount: { increment: count } },
        select: { id: true },
      });
      return;
    }

    if (count > effectiveLimit) {
      throw this.buildPlanLimitException(organizationId, {
        metric: "designs",
        planKey: effective.planKey,
        currentUsage: org.activeDesignsCount,
        requestedDelta: count,
        effectiveLimit,
      });
    }

    const updated = await tx.organization.updateMany({
      where: {
        id: organizationId,
        deletedAt: null,
        activeDesignsCount: { lte: effectiveLimit - count },
      },
      data: {
        activeDesignsCount: { increment: count },
      },
    });

    if (updated.count === 0) {
      const latest = await tx.organization.findFirst({
        where: { id: organizationId, deletedAt: null },
        select: ORGANIZATION_BILLING_SELECT,
      });
      throw this.buildPlanLimitException(organizationId, {
        metric: "designs",
        planKey: effective.planKey,
        currentUsage: latest?.activeDesignsCount ?? org.activeDesignsCount,
        requestedDelta: count,
        effectiveLimit,
      });
    }
  }

  async releaseDesignsQuota(
    tx: Prisma.TransactionClient,
    organizationId: string,
    count = 1,
  ): Promise<void> {
    if (!Number.isInteger(count) || count < 1) {
      throw new BadRequestException("Design release count must be a positive integer.");
    }

    const org = await this.lockActiveOrganizationTx(tx, organizationId);
    const nextCount = Math.max(0, org.activeDesignsCount - count);
    await tx.organization.update({
      where: { id: organizationId },
      data: { activeDesignsCount: nextCount },
      select: { id: true },
    });
  }

  async assertWorkspaceCreationQuotaTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<void> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return;
    }

    const org = await this.lockActiveOrganizationTx(tx, organizationId);
    const effective = this.resolveEffectivePlanFromOrg(org, provider);
    const effectiveLimit = effective.quotas.workspaces;
    if (effectiveLimit === null) {
      return;
    }

    const currentUsage = await tx.workspace.count({
      where: { organizationId, deletedAt: null },
    });

    if (currentUsage + 1 > effectiveLimit) {
      throw this.buildPlanLimitException(organizationId, {
        metric: "workspaces",
        planKey: effective.planKey,
        currentUsage,
        requestedDelta: 1,
        effectiveLimit,
      });
    }
  }

  async assertMemberQuotaTx(tx: Prisma.TransactionClient, organizationId: string): Promise<void> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return;
    }

    const org = await this.lockActiveOrganizationTx(tx, organizationId);
    const effective = this.resolveEffectivePlanFromOrg(org, provider);
    const effectiveLimit = effective.quotas.members;
    if (effectiveLimit === null) {
      return;
    }

    const now = new Date();
    const [activeMembers, pendingInvites] = await Promise.all([
      tx.orgMember.count({
        where: {
          organizationId,
          user: { deletedAt: null },
        },
      }),
      tx.orgInvite.count({
        where: {
          organizationId,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: now },
        },
      }),
    ]);

    const currentUsage = activeMembers + pendingInvites;
    if (currentUsage + 1 > effectiveLimit) {
      throw this.buildPlanLimitException(organizationId, {
        metric: "members",
        planKey: effective.planKey,
        currentUsage,
        requestedDelta: 1,
        effectiveLimit,
      });
    }
  }

  async assertCustomDomainQuotaTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<void> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return;
    }

    const org = await this.lockActiveOrganizationTx(tx, organizationId);
    const effective = this.resolveEffectivePlanFromOrg(org, provider);
    const effectiveLimit = effective.quotas.customDomains;
    if (effectiveLimit === null) {
      return;
    }

    const currentUsage = await tx.customDomain.count({
      where: { organizationId, deletedAt: null },
    });

    if (currentUsage + 1 > effectiveLimit) {
      throw this.buildPlanLimitException(organizationId, {
        metric: "customDomains",
        planKey: effective.planKey,
        currentUsage,
        requestedDelta: 1,
        effectiveLimit,
      });
    }
  }

  private resolveSelfServePlanPrice(
    provider: ReturnType<BillingProviderManager["getActiveProvider"]>,
    planKey: string,
    priceKey?: string,
  ): { plan: NonNullable<ReturnType<typeof provider.getPlan>>; resolvedPriceKey: string } {
    const plan = provider.getPlan(planKey);
    if (
      !plan ||
      plan.visibility === "hidden" ||
      plan.visibility === "contact_sales" ||
      plan.key === provider.getDefaultPlanKey() ||
      !plan.prices ||
      Object.keys(plan.prices).length === 0
    ) {
      throw new BadRequestException({
        code: "PLAN_NOT_SELF_SERVE",
        message: `Plan "${planKey}" is not available for self-serve checkout.`,
      });
    }

    let resolvedPriceKey: string;
    if (priceKey) {
      if (!Object.prototype.hasOwnProperty.call(plan.prices, priceKey)) {
        throw new BadRequestException({
          code: "PLAN_NOT_SELF_SERVE",
          message: `Price "${priceKey}" is not configured for plan "${plan.key}".`,
        });
      }
      resolvedPriceKey = priceKey;
    } else if (Object.prototype.hasOwnProperty.call(plan.prices, "monthly")) {
      resolvedPriceKey = "monthly";
    } else {
      resolvedPriceKey = Object.keys(plan.prices)[0]!;
    }

    return { plan, resolvedPriceKey };
  }

  async createCheckoutSession(
    organizationId: string,
    dto: CreateBillingCheckoutDto,
  ): Promise<{ sessionId: string; checkoutUrl: string }> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      throw new BadRequestException("Billing checkout is disabled in self-hosted mode.");
    }

    const { plan, resolvedPriceKey } = this.resolveSelfServePlanPrice(
      provider,
      dto.planKey,
      dto.priceKey,
    );

    const successPath = validateRelativeRedirectPath(
      dto.successPath,
      "/billing?checkout=success",
      "successPath",
    );
    const cancelPath = validateRelativeRedirectPath(
      dto.cancelPath,
      "/billing?checkout=cancel",
      "cancelPath",
    );

    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    if (org.stripeSubscriptionId) {
      throw new ConflictException({
        code: "ACTIVE_SUBSCRIPTION_EXISTS",
        message:
          "This organization already has an active subscription. Switch plans via the billing portal to apply automatic proration.",
      });
    }

    const frontendBase = this.getFrontendBaseUrl();
    return provider.createSubscriptionCheckoutSession({
      organizationId: org.id,
      organizationName: org.name,
      stripeCustomerId: org.stripeCustomerId,
      planKey: plan.key,
      priceKey: resolvedPriceKey,
      trialDays: plan.trialDays && !org.hasHadSubscription ? plan.trialDays : undefined,
      allowPromoCodes: plan.allowPromoCodes ?? false,
      successUrl: `${frontendBase}${successPath}`,
      cancelUrl: `${frontendBase}${cancelPath}`,
    });
  }

  async createCreditPackCheckoutSession(
    organizationId: string,
    dto: CreateCreditPackCheckoutDto,
  ): Promise<{ sessionId: string; checkoutUrl: string }> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      throw new BadRequestException("Credit pack checkout is disabled in self-hosted mode.");
    }

    const catalog = provider.getCatalog();
    const pack =
      catalog?.creditPacks &&
      Object.prototype.hasOwnProperty.call(catalog.creditPacks, dto.creditPackKey)
        ? catalog.creditPacks[dto.creditPackKey]
        : undefined;

    if (!pack || pack.visibility !== "public") {
      throw new BadRequestException({
        code: "CREDIT_PACK_NOT_SELF_SERVE",
        message: `Credit pack "${dto.creditPackKey}" is not available for self-serve checkout.`,
      });
    }

    const successPath = validateRelativeRedirectPath(
      dto.successPath,
      "/billing?checkout=success",
      "successPath",
    );
    const cancelPath = validateRelativeRedirectPath(
      dto.cancelPath,
      "/billing?checkout=cancel",
      "cancelPath",
    );

    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const frontendBase = this.getFrontendBaseUrl();
    return provider.createCreditPackCheckoutSession({
      organizationId: org.id,
      organizationName: org.name,
      stripeCustomerId: org.stripeCustomerId,
      creditPackKey: pack.key,
      successUrl: `${frontendBase}${successPath}`,
      cancelUrl: `${frontendBase}${cancelPath}`,
    });
  }

  async createPortalSession(
    organizationId: string,
    dto: CreateBillingPortalDto,
  ): Promise<{ portalUrl: string }> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      throw new BadRequestException("Billing portal is disabled in self-hosted mode.");
    }

    const returnPath = validateRelativeRedirectPath(dto.returnPath, "/billing", "returnPath");
    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    if (!org.stripeCustomerId) {
      throw new BadRequestException(
        "Organization does not have an active Stripe billing customer yet.",
      );
    }

    const frontendBase = this.getFrontendBaseUrl();
    if (dto.planKey) {
      if (!org.stripeSubscriptionId) {
        throw new BadRequestException({
          code: "NO_ACTIVE_SUBSCRIPTION",
          message:
            "Organization does not have an active subscription to update. Start checkout instead.",
        });
      }
      const { plan, resolvedPriceKey } = this.resolveSelfServePlanPrice(
        provider,
        dto.planKey,
        dto.priceKey,
      );
      const afterCompletionPath = validateRelativeRedirectPath(
        dto.afterCompletionPath,
        "/billing?portal=updated",
        "afterCompletionPath",
      );
      return provider.createPortalSession({
        stripeCustomerId: org.stripeCustomerId,
        returnUrl: `${frontendBase}${returnPath}`,
        flow: {
          type: "subscription_update_confirm",
          stripeSubscriptionId: org.stripeSubscriptionId,
          planKey: plan.key,
          priceKey: resolvedPriceKey,
          afterCompletionReturnUrl: `${frontendBase}${afterCompletionPath}`,
        },
      });
    }

    return provider.createPortalSession({
      stripeCustomerId: org.stripeCustomerId,
      returnUrl: `${frontendBase}${returnPath}`,
    });
  }

  async handleStripeWebhook(
    rawBody: Buffer | undefined,
    signature: string | undefined,
  ): Promise<StripeWebhookResult> {
    try {
      const provider = this.providerManager.getActiveProvider();
      if (!provider.isBillingEnabled()) {
        return {
          httpStatus: 200,
          body: { received: false, ignored: "billing_disabled" },
        };
      }

      if (!rawBody || rawBody.length === 0 || !signature || signature.trim().length === 0) {
        return {
          httpStatus: 400,
          body: { received: false, error: "Invalid Stripe webhook signature." },
        };
      }

      let event: ReturnType<typeof provider.constructWebhookEvent>;
      try {
        event = provider.constructWebhookEvent(rawBody, signature);
      } catch {
        return {
          httpStatus: 400,
          body: { received: false, error: "Invalid Stripe webhook signature." },
        };
      }

      const existing = await this.webhookEventRepository.findByStripeEventId(event.id);
      if (existing && (existing.status === "PROCESSED" || existing.status === "IGNORED")) {
        return {
          httpStatus: 200,
          body: { received: true, duplicate: true },
        };
      }

      await this.webhookEventRepository.ensureEventExists(event.id, event.type);

      try {
        const outcome = await this.prisma.$transaction(async (tx) => {
          return this.applyStripeWebhookTx(tx, event.id, event.type, event.dataObject);
        });

        if (outcome.status === "DUPLICATE") {
          return {
            httpStatus: 200,
            body: { received: true, duplicate: true },
          };
        }

        if (outcome.downgradeNotice) {
          await this.dispatchDowngradeOverQuotaEmailPostCommit(outcome.downgradeNotice);
        }

        return {
          httpStatus: 200,
          body:
            outcome.status === "IGNORED"
              ? { received: true, status: "ignored" }
              : { received: true },
        };
      } catch (err) {
        if (err instanceof UnresolvableOrganizationError) {
          const sanitized = sanitizeWebhookErrorMessage(err);
          await this.bestEffortMarkFailed(event.id, event.type, sanitized);
          return {
            httpStatus: 200,
            body: { received: true, status: "failed" },
          };
        }

        const sanitized = sanitizeWebhookErrorMessage(err);
        this.logger.error(
          `Stripe webhook processing failed for ${event.id} (${event.type}): ${sanitized}`,
        );
        await this.bestEffortMarkFailed(event.id, event.type, sanitized);
        return {
          httpStatus: 500,
          body: { received: true, status: "failed", retryable: true },
        };
      }
    } catch (outerErr) {
      const sanitized = sanitizeWebhookErrorMessage(outerErr);
      this.logger.error(`Unexpected top-level Stripe webhook failure: ${sanitized}`);
      return {
        httpStatus: 500,
        body: { received: true, status: "failed", retryable: true },
      };
    }
  }

  // --- Operator Admin CLI Commands (F034 §4.5, audit-logged actorType: SYSTEM) ---

  async adminShowOrganizationBilling(organizationId: string): Promise<AdminOrgBillingSnapshot> {
    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException(`Organization "${organizationId}" not found.`);
    }
    const provider = this.providerManager.getActiveProvider();
    const effective = this.resolveEffectivePlanFromOrg(org, provider);
    const storageUsedBytes = Number(org.storageUsedBytes ?? 0n);

    return {
      organizationId: org.id,
      name: org.name,
      billingEnabled: provider.isBillingEnabled(),
      planKey: org.planKey,
      planLabel: effective.planLabel,
      isHiddenPlan: effective.isHiddenPlan,
      billingInterval: org.billingInterval,
      hasHadSubscription: org.hasHadSubscription,
      hasActiveSubscription: Boolean(org.stripeSubscriptionId),
      stripeCustomerId: org.stripeCustomerId,
      stripeSubscriptionId: org.stripeSubscriptionId,
      trialEndsAt: org.trialEndsAt?.toISOString() ?? null,
      extraCredits: org.extraCredits,
      periodCredentialsIssued: org.periodCredentialsIssued,
      periodTestCredentialsIssued: org.periodTestCredentialsIssued ?? 0,
      annualCredentialsIssued: org.annualCredentialsIssued,
      activeDesignsCount: org.activeDesignsCount,
      storageUsedBytes,
      storageUsedMb: bytesToRoundedMb(storageUsedBytes),
      suspendedAt: org.suspendedAt?.toISOString() ?? null,
      quarantinePublicPortal: org.quarantinePublicPortal ?? false,
      billingPeriodStart: org.billingPeriodStart?.toISOString() ?? null,
      billingPeriodEnd: org.billingPeriodEnd?.toISOString() ?? null,
      annualPeriodStart: org.annualPeriodStart?.toISOString() ?? null,
      annualPeriodEnd: org.annualPeriodEnd?.toISOString() ?? null,
      planOverridesJson: effective.overrides,
      effectiveQuotas: effective.quotas,
      effectiveEntitlements: effective.entitlements,
      effectiveOverage: effective.overage,
    };
  }

  async adminSetOrganizationPlan(
    organizationId: string,
    planKey: string,
    force = false,
  ): Promise<AdminOrgBillingSnapshot> {
    const trimmed = planKey.trim();
    if (!isValidPlanKey(trimmed)) {
      throw new BadRequestException(`Invalid planKey "${planKey}".`);
    }

    const provider = this.providerManager.getActiveProvider();
    if (provider.isBillingEnabled() && !provider.getPlan(trimmed)) {
      throw new BadRequestException(
        `Plan "${trimmed}" does not exist in the active billing catalog.`,
      );
    }

    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException(`Organization "${organizationId}" not found.`);
    }

    if (org.stripeSubscriptionId !== null && !force) {
      throw new BadRequestException(
        `Organization "${organizationId}" has an active Stripe subscription (${org.stripeSubscriptionId}). Pass --force to override planKey manually (note: subsequent Stripe webhooks will reconcile planKey).`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: org.id },
        data: { planKey: trimmed },
        select: { id: true },
      });

      await this.auditLogService?.record(
        {
          organizationId: org.id,
          workspaceId: null,
          actorType: "SYSTEM",
          actorId: "cli:billing",
          actorLabel: "cli:billing:org:set-plan",
          action: AUDIT_ACTIONS.BILLING_PLAN_UPDATED,
          resourceType: "organization",
          resourceId: org.id,
          metadata: {
            previousPlanKey: org.planKey,
            newPlanKey: trimmed,
            forced: force,
            hadActiveStripeSubscription: Boolean(org.stripeSubscriptionId),
          },
        },
        tx,
      );
    });

    return this.adminShowOrganizationBilling(org.id);
  }

  async adminSetOrganizationOverrides(
    organizationId: string,
    overridesOrNull: unknown | null,
  ): Promise<AdminOrgBillingSnapshot> {
    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException(`Organization "${organizationId}" not found.`);
    }

    let nextOverrides: OrganizationPlanOverrides | null = null;
    if (overridesOrNull !== null) {
      const catalog = this.providerManager.getActiveProvider().getCatalog();
      const validPlanKeys = catalog ? new Set(Object.keys(catalog.plans)) : undefined;
      const validated = validateOrganizationPlanOverrides(overridesOrNull, validPlanKeys);
      if (!validated.ok) {
        throw new BadRequestException(validated.errors.join("; "));
      }
      nextOverrides = validated.overrides;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: org.id },
        data: {
          planOverridesJson:
            nextOverrides === null
              ? Prisma.DbNull
              : (nextOverrides as unknown as Prisma.InputJsonValue),
          ...(nextOverrides === null || !nextOverrides.trialPlanKey ? { trialEndsAt: null } : {}),
        },
        select: { id: true },
      });

      await this.auditLogService?.record(
        {
          organizationId: org.id,
          workspaceId: null,
          actorType: "SYSTEM",
          actorId: "cli:billing",
          actorLabel: "cli:billing:org:set-overrides",
          action: AUDIT_ACTIONS.BILLING_OVERRIDES_UPDATED,
          resourceType: "organization",
          resourceId: org.id,
          metadata: {
            cleared: nextOverrides === null,
            overrideKeys: nextOverrides ? Object.keys(nextOverrides) : [],
          },
        },
        tx,
      );
    });

    return this.adminShowOrganizationBilling(org.id);
  }

  async adminGrantOrganizationCredits(
    organizationId: string,
    delta: number,
    reason: string,
  ): Promise<AdminOrgBillingSnapshot> {
    if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > MAX_CREDIT_PACK_CREDITS) {
      throw new BadRequestException(
        `Credit delta must be a non-zero integer within [-${MAX_CREDIT_PACK_CREDITS}, ${MAX_CREDIT_PACK_CREDITS}].`,
      );
    }
    const cleanReason = reason.trim();
    if (!cleanReason || cleanReason.length > 500) {
      throw new BadRequestException("A non-empty --reason (<= 500 chars) is required.");
    }

    await this.prisma.$transaction(async (tx) => {
      const org = await this.lockActiveOrganizationTx(tx, organizationId);
      const nextExtraCredits = Math.max(0, org.extraCredits + delta);

      await tx.organization.update({
        where: { id: org.id },
        data: { extraCredits: nextExtraCredits },
        select: { id: true },
      });

      await this.auditLogService?.record(
        {
          organizationId: org.id,
          workspaceId: null,
          actorType: "SYSTEM",
          actorId: "cli:billing",
          actorLabel: "cli:billing:org:grant-credits",
          action: AUDIT_ACTIONS.BILLING_CREDITS_GRANTED,
          resourceType: "organization",
          resourceId: org.id,
          metadata: {
            previousExtraCredits: org.extraCredits,
            requestedDelta: delta,
            newExtraCredits: nextExtraCredits,
            reason: cleanReason,
          },
        },
        tx,
      );
    });

    return this.adminShowOrganizationBilling(organizationId);
  }

  async adminSetOrganizationTrial(
    organizationId: string,
    planKey: string,
    days: number,
  ): Promise<AdminOrgBillingSnapshot> {
    const trimmed = planKey.trim();
    if (!isValidPlanKey(trimmed)) {
      throw new BadRequestException(`Invalid trial planKey "${planKey}".`);
    }
    if (!Number.isSafeInteger(days) || days < 1 || days > 365) {
      throw new BadRequestException("--days must be an integer between 1 and 365.");
    }

    const provider = this.providerManager.getActiveProvider();
    if (provider.isBillingEnabled() && !provider.getPlan(trimmed)) {
      throw new BadRequestException(
        `Trial plan "${trimmed}" does not exist in the active billing catalog.`,
      );
    }

    const trialEndsAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    await this.prisma.$transaction(async (tx) => {
      const org = await this.lockActiveOrganizationTx(tx, organizationId);
      const existingOverrides = parseStoredOverrides(org.planOverridesJson) ?? {};
      const nextOverrides: OrganizationPlanOverrides = {
        ...existingOverrides,
        trialPlanKey: trimmed,
      };

      await tx.organization.update({
        where: { id: org.id },
        data: {
          trialEndsAt,
          planOverridesJson: nextOverrides as unknown as Prisma.InputJsonValue,
        },
        select: { id: true },
      });

      await this.auditLogService?.record(
        {
          organizationId: org.id,
          workspaceId: null,
          actorType: "SYSTEM",
          actorId: "cli:billing",
          actorLabel: "cli:billing:org:set-trial",
          action: AUDIT_ACTIONS.BILLING_TRIAL_UPDATED,
          resourceType: "organization",
          resourceId: org.id,
          metadata: {
            trialPlanKey: trimmed,
            days,
            trialEndsAt: trialEndsAt.toISOString(),
          },
        },
        tx,
      );
    });

    return this.adminShowOrganizationBilling(organizationId);
  }

  // --- Stripe Webhook Transaction Handlers ---

  private async applyStripeWebhookTx(
    tx: Prisma.TransactionClient,
    stripeEventId: string,
    eventType: string,
    dataObject: Record<string, unknown>,
  ): Promise<{
    status: "PROCESSED" | "IGNORED" | "DUPLICATE";
    downgradeNotice: DowngradeOverQuotaNotice | null;
  }> {
    const claimed = await tx.billingWebhookEvent.updateMany({
      where: {
        stripeEventId,
        status: { notIn: ["PROCESSED", "IGNORED"] },
      },
      data: {
        type: eventType,
        status: "PROCESSING",
        errorMessage: null,
      },
    });
    if (claimed.count === 0) {
      return { status: "DUPLICATE", downgradeNotice: null };
    }

    let resolvedOrgId: string | null = null;
    let status: "PROCESSED" | "IGNORED" = "PROCESSED";
    let downgradeNotice: DowngradeOverQuotaNotice | null = null;

    switch (eventType) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        resolvedOrgId = await this.handleCheckoutCompletedTx(tx, dataObject, eventType);
        break;
      }
      case "checkout.session.async_payment_failed": {
        const metadata = asRecord(dataObject.metadata);
        const orgIdFromPayload =
          asString(dataObject.client_reference_id) ?? asString(metadata?.organizationId);
        const customerId = asString(dataObject.customer);
        const org = orgIdFromPayload
          ? await tx.organization.findFirst({
              where: { id: orgIdFromPayload, deletedAt: null },
              select: { id: true },
            })
          : customerId
            ? await tx.organization.findFirst({
                where: { stripeCustomerId: customerId, deletedAt: null },
                select: { id: true },
              })
            : null;
        resolvedOrgId = org?.id ?? null;
        this.logger.warn(
          JSON.stringify({
            event: "billing.checkout_async_payment_failed",
            stripeEventId,
            organizationId: resolvedOrgId,
            customerId,
          }),
        );
        break;
      }
      case "customer.subscription.created":
      case "customer.subscription.updated": {
        const res = await this.handleSubscriptionUpsertTx(tx, dataObject);
        resolvedOrgId = res.organizationId;
        downgradeNotice = res.downgradeNotice;
        break;
      }
      case "customer.subscription.deleted": {
        const res = await this.handleSubscriptionDeletedTx(tx, dataObject);
        resolvedOrgId = res.organizationId;
        downgradeNotice = res.downgradeNotice;
        break;
      }
      case "invoice.paid": {
        resolvedOrgId = await this.handleInvoicePaidTx(tx, dataObject);
        break;
      }
      case "invoice.payment_failed": {
        const customerId = asString(dataObject.customer);
        const org = customerId
          ? await tx.organization.findFirst({
              where: { stripeCustomerId: customerId, deletedAt: null },
              select: { id: true },
            })
          : null;
        resolvedOrgId = org?.id ?? null;
        this.logger.warn(
          JSON.stringify({
            event: "billing.invoice_payment_failed",
            stripeEventId,
            organizationId: resolvedOrgId,
            customerId,
          }),
        );
        break;
      }
      default: {
        status = "IGNORED";
      }
    }

    await tx.billingWebhookEvent.update({
      where: { stripeEventId },
      data: {
        status,
        organizationId: resolvedOrgId,
        errorMessage: null,
        processedAt: new Date(),
      },
      select: { id: true },
    });

    return { status, downgradeNotice };
  }

  private async handleCheckoutCompletedTx(
    tx: Prisma.TransactionClient,
    dataObject: Record<string, unknown>,
    sourceEvent:
      | "checkout.session.completed"
      | "checkout.session.async_payment_succeeded" = "checkout.session.completed",
  ): Promise<string> {
    const metadata = asRecord(dataObject.metadata);
    const orgIdFromPayload =
      asString(dataObject.client_reference_id) ?? asString(metadata?.organizationId);
    const customerId = asString(dataObject.customer);
    const subscriptionId = asString(dataObject.subscription);
    const sessionId = asString(dataObject.id);
    const mode = asString(dataObject.mode);
    const paymentStatus = asString(dataObject.payment_status);

    const org = await this.resolveActiveOrganizationTx(
      tx,
      orgIdFromPayload,
      customerId,
      subscriptionId,
    );

    const isPaymentSettled = paymentStatus === "paid" || paymentStatus === "no_payment_required";
    if (!isPaymentSettled) {
      if (paymentStatus === "unpaid" && customerId) {
        await tx.organization.update({
          where: { id: org.id },
          data: { stripeCustomerId: customerId },
          select: { id: true },
        });
      }
      this.logger.warn(
        JSON.stringify({
          event: "billing.checkout_payment_deferred",
          sourceEvent,
          organizationId: org.id,
          paymentStatus: paymentStatus ?? "missing",
        }),
      );
      return org.id;
    }

    const checkoutKind = asString(metadata?.checkoutKind);
    const isCreditPack = checkoutKind === "credit_pack" || mode === "payment";

    if (isCreditPack) {
      const provider = this.providerManager.getActiveProvider();
      const catalog = provider.getCatalog();
      const creditPackKey = asString(metadata?.creditPackKey);
      if (creditPackKey) {
        const pack =
          catalog?.creditPacks &&
          Object.prototype.hasOwnProperty.call(catalog.creditPacks, creditPackKey)
            ? catalog.creditPacks[creditPackKey]
            : undefined;
        if (!pack) {
          this.logger.warn(
            JSON.stringify({
              event: "billing.credit_pack_unknown_key",
              sourceEvent,
              organizationId: org.id,
              creditPackKey,
              sessionId,
            }),
          );
          return org.id;
        }
      } else if (checkoutKind === "credit_pack") {
        this.logger.warn(
          JSON.stringify({
            event: "billing.credit_pack_missing_key",
            sourceEvent,
            organizationId: org.id,
            sessionId,
          }),
        );
        return org.id;
      }

      const creditsRaw = metadata?.credits ?? metadata?.extraCredits;
      const parsedCredits =
        typeof creditsRaw === "string" && /^\d+$/.test(creditsRaw.trim())
          ? Number(creditsRaw.trim())
          : typeof creditsRaw === "number"
            ? creditsRaw
            : Number.NaN;
      const isValidCredits =
        Number.isSafeInteger(parsedCredits) &&
        parsedCredits >= 1 &&
        parsedCredits <= MAX_CREDIT_PACK_CREDITS;

      if (!isValidCredits) {
        this.logger.warn(
          JSON.stringify({
            event: "billing.credit_pack_invalid_metadata",
            sourceEvent,
            organizationId: org.id,
            sessionId,
          }),
        );
        return org.id;
      }

      if (!sessionId) {
        this.logger.warn(
          JSON.stringify({
            event: "billing.credit_pack_missing_session_id",
            sourceEvent,
            organizationId: org.id,
          }),
        );
        return org.id;
      }

      // Deduplicate credit grants strictly by Checkout Session ID so receiving BOTH
      // checkout.session.completed and checkout.session.async_payment_succeeded never double-credits!
      if (tx.billingWebhookEvent && typeof tx.billingWebhookEvent.createMany === "function") {
        const dedupKey = `credit_pack_session:${sessionId}`;
        const claimedGrant = await tx.billingWebhookEvent.createMany({
          data: [
            {
              id: generatePrefixedId("bwe"),
              stripeEventId: dedupKey,
              type: "credit_pack.session_grant",
              organizationId: org.id,
              status: "PROCESSED",
              processedAt: new Date(),
            },
          ],
          skipDuplicates: true,
        });
        if (claimedGrant.count === 0) {
          this.logger.log(
            JSON.stringify({
              event: "billing.credit_pack_session_already_credited",
              sourceEvent,
              organizationId: org.id,
              sessionId,
            }),
          );
          return org.id;
        }
      }

      await tx.organization.update({
        where: { id: org.id },
        data: {
          ...(customerId ? { stripeCustomerId: customerId } : {}),
          extraCredits: { increment: parsedCredits },
        },
        select: { id: true },
      });

      await this.auditLogService?.record(
        {
          organizationId: org.id,
          workspaceId: null,
          actorType: "WEBHOOK",
          actorId: "stripe",
          actorLabel: "webhook:stripe",
          action: AUDIT_ACTIONS.BILLING_CREDIT_PACK_PURCHASED,
          resourceType: "organization",
          resourceId: org.id,
          metadata: {
            creditPackKey: asString(metadata?.creditPackKey),
            credits: parsedCredits,
            sessionId,
            source: sourceEvent,
          },
        },
        tx,
      );

      return org.id;
    }

    // Recurring subscription checkout completion
    if (org.stripeSubscriptionId && subscriptionId && org.stripeSubscriptionId !== subscriptionId) {
      this.logger.warn(
        JSON.stringify({
          event: "billing.ignored_foreign_checkout_subscription",
          organizationId: org.id,
          activeSubscriptionId: org.stripeSubscriptionId,
          incomingSubscriptionId: subscriptionId,
          sourceEvent,
        }),
      );
      return org.id;
    }

    const provider = this.providerManager.getActiveProvider();
    const rawPlanKey = asString(metadata?.planKey);
    const validatedPlanKey = rawPlanKey && provider.getPlan(rawPlanKey) ? rawPlanKey : null;
    const resolvedInterval = asBillingInterval(asString(metadata?.billingInterval));

    await tx.organization.update({
      where: { id: org.id },
      data: {
        ...(customerId ? { stripeCustomerId: customerId } : {}),
        ...(subscriptionId ? { stripeSubscriptionId: subscriptionId } : {}),
        ...(validatedPlanKey ? { planKey: validatedPlanKey } : {}),
        ...(resolvedInterval ? { billingInterval: resolvedInterval } : {}),
        ...(subscriptionId || validatedPlanKey ? { hasHadSubscription: true } : {}),
      },
      select: { id: true },
    });

    if (validatedPlanKey && validatedPlanKey !== org.planKey) {
      await this.auditLogService?.record(
        {
          organizationId: org.id,
          workspaceId: null,
          actorType: "WEBHOOK",
          actorId: "stripe",
          actorLabel: "webhook:stripe",
          action: AUDIT_ACTIONS.BILLING_PLAN_CHANGED,
          resourceType: "organization",
          resourceId: org.id,
          metadata: {
            previousPlanKey: org.planKey,
            newPlanKey: validatedPlanKey,
            billingInterval: resolvedInterval,
            source: sourceEvent,
          },
        },
        tx,
      );
    }

    return org.id;
  }

  private async handleSubscriptionUpsertTx(
    tx: Prisma.TransactionClient,
    dataObject: Record<string, unknown>,
  ): Promise<{ organizationId: string; downgradeNotice: DowngradeOverQuotaNotice | null }> {
    const metadata = asRecord(dataObject.metadata);
    const orgIdFromMeta = asString(metadata?.organizationId);
    const customerId = asString(dataObject.customer);
    const subscriptionId = asString(dataObject.id);

    const org = await this.resolveActiveOrganizationTx(
      tx,
      orgIdFromMeta,
      customerId,
      subscriptionId,
    );
    const subStatus = asString(dataObject.status);

    if (org.stripeSubscriptionId && subscriptionId && org.stripeSubscriptionId !== subscriptionId) {
      this.logger.warn(
        JSON.stringify({
          event: "billing.ignored_foreign_subscription",
          organizationId: org.id,
          activeSubscriptionId: org.stripeSubscriptionId,
          incomingSubscriptionId: subscriptionId,
          subStatus: subStatus ?? "unknown",
          source: "subscription.upsert",
        }),
      );
      return { organizationId: org.id, downgradeNotice: null };
    }

    const provider = this.providerManager.getActiveProvider();
    const defaultPlanKey = provider.getDefaultPlanKey();
    const now = new Date();

    if (subStatus === "canceled" || subStatus === "unpaid") {
      // Preserve existing monthly period bounds (initializing to [now, now+30d] only if null)
      // so canceled orgs roll cleanly on day 31+ (F034 §4.3).
      const preservedPeriodStart = org.billingPeriodStart ?? now;
      const preservedPeriodEnd =
        org.billingPeriodEnd ?? new Date(now.getTime() + MONTHLY_WINDOW_MS);

      await tx.organization.update({
        where: { id: org.id },
        data: {
          planKey: defaultPlanKey,
          ...(customerId ? { stripeCustomerId: customerId } : {}),
          stripeSubscriptionId: null,
          billingInterval: null,
          billingPeriodStart: preservedPeriodStart,
          billingPeriodEnd: preservedPeriodEnd,
        },
        select: { id: true },
      });

      if (org.planKey !== defaultPlanKey) {
        await this.auditLogService?.record(
          {
            organizationId: org.id,
            workspaceId: null,
            actorType: "WEBHOOK",
            actorId: "stripe",
            actorLabel: "webhook:stripe",
            action: AUDIT_ACTIONS.BILLING_PLAN_CHANGED,
            resourceType: "organization",
            resourceId: org.id,
            metadata: {
              previousPlanKey: org.planKey,
              newPlanKey: defaultPlanKey,
              source: `subscription.${subStatus}`,
            },
          },
          tx,
        );
      }

      const downgradeNotice = await this.evaluateAndAuditOverQuotaDowngradeTx(
        tx,
        org,
        org.planKey,
        defaultPlanKey,
        provider,
        `subscription.${subStatus}`,
        now,
      );
      return { organizationId: org.id, downgradeNotice };
    }

    const priceId = this.extractSubscriptionPriceId(dataObject);
    const resolvedFromPrice = priceId ? provider.resolvePlanFromPriceId(priceId) : null;
    const rawMetaPlanKey = asString(metadata?.planKey);
    const validatedMetaPlanKey =
      rawMetaPlanKey && provider.getPlan(rawMetaPlanKey) ? rawMetaPlanKey : null;
    const resolvedPlanKey = resolvedFromPrice?.planKey ?? validatedMetaPlanKey ?? org.planKey;

    const resolvedInterval: BillingInterval | null =
      resolvedFromPrice?.interval ??
      asBillingInterval(asString(metadata?.billingInterval)) ??
      this.extractSubscriptionPriceInterval(dataObject) ??
      asBillingInterval(org.billingInterval);

    const { periodStart, periodEnd } = this.extractSubscriptionPeriod(dataObject);
    const marksSubscriptionHistory =
      org.hasHadSubscription || subStatus === "active" || subStatus === "trialing";

    const periodPatch: Partial<Prisma.OrganizationUpdateInput> = {};
    if (resolvedInterval === "year") {
      if (periodStart) periodPatch.annualPeriodStart = periodStart;
      if (periodEnd) periodPatch.annualPeriodEnd = periodEnd;
      if (!org.billingPeriodStart || !org.billingPeriodEnd) {
        periodPatch.billingPeriodStart = org.billingPeriodStart ?? now;
        periodPatch.billingPeriodEnd =
          org.billingPeriodEnd ?? new Date(now.getTime() + MONTHLY_WINDOW_MS);
      }
    } else if (resolvedInterval === "month") {
      if (periodStart) periodPatch.billingPeriodStart = periodStart;
      if (periodEnd) periodPatch.billingPeriodEnd = periodEnd;
    } else {
      this.logger.warn(
        JSON.stringify({
          event: "billing.subscription_interval_unknown",
          organizationId: org.id,
          subscriptionId,
          planKey: resolvedPlanKey,
        }),
      );
    }

    const trialCleanupPatch: Partial<Prisma.OrganizationUpdateInput> = {};
    let nextTrialEndsAt = org.trialEndsAt;
    let nextPlanOverridesJson = org.planOverridesJson;
    if (subStatus === "active" || subStatus === "trialing") {
      const existingOverrides = parseStoredOverrides(org.planOverridesJson);
      if (org.trialEndsAt !== null || existingOverrides?.trialPlanKey) {
        trialCleanupPatch.trialEndsAt = null;
        nextTrialEndsAt = null;
        if (existingOverrides?.trialPlanKey) {
          const { trialPlanKey: _ignoredTrialPlanKey, ...remainingOverrides } = existingOverrides;
          if (Object.keys(remainingOverrides).length > 0) {
            trialCleanupPatch.planOverridesJson =
              remainingOverrides as unknown as Prisma.InputJsonValue;
            nextPlanOverridesJson = remainingOverrides as unknown as Prisma.JsonValue;
          } else {
            trialCleanupPatch.planOverridesJson = Prisma.DbNull;
            nextPlanOverridesJson = null;
          }
        }
      }
    }

    await tx.organization.update({
      where: { id: org.id },
      data: {
        planKey: resolvedPlanKey,
        ...(resolvedInterval ? { billingInterval: resolvedInterval } : {}),
        ...(marksSubscriptionHistory ? { hasHadSubscription: true } : {}),
        ...(customerId ? { stripeCustomerId: customerId } : {}),
        ...(subscriptionId ? { stripeSubscriptionId: subscriptionId } : {}),
        ...periodPatch,
        ...trialCleanupPatch,
      },
      select: { id: true },
    });

    if (resolvedPlanKey !== org.planKey) {
      await this.auditLogService?.record(
        {
          organizationId: org.id,
          workspaceId: null,
          actorType: "WEBHOOK",
          actorId: "stripe",
          actorLabel: "webhook:stripe",
          action: AUDIT_ACTIONS.BILLING_PLAN_CHANGED,
          resourceType: "organization",
          resourceId: org.id,
          metadata: {
            previousPlanKey: org.planKey,
            newPlanKey: resolvedPlanKey,
            billingInterval: resolvedInterval,
            source: "subscription.updated",
          },
        },
        tx,
      );
    }

    const postUpdateOrg: OrganizationBillingRecord = {
      ...org,
      planKey: resolvedPlanKey,
      trialEndsAt: nextTrialEndsAt,
      planOverridesJson: nextPlanOverridesJson,
    };

    const downgradeNotice = await this.evaluateAndAuditOverQuotaDowngradeTx(
      tx,
      postUpdateOrg,
      org.planKey,
      resolvedPlanKey,
      provider,
      "subscription.updated",
      now,
    );

    return { organizationId: org.id, downgradeNotice };
  }

  private async handleSubscriptionDeletedTx(
    tx: Prisma.TransactionClient,
    dataObject: Record<string, unknown>,
  ): Promise<{ organizationId: string; downgradeNotice: DowngradeOverQuotaNotice | null }> {
    const metadata = asRecord(dataObject.metadata);
    const orgIdFromMeta = asString(metadata?.organizationId);
    const customerId = asString(dataObject.customer);
    const subscriptionId = asString(dataObject.id);

    const org = await this.resolveActiveOrganizationTx(
      tx,
      orgIdFromMeta,
      customerId,
      subscriptionId,
    );

    if (org.stripeSubscriptionId && subscriptionId && org.stripeSubscriptionId !== subscriptionId) {
      this.logger.warn(
        JSON.stringify({
          event: "billing.ignored_foreign_subscription",
          organizationId: org.id,
          activeSubscriptionId: org.stripeSubscriptionId,
          incomingSubscriptionId: subscriptionId,
          subStatus: "deleted",
          source: "subscription.deleted",
        }),
      );
      return { organizationId: org.id, downgradeNotice: null };
    }

    const provider = this.providerManager.getActiveProvider();
    const defaultPlanKey = provider.getDefaultPlanKey();
    const now = new Date();

    const preservedPeriodStart = org.billingPeriodStart ?? now;
    const preservedPeriodEnd = org.billingPeriodEnd ?? new Date(now.getTime() + MONTHLY_WINDOW_MS);

    await tx.organization.update({
      where: { id: org.id },
      data: {
        planKey: defaultPlanKey,
        stripeSubscriptionId: null,
        billingInterval: null,
        billingPeriodStart: preservedPeriodStart,
        billingPeriodEnd: preservedPeriodEnd,
      },
      select: { id: true },
    });

    if (org.planKey !== defaultPlanKey) {
      await this.auditLogService?.record(
        {
          organizationId: org.id,
          workspaceId: null,
          actorType: "WEBHOOK",
          actorId: "stripe",
          actorLabel: "webhook:stripe",
          action: AUDIT_ACTIONS.BILLING_PLAN_CHANGED,
          resourceType: "organization",
          resourceId: org.id,
          metadata: {
            previousPlanKey: org.planKey,
            newPlanKey: defaultPlanKey,
            source: "customer.subscription.deleted",
          },
        },
        tx,
      );
    }

    const downgradeNotice = await this.evaluateAndAuditOverQuotaDowngradeTx(
      tx,
      org,
      org.planKey,
      defaultPlanKey,
      provider,
      "customer.subscription.deleted",
      now,
    );

    return { organizationId: org.id, downgradeNotice };
  }

  private async handleInvoicePaidTx(
    tx: Prisma.TransactionClient,
    dataObject: Record<string, unknown>,
  ): Promise<string> {
    const customerId = asString(dataObject.customer);
    const parent = asRecord(dataObject.parent);
    const parentSubDetails = asRecord(parent?.subscription_details);
    const subscriptionId =
      asString(dataObject.subscription) ?? asString(parentSubDetails?.subscription);
    const metadata = asRecord(parentSubDetails?.metadata) ?? asRecord(dataObject.metadata);
    const orgIdFromMeta = asString(metadata?.organizationId);

    const org = await this.resolveActiveOrganizationTx(
      tx,
      orgIdFromMeta,
      customerId,
      subscriptionId,
    );

    if (org.stripeSubscriptionId && subscriptionId && org.stripeSubscriptionId !== subscriptionId) {
      this.logger.warn(
        JSON.stringify({
          event: "billing.ignored_foreign_subscription",
          organizationId: org.id,
          activeSubscriptionId: org.stripeSubscriptionId,
          incomingSubscriptionId: subscriptionId,
          subStatus: "invoice.paid",
          source: "invoice.paid",
        }),
      );
      return org.id;
    }

    const billingReason = asString(dataObject.billing_reason);
    const { periodStart, periodEnd } = this.extractInvoicePeriod(dataObject);
    const provider = this.providerManager.getActiveProvider();
    const effective = this.resolveEffectivePlanFromOrg(org, provider);

    const invoiceInterval =
      this.extractInvoiceInterval(dataObject, provider) ?? asBillingInterval(org.billingInterval);

    if (invoiceInterval === "year") {
      const isAnnualCycleAdvancing =
        billingReason === "subscription_cycle" ||
        (periodStart !== null &&
          org.annualPeriodStart !== null &&
          periodStart.getTime() > org.annualPeriodStart.getTime());

      if (!isAnnualCycleAdvancing) {
        if (periodStart || periodEnd || customerId || subscriptionId) {
          await tx.organization.update({
            where: { id: org.id },
            data: {
              ...(customerId && !org.stripeCustomerId ? { stripeCustomerId: customerId } : {}),
              ...(subscriptionId && !org.stripeSubscriptionId
                ? { stripeSubscriptionId: subscriptionId }
                : {}),
              ...(periodStart && !org.annualPeriodStart ? { annualPeriodStart: periodStart } : {}),
              ...(periodEnd && !org.annualPeriodEnd ? { annualPeriodEnd: periodEnd } : {}),
            },
            select: { id: true },
          });
        }
        return org.id;
      }

      let nextExtraCredits = org.extraCredits;
      if (effective.quotas.monthlyIssued === null && effective.quotas.annualIssued !== null) {
        const annualOverage = Math.max(
          0,
          org.annualCredentialsIssued - effective.quotas.annualIssued,
        );
        nextExtraCredits = Math.max(0, org.extraCredits - annualOverage);
      }

      await tx.organization.update({
        where: { id: org.id },
        data: {
          extraCredits: nextExtraCredits,
          annualCredentialsIssued: 0,
          ...(periodStart ? { annualPeriodStart: periodStart } : {}),
          ...(periodEnd ? { annualPeriodEnd: periodEnd } : {}),
        },
        select: { id: true },
      });

      return org.id;
    }

    if (invoiceInterval === "month") {
      const isCycleAdvancing =
        billingReason === "subscription_cycle" ||
        (periodStart !== null &&
          org.billingPeriodStart !== null &&
          periodStart.getTime() > org.billingPeriodStart.getTime());

      if (!isCycleAdvancing) {
        if (periodStart || periodEnd || customerId || subscriptionId) {
          await tx.organization.update({
            where: { id: org.id },
            data: {
              ...(customerId && !org.stripeCustomerId ? { stripeCustomerId: customerId } : {}),
              ...(subscriptionId && !org.stripeSubscriptionId
                ? { stripeSubscriptionId: subscriptionId }
                : {}),
              ...(periodStart && !org.billingPeriodStart
                ? { billingPeriodStart: periodStart }
                : {}),
              ...(periodEnd && !org.billingPeriodEnd ? { billingPeriodEnd: periodEnd } : {}),
            },
            select: { id: true },
          });
        }
        return org.id;
      }

      let nextExtraCredits = org.extraCredits;
      if (effective.quotas.monthlyIssued !== null) {
        const overage = Math.max(0, org.periodCredentialsIssued - effective.quotas.monthlyIssued);
        nextExtraCredits = Math.max(0, org.extraCredits - overage);
      }

      await tx.organization.update({
        where: { id: org.id },
        data: {
          extraCredits: nextExtraCredits,
          periodCredentialsIssued: 0,
          ...(periodStart ? { billingPeriodStart: periodStart } : {}),
          ...(periodEnd ? { billingPeriodEnd: periodEnd } : {}),
        },
        select: { id: true },
      });

      return org.id;
    }

    this.logger.warn(
      JSON.stringify({
        event: "billing.invoice_interval_unknown",
        organizationId: org.id,
        subscriptionId,
        billingReason: billingReason ?? "missing",
      }),
    );
    if ((customerId && !org.stripeCustomerId) || (subscriptionId && !org.stripeSubscriptionId)) {
      await tx.organization.update({
        where: { id: org.id },
        data: {
          ...(customerId && !org.stripeCustomerId ? { stripeCustomerId: customerId } : {}),
          ...(subscriptionId && !org.stripeSubscriptionId
            ? { stripeSubscriptionId: subscriptionId }
            : {}),
        },
        select: { id: true },
      });
    }

    return org.id;
  }

  private async resolveActiveOrganizationTx(
    tx: Prisma.TransactionClient,
    orgId: string | null,
    customerId: string | null,
    subscriptionId: string | null,
  ): Promise<OrganizationBillingRecord> {
    if (orgId) {
      const byId = await tx.organization.findFirst({
        where: { id: orgId, deletedAt: null },
        select: ORGANIZATION_BILLING_SELECT,
      });
      if (byId) {
        return byId;
      }
    }

    if (customerId) {
      const byCust = await tx.organization.findFirst({
        where: { stripeCustomerId: customerId, deletedAt: null },
        select: ORGANIZATION_BILLING_SELECT,
      });
      if (byCust) {
        return byCust;
      }
    }

    if (subscriptionId) {
      const bySub = await tx.organization.findFirst({
        where: { stripeSubscriptionId: subscriptionId, deletedAt: null },
        select: ORGANIZATION_BILLING_SELECT,
      });
      if (bySub) {
        return bySub;
      }
    }

    throw new UnresolvableOrganizationError(
      "Target active organization could not be resolved for Stripe webhook event.",
    );
  }

  private extractSubscriptionPriceId(dataObject: Record<string, unknown>): string | null {
    const items = asRecord(dataObject.items);
    const data = Array.isArray(items?.data) ? items.data : [];
    const firstItem = asRecord(data[0]);
    const price = asRecord(firstItem?.price);
    return asString(price?.id);
  }

  private extractSubscriptionPriceInterval(
    dataObject: Record<string, unknown>,
  ): BillingInterval | null {
    const items = asRecord(dataObject.items);
    const data = Array.isArray(items?.data) ? items.data : [];
    const firstItem = asRecord(data[0]);
    const price = asRecord(firstItem?.price);
    const recurring = asRecord(price?.recurring);
    return asBillingInterval(asString(recurring?.interval));
  }

  private extractSubscriptionPeriod(dataObject: Record<string, unknown>): {
    periodStart: Date | null;
    periodEnd: Date | null;
  } {
    const items = asRecord(dataObject.items);
    const data = Array.isArray(items?.data) ? items.data : [];
    const firstItem = asRecord(data[0]);

    const periodStart =
      asUnixDate(dataObject.current_period_start) ?? asUnixDate(firstItem?.current_period_start);
    const periodEnd =
      asUnixDate(dataObject.current_period_end) ?? asUnixDate(firstItem?.current_period_end);

    return { periodStart, periodEnd };
  }

  private extractInvoicePeriod(dataObject: Record<string, unknown>): {
    periodStart: Date | null;
    periodEnd: Date | null;
  } {
    const lines = asRecord(dataObject.lines);
    const lineItems = Array.isArray(lines?.data) ? lines.data : [];
    const firstLine = asRecord(lineItems[0]);
    const linePeriod = asRecord(firstLine?.period);

    const periodStart = asUnixDate(linePeriod?.start) ?? asUnixDate(dataObject.period_start);
    const periodEnd = asUnixDate(linePeriod?.end) ?? asUnixDate(dataObject.period_end);

    return { periodStart, periodEnd };
  }

  private extractInvoiceInterval(
    dataObject: Record<string, unknown>,
    provider: BillingProvider,
  ): BillingInterval | null {
    const lines = asRecord(dataObject.lines);
    const lineItems = Array.isArray(lines?.data) ? lines.data : [];
    const firstLine = asRecord(lineItems[0]);
    const pricing = asRecord(firstLine?.pricing);
    const priceDetails = asRecord(pricing?.price_details);
    const priceObj = asRecord(firstLine?.price);
    const priceId = asString(priceObj?.id) ?? asString(priceDetails?.price);
    if (priceId) {
      const match = provider.resolvePlanFromPriceId(priceId);
      if (match) {
        return match.interval;
      }
    }
    const recurring = asRecord(priceObj?.recurring);
    return asBillingInterval(asString(recurring?.interval));
  }

  private async bestEffortMarkFailed(
    stripeEventId: string,
    type: string,
    errorMessage: string,
  ): Promise<void> {
    try {
      await this.webhookEventRepository.markFailed(stripeEventId, type, errorMessage);
    } catch (persistErr) {
      this.logger.error(
        `Failed to record BillingWebhookEvent FAILED state for ${stripeEventId}: ${sanitizeWebhookErrorMessage(persistErr)}`,
      );
    }
  }

  private async lockActiveOrganizationTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<OrganizationBillingRecord> {
    const exists = await tx.organization.findFirst({
      where: { id: organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!exists) {
      throw new NotFoundException("Organization not found.");
    }

    return tx.organization.update({
      where: { id: organizationId },
      data: { updatedAt: new Date() },
      select: ORGANIZATION_BILLING_SELECT,
    });
  }

  private async countActiveCustomDomains(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    if (this.customDomainRepository && db === this.prisma) {
      return this.customDomainRepository.countActiveInOrg(organizationId);
    }
    if (!db?.customDomain || typeof db.customDomain.count !== "function") {
      return 0;
    }
    return db.customDomain.count({
      where: { organizationId, deletedAt: null },
    });
  }

  private async countActiveAchievements(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    if (!db?.achievement || typeof db.achievement.count !== "function") {
      return 0;
    }
    return db.achievement.count({
      where: { organizationId, deletedAt: null },
    });
  }

  private async countActiveApiKeys(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    if (!db?.apiKey || typeof db.apiKey.count !== "function") {
      return 0;
    }
    return db.apiKey.count({
      where: { organizationId, revokedAt: null },
    });
  }

  private async countActiveWebhooks(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    if (!db?.webhookEndpoint || typeof db.webhookEndpoint.count !== "function") {
      return 0;
    }
    return db.webhookEndpoint.count({
      where: { organizationId, deletedAt: null },
    });
  }

  private async countActiveLmsRegistrations(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    if (!db?.lmsRegistration || typeof db.lmsRegistration.count !== "function") {
      return 0;
    }
    return db.lmsRegistration.count({
      where: { organizationId, deletedAt: null },
    });
  }

  private async countActiveLmsCourseRules(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    if (!db?.lmsCourseRule || typeof db.lmsCourseRule.count !== "function") {
      return 0;
    }
    return db.lmsCourseRule.count({
      where: { organizationId, deletedAt: null },
    });
  }

  private async countActiveSigningKeys(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    if (!db?.organizationKey || typeof db.organizationKey.count !== "function") {
      return 0;
    }
    return db.organizationKey.count({
      where: { organizationId, revokedAt: null },
    });
  }

  private async countStagedRosters(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    if (!db?.rosterPreflight || typeof db.rosterPreflight.count !== "function") {
      return 0;
    }
    return db.rosterPreflight.count({
      where: { organizationId, status: "STAGED" },
    });
  }

  private async countConcurrentBatches(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    if (!db?.issuanceBatch || typeof db.issuanceBatch.count !== "function") {
      return 0;
    }
    return db.issuanceBatch.count({
      where: { organizationId, status: { in: ["QUEUED", "PROCESSING"] } },
    });
  }

  private async readRateCounter(key: string): Promise<number> {
    if (!this.rateLimiter || typeof this.rateLimiter.getCurrentCount !== "function") {
      return 0;
    }
    return this.rateLimiter.getCurrentCount(key);
  }

  private async evaluateAndAuditOverQuotaDowngradeTx(
    tx: Prisma.TransactionClient,
    org: OrganizationBillingRecord,
    previousPlanKey: string,
    newPlanKey: string,
    provider: BillingProvider,
    source: string,
    now = new Date(),
  ): Promise<DowngradeOverQuotaNotice | null> {
    if (previousPlanKey === newPlanKey) {
      return null;
    }

    const updatedOrg: OrganizationBillingRecord = {
      ...org,
      planKey: newPlanKey,
    };
    const nextEffective = this.resolveEffectivePlanFromOrg(updatedOrg, provider, now);
    const nextQuotas = this.buildEffectiveDisplayQuotas(nextEffective, org.extraCredits, true);
    const storageUsedBytes = Number(org.storageUsedBytes ?? 0n);

    const [
      activeHosted,
      workspaces,
      activeMembers,
      pendingInvites,
      customDomains,
      achievements,
      apiKeys,
      webhooks,
      lmsRegistrations,
      lmsCourseRules,
    ] = await Promise.all([
      this.countActiveHostedCredentials(org.id, tx, now),
      tx.workspace && typeof tx.workspace.count === "function"
        ? tx.workspace.count({ where: { organizationId: org.id, deletedAt: null } })
        : this.workspaceRepository.countActiveInOrg(org.id),
      tx.orgMember && typeof tx.orgMember.count === "function"
        ? tx.orgMember.count({ where: { organizationId: org.id, user: { deletedAt: null } } })
        : this.orgMemberRepository.countActiveByOrganization(org.id),
      tx.orgInvite && typeof tx.orgInvite.count === "function"
        ? tx.orgInvite.count({
            where: {
              organizationId: org.id,
              acceptedAt: null,
              revokedAt: null,
              expiresAt: { gt: now },
            },
          })
        : this.orgInviteRepository.countPendingUnexpiredByOrganization(org.id),
      this.countActiveCustomDomains(org.id, tx),
      this.countActiveAchievements(org.id, tx),
      this.countActiveApiKeys(org.id, tx),
      this.countActiveWebhooks(org.id, tx),
      this.countActiveLmsRegistrations(org.id, tx),
      this.countActiveLmsCourseRules(org.id, tx),
    ]);

    const snapshotUsage: PlanUsageMap = {
      monthlyIssued: this.getEffectiveMonthlyIssued(org, now),
      annualIssued: this.getEffectiveAnnualIssued(org, now),
      activeHosted,
      testCredentialsMonthly: this.getEffectiveTestMonthlyIssued(org, now),
      maxBatchSize: 0,
      maxConcurrentBatches: 0,
      rerendersPerDay: 0,
      dsarExportsPerDay: 0,
      designs: org.activeDesignsCount,
      achievements,
      workspaces,
      members: activeMembers + pendingInvites,
      customDomains,
      apiKeys,
      webhooks,
      lmsRegistrations,
      lmsCourseRules,
      signingKeys: 0,
      stagedRosters: 0,
      storageMb: bytesToRoundedMb(storageUsedBytes),
      emailsPerDay: 0,
      webhookDeliveriesPerDay: 0,
      apiRateLimitPerMin: 0,
      mcpRateLimitPerMin: 0,
      auditLogRetentionDays: 0,
    };

    const overQuotaMetrics = this.computeOverQuotaMetrics(
      nextQuotas,
      snapshotUsage,
      storageUsedBytes,
      true,
    );
    if (overQuotaMetrics.length === 0) {
      return null;
    }

    await this.auditLogService?.record(
      {
        organizationId: org.id,
        workspaceId: null,
        actorType: "WEBHOOK",
        actorId: "stripe",
        actorLabel: "webhook:stripe",
        action: AUDIT_ACTIONS.BILLING_DOWNGRADED_OVER_QUOTA,
        resourceType: "organization",
        resourceId: org.id,
        metadata: {
          previousPlanKey,
          newPlanKey,
          overQuotaMetrics,
          source,
        },
      },
      tx,
    );

    return {
      organizationId: org.id,
      organizationName: org.name,
      previousPlanKey,
      newPlanKey,
      overQuotaMetrics,
      excessCustomDomains: overQuotaMetrics.includes("customDomains"),
    };
  }

  async dispatchDowngradeOverQuotaEmailPostCommit(notice: DowngradeOverQuotaNotice): Promise<void> {
    if (!this.emailService) {
      return;
    }

    try {
      const owners = await this.organizationRepository.findActiveOwnerEmails(notice.organizationId);
      if (owners.length === 0) {
        return;
      }

      const billingUrl = `${this.getFrontendBaseUrl()}/billing`;
      const metricsList = notice.overQuotaMetrics.join(", ");
      const customDomainNote = notice.excessCustomDomains
        ? " Existing active custom domains remain online for learners as an informational courtesy, while creating new custom domains requires freeing capacity or upgrading."
        : "";

      const subject = `[Credify] Plan changed to "${notice.newPlanKey}" — existing resources preserved (${notice.organizationName})`;
      const text = [
        `Your organization "${notice.organizationName}" moved from "${notice.previousPlanKey}" to "${notice.newPlanKey}".`,
        "None of your existing credentials, designs, verification portals, or custom domains have been deleted or interrupted.",
        `Resources currently above your new plan quota: ${metricsList}.${customDomainNote}`,
        "New creations in over-quota categories will pause until you upgrade or free space.",
        `Review your usage and plan options: ${billingUrl}`,
      ].join("\n\n");
      const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;color:#0f172a;">
        <h2 style="margin-bottom:8px;">Plan updated — existing resources remain online</h2>
        <p>Your organization <strong>${notice.organizationName.replace(/[<>&"]/g, "")}</strong> moved from <strong>${notice.previousPlanKey}</strong> to <strong>${notice.newPlanKey}</strong>.</p>
        <p>All previously issued credentials and verification portals remain active and verifiable.</p>
        <p>Resources currently above your new plan limit: <strong>${metricsList}</strong>.${customDomainNote}</p>
        <p>Creating new items in over-quota categories will require upgrading or reducing usage.</p>
        <p><a href="${billingUrl}">Open Billing &amp; Usage</a></p>
      </div>`;

      await Promise.allSettled(
        owners.map((owner) =>
          this.emailService!.send({
            to: owner.email,
            subject,
            text,
            html,
          }),
        ),
      );
    } catch (err) {
      this.logger.warn(
        `Failed to send over-quota downgrade notification for org ${notice.organizationId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async loadCurrentUsage(
    organizationId: string,
    org: OrganizationBillingRecord,
    metric: PlanQuotaKey,
    now = new Date(),
  ): Promise<number> {
    const utcDay = getUtcDayBucket(now);
    switch (metric) {
      case "monthlyIssued":
        return this.getEffectiveMonthlyIssued(org, now);
      case "annualIssued":
        return this.getEffectiveAnnualIssued(org, now);
      case "activeHosted":
        return this.loadReservedAndActiveHostedCredentials(organizationId, this.prisma, now);
      case "testCredentialsMonthly":
        return this.getEffectiveTestMonthlyIssued(org, now);
      case "maxBatchSize":
        return 0;
      case "maxConcurrentBatches":
        return this.countConcurrentBatches(organizationId, this.prisma);
      case "rerendersPerDay":
        return this.readRateCounter(`org:${organizationId}:rerendersPerDay:${utcDay}`);
      case "dsarExportsPerDay":
        return this.readRateCounter(`org:${organizationId}:dsarExportsPerDay:${utcDay}`);
      case "designs":
        return org.activeDesignsCount;
      case "achievements":
        return this.countActiveAchievements(organizationId, this.prisma);
      case "workspaces":
        return this.workspaceRepository.countActiveInOrg(organizationId);
      case "members": {
        const [active, pending] = await Promise.all([
          this.orgMemberRepository.countActiveByOrganization(organizationId),
          this.orgInviteRepository.countPendingUnexpiredByOrganization(organizationId),
        ]);
        return active + pending;
      }
      case "customDomains":
        return this.countActiveCustomDomains(organizationId, this.prisma);
      case "apiKeys":
        return this.countActiveApiKeys(organizationId, this.prisma);
      case "webhooks":
        return this.countActiveWebhooks(organizationId, this.prisma);
      case "lmsRegistrations":
        return this.countActiveLmsRegistrations(organizationId, this.prisma);
      case "lmsCourseRules":
        return this.countActiveLmsCourseRules(organizationId, this.prisma);
      case "signingKeys":
        return this.countActiveSigningKeys(organizationId, this.prisma);
      case "stagedRosters":
        return this.countStagedRosters(organizationId, this.prisma);
      case "storageMb":
        return bytesToRoundedMb(Number(org.storageUsedBytes ?? 0n));
      case "emailsPerDay":
        return this.readRateCounter(`org:${organizationId}:emailsPerDay:${utcDay}`);
      case "webhookDeliveriesPerDay":
        return this.readRateCounter(`org:${organizationId}:webhookDeliveriesPerDay:${utcDay}`);
      case "apiRateLimitPerMin":
        return this.readRateCounter(`org:${organizationId}:apiRateLimitPerMin`);
      case "mcpRateLimitPerMin":
        return this.readRateCounter(`org:${organizationId}:mcpRateLimitPerMin`);
      case "auditLogRetentionDays":
        return 0;
    }
  }

  private getFrontendBaseUrl(): string {
    return (process.env.FRONTEND_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
  }
}
