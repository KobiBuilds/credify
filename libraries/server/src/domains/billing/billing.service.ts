import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { AUDIT_ACTIONS, generatePrefixedId } from "@credify/helpers";
import type { Prisma } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import {
  ORGANIZATION_BILLING_SELECT,
  OrganizationRepository,
  type OrganizationBillingRecord,
} from "../../database/repositories/organization.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import { OrgMemberRepository } from "../../database/repositories/org-member.repository.js";
import { OrgInviteRepository } from "../../database/repositories/org-invite.repository.js";
import {
  BillingWebhookEventRepository,
  sanitizeWebhookErrorMessage,
} from "../../database/repositories/billing-webhook-event.repository.js";
import { MetricsService } from "../../observability/metrics.service.js";
import {
  type BillingPlanCatalogItemDto,
  type BillingProvider,
  type PaidPlanTierKey,
  type PlanLimitKey,
  type PlanLimitsMap,
  type PlanTierKey,
  type PlanUsageMap,
} from "../../providers/billing/billing-provider.interface.js";
import { BillingProviderManager } from "../../providers/billing/billing-provider.manager.js";
import { TemporalClientService } from "../../temporal/temporal-client.service.js";
import type { CreateBillingCheckoutDto } from "../../dtos/billing/create-billing-checkout.dto.js";
import type { CreateBillingPortalDto } from "../../dtos/billing/create-billing-portal.dto.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { PlanLimitExceededException } from "./plan-limit-exceeded.exception.js";

const ANNUAL_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;
const CREDENTIAL_QUOTA_AXES: readonly PlanLimitKey[] = [
  "credentials",
  "annualCredentials",
  "activeHostedCredentials",
];

type DbClient = PrismaService | Prisma.TransactionClient;

export interface BillingSummaryResponse {
  billingEnabled: boolean;
  meteredOverageEnabled: boolean;
  mode: "self-hosted" | "cloud";
  planTier: PlanTierKey;
  extraCredits: number;
  hasBillingCustomer: boolean;
  hasActiveSubscription: boolean;
  billingPeriodStart: Date | null;
  billingPeriodEnd: Date | null;
  annualPeriodStart: Date | null;
  annualPeriodEnd: Date | null;
  limits: PlanLimitsMap;
  usage: PlanUsageMap;
  availablePlans: BillingPlanCatalogItemDto[];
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

function isPaidPlanTier(value: string | null): value is PaidPlanTierKey {
  return value === "STARTER" || value === "GROWTH" || value === "SCALE";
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
  ) {}

  isBillingEnabled(): boolean {
    return this.providerManager.getActiveProvider().isBillingEnabled();
  }

  /**
   * Counts strictly live (`isTest: false`, `deletedAt: null`) non-revoked, non-expired
   * credentials (`status IN ("ACTIVE", "SUSPENDED")`, including future-scheduled `validFrom > now`)
   * for an organization (F018 §4.1, F032 §4.2, Law #5).
   * Only terminal REVOKED and EXPIRED credentials are excluded.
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
    org: Pick<OrganizationBillingRecord, "planTier" | "stripeCustomerId" | "stripeSubscriptionId">,
    provider: BillingProvider,
  ): boolean {
    return (
      org.planTier !== "FREE" &&
      Boolean(org.stripeCustomerId) &&
      Boolean(org.stripeSubscriptionId) &&
      provider.isMeteredOverageEnabled()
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

    const baseLimits = provider.getBaseLimits(org.planTier);
    const effectiveLimits: PlanLimitsMap = {
      ...baseLimits,
      credentials:
        baseLimits.credentials === null ? null : baseLimits.credentials + org.extraCredits,
      annualCredentials:
        baseLimits.annualCredentials === null
          ? null
          : baseLimits.annualCredentials + org.extraCredits,
      activeHostedCredentials:
        baseLimits.activeHostedCredentials === null
          ? null
          : baseLimits.activeHostedCredentials + org.extraCredits,
    };

    const [activeHostedCount, workspacesCount, activeMembersCount, pendingInvitesCount] =
      await Promise.all([
        this.countActiveHostedCredentials(organizationId, this.prisma, now),
        this.workspaceRepository.countActiveInOrg(organizationId),
        this.orgMemberRepository.countActiveByOrganization(organizationId),
        this.orgInviteRepository.countPendingUnexpiredByOrganization(organizationId),
      ]);

    return {
      billingEnabled,
      meteredOverageEnabled: billingEnabled && provider.isMeteredOverageEnabled(),
      mode: billingEnabled ? "cloud" : "self-hosted",
      planTier: org.planTier,
      extraCredits: org.extraCredits,
      hasBillingCustomer: Boolean(org.stripeCustomerId),
      hasActiveSubscription: Boolean(org.stripeSubscriptionId),
      billingPeriodStart: org.billingPeriodStart,
      billingPeriodEnd: org.billingPeriodEnd,
      annualPeriodStart: org.annualPeriodStart,
      annualPeriodEnd: org.annualPeriodEnd,
      limits: effectiveLimits,
      usage: {
        credentials: org.periodCredentialsIssued,
        annualCredentials: this.getEffectiveAnnualIssued(org, now),
        activeHostedCredentials: activeHostedCount,
        workspaces: workspacesCount,
        members: activeMembersCount + pendingInvitesCount,
        templates: org.activeTemplatesCount,
      },
      availablePlans: provider.getPlanCatalog(),
    };
  }

  async assertPlanLimit(
    organizationId: string,
    metric: PlanLimitKey,
    requestedDelta = 1,
  ): Promise<void> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return;
    }

    if (!Number.isInteger(requestedDelta) || requestedDelta < 1) {
      throw new BadRequestException("Requested quota delta must be a positive integer.");
    }

    const org = await this.organizationRepository.findBillingById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const baseLimits = provider.getBaseLimits(org.planTier);
    const overageEligible = this.isPaidMeteredOverageEligible(org, provider);

    if (metric === "credentials") {
      if (overageEligible) {
        return;
      }

      for (const axis of CREDENTIAL_QUOTA_AXES) {
        const effectiveLimit = this.getEffectiveLimit(baseLimits, org, axis);
        if (effectiveLimit === null) {
          continue;
        }
        const currentUsage = await this.loadCurrentUsage(organizationId, org, axis);
        if (currentUsage + requestedDelta > effectiveLimit) {
          throw new PlanLimitExceededException({
            metric: axis,
            planTier: org.planTier,
            currentUsage,
            requestedDelta,
            effectiveLimit,
          });
        }
      }
      return;
    }

    if (
      (metric === "annualCredentials" || metric === "activeHostedCredentials") &&
      overageEligible
    ) {
      return;
    }

    const effectiveLimit = this.getEffectiveLimit(baseLimits, org, metric);
    if (effectiveLimit === null) {
      return;
    }

    const currentUsage = await this.loadCurrentUsage(organizationId, org, metric);
    if (currentUsage + requestedDelta > effectiveLimit) {
      throw new PlanLimitExceededException({
        metric,
        planTier: org.planTier,
        currentUsage,
        requestedDelta,
        effectiveLimit,
      });
    }
  }

  async reserveCredentialsQuota(
    tx: Prisma.TransactionClient,
    organizationId: string,
    count: number,
    meterIdempotencyKey = `reserve:${randomUUID()}`,
  ): Promise<boolean> {
    if (!Number.isInteger(count) || count < 1) {
      throw new BadRequestException("Credential reservation count must be a positive integer.");
    }

    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return false;
    }

    // Acquire row lock first to serialize concurrent activeHostedCredentials checks & annualPeriodEnd rollovers (F018 §4.1)
    const org = await this.lockActiveOrganizationTx(tx, organizationId);
    const now = new Date();
    const baseLimits = provider.getBaseLimits(org.planTier);
    const overageEligible = this.isPaidMeteredOverageEligible(org, provider);

    const needsAnnualRoll =
      org.annualPeriodStart === null ||
      org.annualPeriodEnd === null ||
      now.getTime() >= org.annualPeriodEnd.getTime();
    const nextAnnualStart = needsAnnualRoll ? now : org.annualPeriodStart!;
    const nextAnnualEnd = needsAnnualRoll
      ? new Date(now.getTime() + ANNUAL_WINDOW_MS)
      : org.annualPeriodEnd!;
    const effectiveAnnualIssued = needsAnnualRoll ? 0 : org.annualCredentialsIssued;

    if (!overageEligible) {
      const periodLimit = this.getEffectiveLimit(baseLimits, org, "credentials");
      if (periodLimit !== null && org.periodCredentialsIssued + count > periodLimit) {
        throw new PlanLimitExceededException({
          metric: "credentials",
          planTier: org.planTier,
          currentUsage: org.periodCredentialsIssued,
          requestedDelta: count,
          effectiveLimit: periodLimit,
        });
      }

      const annualLimit = this.getEffectiveLimit(baseLimits, org, "annualCredentials");
      if (annualLimit !== null && effectiveAnnualIssued + count > annualLimit) {
        throw new PlanLimitExceededException({
          metric: "annualCredentials",
          planTier: org.planTier,
          currentUsage: effectiveAnnualIssued,
          requestedDelta: count,
          effectiveLimit: annualLimit,
        });
      }

      const activeHostedLimit = this.getEffectiveLimit(baseLimits, org, "activeHostedCredentials");
      if (activeHostedLimit !== null) {
        const currentActiveAndReserved = await this.loadReservedAndActiveHostedCredentials(
          organizationId,
          tx,
          now,
        );
        if (currentActiveAndReserved + count > activeHostedLimit) {
          throw new PlanLimitExceededException({
            metric: "activeHostedCredentials",
            planTier: org.planTier,
            currentUsage: currentActiveAndReserved,
            requestedDelta: count,
            effectiveLimit: activeHostedLimit,
          });
        }
      }
    }

    await tx.organization.update({
      where: { id: organizationId },
      data: {
        periodCredentialsIssued: org.periodCredentialsIssued + count,
        annualCredentialsIssued: effectiveAnnualIssued + count,
        annualPeriodStart: nextAnnualStart,
        annualPeriodEnd: nextAnnualEnd,
      },
      select: { id: true },
    });

    // Single deterministic BillingMeterDelivery outbox row whenever stripeCustomerId & issued meter event exist
    const issuedEventName = provider.getIssuedMeterEventName();
    if (org.stripeCustomerId && issuedEventName && tx.billingMeterDelivery) {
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
      return true;
    }

    return false;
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
      },
      select: { id: true },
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
      const activeCount = await this.countActiveHostedCredentials(org.id, this.prisma, now);
      entries.push({
        id: generatePrefixedId("bmd"),
        organizationId: org.id,
        meterEventName: activeHostedEventName,
        idempotencyIdentifier: `active:${org.id}:${bucket}`.slice(0, 100),
        value: activeCount, // Allows 0 so Stripe "last" gauge reflects full revocation/expiration
        status: "PENDING",
        eventTimestamp: now,
      });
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

  async reserveTemplatesQuota(
    tx: Prisma.TransactionClient,
    organizationId: string,
    count = 1,
  ): Promise<void> {
    if (!Number.isInteger(count) || count < 1) {
      throw new BadRequestException("Template reservation count must be a positive integer.");
    }

    const provider = this.providerManager.getActiveProvider();
    if (!provider.isBillingEnabled()) {
      return;
    }

    const org = await tx.organization.findFirst({
      where: { id: organizationId, deletedAt: null },
      select: ORGANIZATION_BILLING_SELECT,
    });
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const effectiveLimit = this.getEffectiveLimit(
      provider.getBaseLimits(org.planTier),
      org,
      "templates",
    );
    if (effectiveLimit === null) {
      return;
    }

    if (count > effectiveLimit) {
      throw new PlanLimitExceededException({
        metric: "templates",
        planTier: org.planTier,
        currentUsage: org.activeTemplatesCount,
        requestedDelta: count,
        effectiveLimit,
      });
    }

    const updated = await tx.organization.updateMany({
      where: {
        id: organizationId,
        deletedAt: null,
        activeTemplatesCount: { lte: effectiveLimit - count },
      },
      data: {
        activeTemplatesCount: { increment: count },
      },
    });

    if (updated.count === 0) {
      const latest = await tx.organization.findFirst({
        where: { id: organizationId, deletedAt: null },
        select: ORGANIZATION_BILLING_SELECT,
      });
      throw new PlanLimitExceededException({
        metric: "templates",
        planTier: latest?.planTier ?? org.planTier,
        currentUsage: latest?.activeTemplatesCount ?? org.activeTemplatesCount,
        requestedDelta: count,
        effectiveLimit,
      });
    }
  }

  async releaseTemplatesQuota(
    tx: Prisma.TransactionClient,
    organizationId: string,
    count = 1,
  ): Promise<void> {
    if (!Number.isInteger(count) || count < 1) {
      throw new BadRequestException("Template release count must be a positive integer.");
    }

    const org = await this.lockActiveOrganizationTx(tx, organizationId);
    const nextCount = Math.max(0, org.activeTemplatesCount - count);
    await tx.organization.update({
      where: { id: organizationId },
      data: { activeTemplatesCount: nextCount },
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
    const effectiveLimit = provider.getBaseLimits(org.planTier).workspaces;
    if (effectiveLimit === null) {
      return;
    }

    const currentUsage = await tx.workspace.count({
      where: { organizationId, deletedAt: null },
    });

    if (currentUsage + 1 > effectiveLimit) {
      throw new PlanLimitExceededException({
        metric: "workspaces",
        planTier: org.planTier,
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
    const effectiveLimit = provider.getBaseLimits(org.planTier).members;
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
        planTier: org.planTier,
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
    return provider.createCheckoutSession({
      organizationId: org.id,
      organizationName: org.name,
      stripeCustomerId: org.stripeCustomerId,
      planTier: dto.planTier,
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

    const rawTier = asString(metadata?.planTier);
    const planTier = isPaidPlanTier(rawTier) ? rawTier : null;

    const extraCreditsRaw = metadata?.extraCredits;
    const extraCreditsNum =
      typeof extraCreditsRaw === "string"
        ? Number.parseInt(extraCreditsRaw, 10)
        : typeof extraCreditsRaw === "number"
          ? extraCreditsRaw
          : 0;
    const addExtraCredits =
      mode === "payment" && Number.isInteger(extraCreditsNum) && extraCreditsNum > 0
        ? extraCreditsNum
        : 0;

    await tx.organization.update({
      where: { id: org.id },
      data: {
        ...(customerId ? { stripeCustomerId: customerId } : {}),
        ...(subscriptionId ? { stripeSubscriptionId: subscriptionId } : {}),
        ...(planTier ? { planTier } : {}),
        ...(addExtraCredits > 0 ? { extraCredits: { increment: addExtraCredits } } : {}),
      },
      select: { id: true },
    });

    if (planTier && planTier !== org.planTier) {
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
            previousPlanTier: org.planTier,
            newPlanTier: planTier,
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

    if (subStatus === "canceled" || subStatus === "unpaid") {
      await tx.organization.update({
        where: { id: org.id },
        data: {
          planTier: "FREE",
          ...(customerId ? { stripeCustomerId: customerId } : {}),
          stripeSubscriptionId: null,
          billingPeriodStart: null,
          billingPeriodEnd: null,
        },
        select: { id: true },
      });
      if (org.planTier !== "FREE") {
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
              previousPlanTier: org.planTier,
              newPlanTier: "FREE",
              source: `subscription.${subStatus}`,
            },
          },
          tx,
        );
      }
      return org.id;
    }

    const priceId = this.extractSubscriptionPriceId(dataObject);
    const provider = this.providerManager.getActiveProvider();
    const resolvedFromPrice = priceId ? provider.resolvePlanTierFromPriceId(priceId) : null;
    const rawMetaTier = asString(metadata?.planTier);
    const resolvedTier: PlanTierKey =
      resolvedFromPrice ?? (isPaidPlanTier(rawMetaTier) ? rawMetaTier : org.planTier);

    const { periodStart, periodEnd } = this.extractSubscriptionPeriod(dataObject);

    await tx.organization.update({
      where: { id: org.id },
      data: {
        planTier: resolvedTier,
        ...(customerId ? { stripeCustomerId: customerId } : {}),
        ...(subscriptionId ? { stripeSubscriptionId: subscriptionId } : {}),
        ...(periodStart ? { billingPeriodStart: periodStart } : {}),
        ...(periodEnd ? { billingPeriodEnd: periodEnd } : {}),
      },
      select: { id: true },
    });

    if (resolvedTier !== org.planTier) {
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
            previousPlanTier: org.planTier,
            newPlanTier: resolvedTier,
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

    await tx.organization.update({
      where: { id: org.id },
      data: {
        planTier: "FREE",
        stripeSubscriptionId: null,
        billingPeriodStart: null,
        billingPeriodEnd: null,
      },
      select: { id: true },
    });

    if (org.planTier !== "FREE") {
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
            previousPlanTier: org.planTier,
            newPlanTier: "FREE",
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
            ...(periodStart && !org.billingPeriodStart ? { billingPeriodStart: periodStart } : {}),
            ...(periodEnd && !org.billingPeriodEnd ? { billingPeriodEnd: periodEnd } : {}),
          },
          select: { id: true },
        });
      }
      return org.id;
    }

    const provider = this.providerManager.getActiveProvider();
    const baseTierLimit = provider.getBaseLimits(org.planTier).credentials ?? 0;
    const overage = Math.max(0, org.periodCredentialsIssued - baseTierLimit);
    const nextExtraCredits = Math.max(0, org.extraCredits - overage);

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

  private getEffectiveLimit(
    baseLimits: PlanLimitsMap,
    org: OrganizationBillingRecord,
    metric: PlanLimitKey,
  ): number | null {
    const base = baseLimits[metric];
    if (base === null) {
      return null;
    }
    if (
      metric === "credentials" ||
      metric === "annualCredentials" ||
      metric === "activeHostedCredentials"
    ) {
      return base + org.extraCredits;
    }
    return base;
  }

  private async loadCurrentUsage(
    organizationId: string,
    org: OrganizationBillingRecord,
    metric: PlanLimitKey,
  ): Promise<number> {
    switch (metric) {
      case "credentials":
        return org.periodCredentialsIssued;
      case "annualCredentials":
        return this.getEffectiveAnnualIssued(org);
      case "activeHostedCredentials":
        return this.loadReservedAndActiveHostedCredentials(organizationId);
      case "templates":
        return org.activeTemplatesCount;
      case "workspaces":
        return this.workspaceRepository.countActiveInOrg(organizationId);
      case "members": {
        const [active, pending] = await Promise.all([
          this.orgMemberRepository.countActiveByOrganization(organizationId),
          this.orgInviteRepository.countPendingUnexpiredByOrganization(organizationId),
        ]);
        return active + pending;
      }
    }
  }

  private getFrontendBaseUrl(): string {
    return (process.env.FRONTEND_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
  }
}
