import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  DEFAULT_CLOUD_ENTITLEMENTS,
  ISSUANCE_QUOTA_KEYS,
  UNLIMITED_PLAN_QUOTAS,
  generatePrefixedId,
  isValidPlanKey,
  resolveCloudEntitlementsMap,
  resolvePlanQuotasMap,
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
import { AuditLogService } from "../governance/audit-log.service.js";
import { PlanEntitlementRequiredException } from "./plan-entitlement-required.exception.js";
import { PlanLimitExceededException } from "./plan-limit-exceeded.exception.js";

const MONTHLY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const ANNUAL_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;
const GRACE_ALERT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const MAX_CREDIT_PACK_CREDITS = 1_000_000;
const ISSUANCE_QUOTA_SET = new Set<string>(ISSUANCE_QUOTA_KEYS);

type DbClient = PrismaService | Prisma.TransactionClient;

export type PlanLimitMetric = PlanQuotaKey | "credentials";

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
  annualCredentialsIssued: number;
  activeDesignsCount: number;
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
export class BillingService {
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

  async getBillingSummary(organizationId: string): Promise<BillingSummaryResponse> {
    const provider = this.providerManager.getActiveProvider();
    const billingEnabled = provider.isBillingEnabled();
    const now = new Date();

    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
    const effectiveQuotas: PlanQuotasMap = {
      ...effective.quotas,
      monthlyIssued:
        effective.quotas.monthlyIssued === null
          ? null
          : effective.quotas.monthlyIssued + org.extraCredits,
      annualIssued:
        effective.quotas.annualIssued === null
          ? null
          : effective.quotas.annualIssued + org.extraCredits,
      activeHosted:
        effective.quotas.activeHosted === null
          ? null
          : effective.quotas.activeHosted + org.extraCredits,
    };

    const [
      activeHostedCount,
      workspacesCount,
      activeMembersCount,
      pendingInvitesCount,
      customDomainsCount,
    ] = await Promise.all([
      this.countActiveHostedCredentials(organizationId, this.prisma, now),
      this.workspaceRepository.countActiveInOrg(organizationId),
      this.orgMemberRepository.countActiveByOrganization(organizationId),
      this.orgInviteRepository.countPendingUnexpiredByOrganization(organizationId),
      this.countActiveCustomDomains(organizationId, this.prisma),
    ]);

    const usage: PlanUsageMap = {
      monthlyIssued: this.getEffectiveMonthlyIssued(org, now),
      annualIssued: this.getEffectiveAnnualIssued(org, now),
      activeHosted: activeHostedCount,
      designs: org.activeDesignsCount,
      workspaces: workspacesCount,
      members: activeMembersCount + pendingInvitesCount,
      customDomains: customDomainsCount,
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
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return;
    }

    if (!Number.isInteger(requestedDelta) || requestedDelta < 1) {
      throw new BadRequestException("Requested quota delta must be a positive integer.");
    }

    const now = new Date();
    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const effective = this.resolveEffectivePlanFromOrg(org, provider, now);
    const overageEligible = this.isPaidMeteredOverageEligible(org, effective, provider);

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
          throw new PlanLimitExceededException({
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

    const { hardCeiling } = computeAxisBounds(
      effective.quotas[metric],
      org.extraCredits,
      effective.overage,
      metric,
    );
    if (hardCeiling === null) {
      return;
    }

    const currentUsage = await this.loadCurrentUsage(organizationId, org, metric, now);
    if (currentUsage + requestedDelta > hardCeiling) {
      throw new PlanLimitExceededException({
        metric,
        planKey: effective.planKey,
        currentUsage,
        requestedDelta,
        effectiveLimit: hardCeiling,
      });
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
        throw new PlanLimitExceededException({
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
        throw new PlanLimitExceededException({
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
          throw new PlanLimitExceededException({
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
      throw new PlanLimitExceededException({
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
      throw new PlanLimitExceededException({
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
      throw new PlanLimitExceededException({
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
      throw new PlanLimitExceededException({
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
      throw new PlanLimitExceededException({
        metric: "customDomains",
        planKey: effective.planKey,
        currentUsage,
        requestedDelta: 1,
        effectiveLimit,
      });
    }
  }

  async createCheckoutSession(
    organizationId: string,
    dto: CreateBillingCheckoutDto,
  ): Promise<{ sessionId: string; checkoutUrl: string }> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      throw new BadRequestException("Billing checkout is disabled in self-hosted mode.");
    }

    const plan = provider.getPlan(dto.planKey);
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
        message: `Plan "${dto.planKey}" is not available for self-serve checkout.`,
      });
    }

    let resolvedPriceKey: string;
    if (dto.priceKey) {
      if (!Object.prototype.hasOwnProperty.call(plan.prices, dto.priceKey)) {
        throw new BadRequestException({
          code: "PLAN_NOT_SELF_SERVE",
          message: `Price "${dto.priceKey}" is not configured for plan "${plan.key}".`,
        });
      }
      resolvedPriceKey = dto.priceKey;
    } else if (Object.prototype.hasOwnProperty.call(plan.prices, "monthly")) {
      resolvedPriceKey = "monthly";
    } else {
      resolvedPriceKey = Object.keys(plan.prices)[0]!;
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

        if (outcome === "DUPLICATE") {
          return {
            httpStatus: 200,
            body: { received: true, duplicate: true },
          };
        }

        return {
          httpStatus: 200,
          body: outcome === "IGNORED" ? { received: true, status: "ignored" } : { received: true },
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
      annualCredentialsIssued: org.annualCredentialsIssued,
      activeDesignsCount: org.activeDesignsCount,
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
  ): Promise<"PROCESSED" | "IGNORED" | "DUPLICATE"> {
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
      return "DUPLICATE";
    }

    let resolvedOrgId: string | null = null;
    let status: "PROCESSED" | "IGNORED" = "PROCESSED";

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
        resolvedOrgId = await this.handleSubscriptionUpsertTx(tx, dataObject);
        break;
      }
      case "customer.subscription.deleted": {
        resolvedOrgId = await this.handleSubscriptionDeletedTx(tx, dataObject);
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

    return status;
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
  ): Promise<string> {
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
      return org.id;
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
    if (subStatus === "active" || subStatus === "trialing") {
      const existingOverrides = parseStoredOverrides(org.planOverridesJson);
      if (org.trialEndsAt !== null || existingOverrides?.trialPlanKey) {
        trialCleanupPatch.trialEndsAt = null;
        if (existingOverrides?.trialPlanKey) {
          const { trialPlanKey: _ignoredTrialPlanKey, ...remainingOverrides } = existingOverrides;
          trialCleanupPatch.planOverridesJson =
            Object.keys(remainingOverrides).length > 0
              ? (remainingOverrides as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull;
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

    return org.id;
  }

  private async handleSubscriptionDeletedTx(
    tx: Prisma.TransactionClient,
    dataObject: Record<string, unknown>,
  ): Promise<string> {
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

    return org.id;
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

  private async loadCurrentUsage(
    organizationId: string,
    org: OrganizationBillingRecord,
    metric: PlanQuotaKey,
    now = new Date(),
  ): Promise<number> {
    switch (metric) {
      case "monthlyIssued":
        return this.getEffectiveMonthlyIssued(org, now);
      case "annualIssued":
        return this.getEffectiveAnnualIssued(org, now);
      case "activeHosted":
        return this.loadReservedAndActiveHostedCredentials(organizationId, this.prisma, now);
      case "designs":
        return org.activeDesignsCount;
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
    }
  }

  private getFrontendBaseUrl(): string {
    return (process.env.FRONTEND_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
  }
}
