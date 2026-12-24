import { Logger } from "@nestjs/common";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { AUDIT_ACTIONS } from "@credify/helpers";
import { createCredifyLogger } from "../../observability/structured-logger.service.js";
import { BillingProviderManager } from "../../providers/billing/billing-provider.manager.js";
import { StripeMeteredProvider } from "../../providers/billing/stripe-metered.provider.js";
import { UnlimitedSelfHostProvider } from "../../providers/billing/unlimited-selfhost.provider.js";
import { OrgStorageAccountingService } from "../../providers/storage/org-storage-accounting.service.js";
import { MaintenanceCleanupService } from "../maintenance/maintenance-cleanup.service.js";
import { BillingService } from "./billing.service.js";
import { PlanLimitExceededException } from "./plan-limit-exceeded.exception.js";
import { SafetyLimitExceededException } from "./safety-limit-exceeded.exception.js";

const F035_CATALOG = {
  schemaVersion: 2,
  defaultPlanKey: "free",
  plans: {
    free: {
      label: "Free",
      summary: "Free tier",
      visibility: "public",
      sortOrder: 0,
      quotas: {
        monthlyIssued: 250,
        annualIssued: 1_000,
        activeHosted: 500,
        testCredentialsMonthly: 5,
        maxBatchSize: 25,
        maxConcurrentBatches: 1,
        rerendersPerDay: 10,
        dsarExportsPerDay: 2,
        designs: 2,
        achievements: 3,
        workspaces: 1,
        members: 3,
        customDomains: 0,
        apiKeys: 2,
        webhooks: 1,
        lmsRegistrations: 0,
        lmsCourseRules: 2,
        signingKeys: 5,
        stagedRosters: 2,
        storageMb: 1,
        emailsPerDay: 5,
        webhookDeliveriesPerDay: 5,
        apiRateLimitPerMin: 10,
        mcpRateLimitPerMin: 5,
        auditLogRetentionDays: 30,
      },
      entitlements: {
        hideCredifyBranding: false,
        customEmail: false,
        sso: false,
        walletPasses: true,
        lms: false,
        mcp: true,
      },
      overage: { mode: "hard_block" },
    },
    pro: {
      label: "Pro",
      summary: "Pro tier",
      visibility: "public",
      sortOrder: 10,
      prices: {
        monthly: { stripePriceId: "price_pro_m", priceLabel: "$49 / mo", interval: "month" },
      },
      quotas: {
        monthlyIssued: 5_000,
        annualIssued: null,
        activeHosted: 50_000,
        testCredentialsMonthly: 500,
        maxBatchSize: 500,
        maxConcurrentBatches: 5,
        rerendersPerDay: 200,
        dsarExportsPerDay: 10,
        designs: 50,
        achievements: 50,
        workspaces: 10,
        members: 25,
        customDomains: 5,
        apiKeys: 50,
        webhooks: 25,
        lmsRegistrations: 10,
        lmsCourseRules: 100,
        signingKeys: 20,
        stagedRosters: 20,
        storageMb: 500,
        emailsPerDay: 2_000,
        webhookDeliveriesPerDay: 10_000,
        apiRateLimitPerMin: 600,
        mcpRateLimitPerMin: 300,
        auditLogRetentionDays: 365,
      },
      entitlements: {
        hideCredifyBranding: true,
        customEmail: true,
        sso: true,
        walletPasses: true,
        lms: true,
        mcp: true,
      },
      overage: { mode: "hard_block" },
    },
    starter: {
      label: "Starter",
      summary: "Lower paid tier for downgrade testing",
      visibility: "public",
      sortOrder: 5,
      prices: {
        monthly: {
          stripePriceId: "price_f035_starter_mo",
          priceLabel: "$19 / mo",
          interval: "month",
        },
      },
      quotas: {
        monthlyIssued: 500,
        designs: 2,
        customDomains: 0,
      },
      overage: { mode: "hard_block" },
    },
  },
};

describe("F035 Universal Quotas, Storage Accounting & Maintenance Cleanup", () => {
  const originalEnv = { ...process.env };
  const orgId = "org_0196f8a2b3c47abc8def012345";

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      BILLING_ENABLED: "true",
      BILLING_PLANS_JSON: JSON.stringify(F035_CATALOG),
      BILLING_PLANS_FILE: "",
      STRIPE_SECRET_KEY: "stripe-test-secret",
      STRIPE_WEBHOOK_SECRET: "stripe-test-webhook",
    };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("enforces Layer-1 vs Layer-2 precedence (402 vs 429) and self-hosted safety ceilings (AC-1, AC-2)", async () => {
    const baseOrg = {
      id: orgId,
      name: "Acme",
      planKey: "free",
      billingInterval: null,
      hasHadSubscription: false,
      trialEndsAt: null,
      planOverridesJson: null,
      quotaGraceAlertedAt: null,
      extraCredits: 0,
      periodCredentialsIssued: 0,
      annualCredentialsIssued: 0,
      periodTestCredentialsIssued: 0,
      testPeriodStart: new Date(),
      storageUsedBytes: 0n,
      annualPeriodStart: new Date(),
      annualPeriodEnd: new Date(Date.now() + 365 * 86_400_000),
      activeDesignsCount: 0,
      billingPeriodStart: new Date(),
      billingPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    };

    const prismaMock = {
      $transaction: vi.fn(),
      achievement: { count: vi.fn().mockResolvedValue(3) },
      apiKey: { count: vi.fn().mockResolvedValue(2) },
      webhookEndpoint: { count: vi.fn().mockResolvedValue(1) },
      organizationKey: { count: vi.fn().mockResolvedValue(5) },
      rosterPreflight: { count: vi.fn().mockResolvedValue(2) },
      issuanceBatch: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([]),
      },
      issuedCredential: { count: vi.fn().mockResolvedValue(0) },
      customDomain: { count: vi.fn().mockResolvedValue(0) },
      lmsRegistration: { count: vi.fn().mockResolvedValue(0) },
      lmsCourseRule: { count: vi.fn().mockResolvedValue(2) },
    };
    const orgRepo = {
      findBillingById: vi.fn().mockResolvedValue(baseOrg),
      findActiveOwnerEmails: vi.fn().mockResolvedValue([]),
    };
    const metricsService = { recordQuotaRejection: vi.fn() };
    const rateLimiter = {
      consume: vi.fn().mockResolvedValue({
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 45,
        resetAtUnix: Math.ceil(Date.now() / 1000) + 45,
        currentCount: 11,
      }),
      getCurrentCount: vi.fn().mockResolvedValue(0),
    };

    const providerManager = new BillingProviderManager(
      new UnlimitedSelfHostProvider(),
      new StripeMeteredProvider(),
    );
    const billingService = new BillingService(
      prismaMock as never,
      providerManager,
      orgRepo as never,
      { countActiveInOrg: vi.fn().mockResolvedValue(1) } as never,
      { countActiveByOrganization: vi.fn().mockResolvedValue(1) } as never,
      { countPendingUnexpiredByOrganization: vi.fn().mockResolvedValue(0) } as never,
      {} as never,
      undefined,
      metricsService as never,
      undefined,
      { countActiveInOrg: vi.fn().mockResolvedValue(0) } as never,
      undefined,
      rateLimiter as never,
    );

    // Commercial achievement limit -> 402 PLAN_LIMIT_EXCEEDED
    await expect(billingService.assertPlanLimit(orgId, "achievements", 1)).rejects.toBeInstanceOf(
      PlanLimitExceededException,
    );
    expect(metricsService.recordQuotaRejection).toHaveBeenCalledWith(
      "PLAN_LIMIT_EXCEEDED",
      "achievements",
    );

    // Pure safety signingKeys limit -> 429 SAFETY_LIMIT_EXCEEDED
    await expect(billingService.assertPlanLimit(orgId, "signingKeys", 1)).rejects.toBeInstanceOf(
      SafetyLimitExceededException,
    );

    // Safety stagedRosters limit -> 429 SAFETY_LIMIT_EXCEEDED
    await expect(billingService.assertPlanLimit(orgId, "stagedRosters", 1)).rejects.toBeInstanceOf(
      SafetyLimitExceededException,
    );

    // Dual-layer apiKeys: plan cap (2) defined in billing-plans.json -> 402 PLAN_LIMIT_EXCEEDED
    await expect(billingService.assertPlanLimit(orgId, "apiKeys", 1)).rejects.toBeInstanceOf(
      PlanLimitExceededException,
    );

    // When commercial limit is null/omitted in Cloud, Layer-2 SAFETY_MAX_API_KEYS enforces 429 SAFETY_LIMIT_EXCEEDED
    process.env.SAFETY_MAX_API_KEYS = "1";
    orgRepo.findBillingById.mockResolvedValueOnce({
      ...baseOrg,
      planOverridesJson: { quotas: { apiKeys: null } },
    });
    await expect(billingService.assertPlanLimit(orgId, "apiKeys", 1)).rejects.toBeInstanceOf(
      SafetyLimitExceededException,
    );

    // Self-hosted mode (BILLING_ENABLED=false): commercial achievements unlimited, but SAFETY_MAX_API_KEYS=1 still enforced (AC-2)
    process.env.BILLING_ENABLED = "false";
    await expect(billingService.assertPlanLimit(orgId, "achievements", 1)).resolves.toBeUndefined();
    await expect(billingService.assertPlanLimit(orgId, "apiKeys", 1)).rejects.toBeInstanceOf(
      SafetyLimitExceededException,
    );

    // Rate limit exhaustion records credify_quota_rejections_total
    const rlRes = await billingService.consumeOrgRateLimit(orgId, "apiRateLimitPerMin", 1);
    expect(rlRes.allowed).toBe(false);
    expect(metricsService.recordQuotaRejection).toHaveBeenCalledWith(
      "RATE_LIMIT_EXCEEDED",
      "apiRateLimitPerMin",
    );
  });

  it("enforces rolling 30d testCredentialsMonthly quota with automatic window rollover (AC-4)", async () => {
    const expiredWindow = new Date(Date.now() - 31 * 86_400_000);
    const activeWindowOrg = {
      id: orgId,
      name: "Acme",
      planKey: "free",
      billingInterval: null,
      hasHadSubscription: false,
      trialEndsAt: null,
      planOverridesJson: null,
      quotaGraceAlertedAt: null,
      extraCredits: 0,
      periodCredentialsIssued: 0,
      annualCredentialsIssued: 0,
      periodTestCredentialsIssued: 5,
      testPeriodStart: new Date(),
      storageUsedBytes: 0n,
      activeDesignsCount: 0,
      billingPeriodStart: new Date(),
      billingPeriodEnd: new Date(Date.now() + 86_400_000),
      annualPeriodStart: new Date(),
      annualPeriodEnd: new Date(Date.now() + 365 * 86_400_000),
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    };
    const expiredWindowOrg = {
      ...activeWindowOrg,
      testPeriodStart: expiredWindow,
    };
    const tx = {
      organization: {
        findFirst: vi.fn().mockResolvedValue({ id: orgId }),
        update: vi
          .fn()
          .mockResolvedValueOnce(activeWindowOrg)
          .mockResolvedValueOnce(expiredWindowOrg)
          .mockResolvedValueOnce({ id: orgId }),
      },
    };

    const providerManager = new BillingProviderManager(
      new UnlimitedSelfHostProvider(),
      new StripeMeteredProvider(),
    );
    const billingService = new BillingService(
      {} as never,
      providerManager,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    // At 5/5 in active window -> 402 PLAN_LIMIT_EXCEEDED (plan defines testCredentialsMonthly: 5)
    await expect(
      billingService.reserveTestCredentialsQuota(tx as never, orgId, 1),
    ).rejects.toBeInstanceOf(PlanLimitExceededException);

    // After 31d rollover -> resets periodTestCredentialsIssued to count (1) and updates testPeriodStart
    await expect(
      billingService.reserveTestCredentialsQuota(tx as never, orgId, 1),
    ).resolves.toBeUndefined();
    expect(tx.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: orgId },
        data: expect.objectContaining({ periodTestCredentialsIssued: 1 }),
      }),
    );
  });

  it("tracks OrgStorageAccountingService uploads, deletes, and zero-raw-SQL drift reconciliation (AC-5)", async () => {
    const statRows = new Map<
      string,
      { organizationId: string; sizeBytes: bigint; category: string }
    >();
    let orgBytes = 0n;

    const prismaMock = {
      $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(prismaMock)),
      organization: {
        findFirst: vi.fn(async () => ({ id: orgId, storageUsedBytes: orgBytes })),
        findMany: vi.fn(async () => [
          { id: orgId, storageUsedBytes: orgBytes },
          { id: "org_orphan_drift", storageUsedBytes: 999n },
        ]),
        update: vi.fn(
          async (args: {
            where: { id: string };
            data: {
              storageUsedBytes: bigint | { increment?: bigint; decrement?: bigint };
            };
          }) => {
            const val = args.data.storageUsedBytes;
            if (args.where.id === orgId) {
              if (typeof val === "bigint") {
                orgBytes = val;
              } else if (typeof val?.increment === "bigint") {
                orgBytes += val.increment;
              } else if (typeof val?.decrement === "bigint") {
                orgBytes -= val.decrement;
              }
            }
            return { id: args.where.id, storageUsedBytes: args.where.id === orgId ? orgBytes : 0n };
          },
        ),
      },
      storageObjectStat: {
        findMany: vi.fn(async () =>
          Array.from(statRows.entries()).map(([storageKey, row]) => ({
            storageKey,
            sizeBytes: row.sizeBytes,
          })),
        ),
        findUnique: vi.fn(
          async ({ where }: { where: { storageKey: string } }) =>
            statRows.get(where.storageKey) ?? null,
        ),
        upsert: vi.fn(
          async ({
            where,
            create,
          }: {
            where: { storageKey: string };
            create: { organizationId: string; sizeBytes: bigint; category: string };
          }) => {
            statRows.set(where.storageKey, {
              organizationId: create.organizationId,
              sizeBytes: create.sizeBytes,
              category: create.category,
            });
            return { storageKey: where.storageKey };
          },
        ),
        delete: vi.fn(async ({ where }: { where: { storageKey: string } }) => {
          statRows.delete(where.storageKey);
          return { storageKey: where.storageKey };
        }),
        groupBy: vi.fn(async () => [
          {
            organizationId: orgId,
            _sum: {
              sizeBytes: Array.from(statRows.values()).reduce((sum, r) => sum + r.sizeBytes, 0n),
            },
          },
        ]),
      },
    };

    const storageService = {
      upload: vi.fn(
        async ({ key, body, contentType }: { key: string; body: Buffer; contentType: string }) => ({
          key,
          sizeBytes: body.byteLength,
          contentType,
        }),
      ),
      delete: vi.fn(async () => undefined),
    };
    const quotaPort = {
      assertStorageQuota: vi.fn(async () => undefined),
    };

    const accounting = new OrgStorageAccountingService(
      storageService as never,
      prismaMock as never,
      quotaPort,
    );

    // Parallel uploads use atomic increment without lost updates (Blocker #1)
    await Promise.all([
      accounting.uploadForOrg({
        organizationId: orgId,
        category: "org_logo",
        key: `public/orgs/${orgId}/logo.png`,
        body: Buffer.alloc(4096),
        contentType: "image/png",
      }),
      accounting.uploadForOrg({
        organizationId: orgId,
        category: "artifact",
        key: `credentials/${orgId}/crd_1/r1/certificate.pdf`,
        body: Buffer.alloc(2048),
        contentType: "application/pdf",
      }),
      accounting.uploadForOrg({
        organizationId: orgId,
        category: "artifact",
        key: `credentials/${orgId}/crd_1/r1/badge.png`,
        body: Buffer.alloc(1024),
        contentType: "image/png",
      }),
    ]);
    expect(quotaPort.assertStorageQuota).toHaveBeenCalledWith(orgId, 4096);
    expect(orgBytes).toBe(7168n);

    // Introduce artificial drift and verify reconcileAllOrganizations repairs BOTH drifted org AND zero-object orphan org
    orgBytes = 123n;
    const reconciled = await accounting.reconcileAllOrganizations(false);
    expect(reconciled).toBe(2);
    expect(orgBytes).toBe(7168n);
    expect(prismaMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "org_orphan_drift" },
        data: { storageUsedBytes: 0n },
      }),
    );

    await accounting.deleteForOrg(orgId, `public/orgs/${orgId}/logo.png`);
    expect(orgBytes).toBe(3072n);
  });

  it("prunes expired isTest=true credentials + all 6 artifacts while never touching isTest=false (AC-4, AC-5)", async () => {
    const deleteForOrg = vi.fn().mockResolvedValue(undefined);
    const reconcileAllOrganizations = vi.fn().mockResolvedValue(1);

    const oldTestCred = {
      id: "crd_test_old",
      organizationId: orgId,
      certificatePdfKey: "private/cert.pdf",
      certificatePngKey: "private/cert.png",
      certificateSvgKey: "private/cert.svg",
      badgePngKey: "private/badge.png",
      badgeSvgKey: "private/badge.svg",
      ogImageKey: "private/og.png",
    };

    const emptyModel = () => ({
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    });

    const prismaMock = {
      refreshToken: emptyModel(),
      passwordResetToken: emptyModel(),
      idempotencyRecord: emptyModel(),
      learnerMagicLinkToken: emptyModel(),
      mcpOAuthAuthorizationCode: emptyModel(),
      obv3OAuthAuthorizationCode: emptyModel(),
      obv3OAuthToken: emptyModel(),
      rosterPreflight: emptyModel(),
      webhookDelivery: emptyModel(),
      auditLog: emptyModel(),
      organization: {
        findMany: vi.fn().mockResolvedValue([{ id: orgId }]),
      },
      issuedCredential: {
        findMany: vi.fn().mockResolvedValueOnce([oldTestCred]).mockResolvedValueOnce([]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    const cleanupService = new MaintenanceCleanupService(
      prismaMock as never,
      {
        countTerminalOlderThan: vi.fn().mockResolvedValue(0),
        deleteTerminalOlderThanBatch: vi.fn().mockResolvedValue(0),
      } as never,
      { delete: vi.fn() } as never,
      {
        countExpiredExports: vi.fn().mockResolvedValue(0),
        findExpiredExports: vi.fn().mockResolvedValue([]),
        clearExportStorageKeys: vi.fn().mockResolvedValue(0),
      } as never,
      { deleteForOrg, reconcileAllOrganizations } as never,
      {
        isBillingEnabled: () => true,
        resolveEffectiveAuditLogRetentionDays: vi.fn().mockReturnValue(30),
      } as never,
    );

    const result = await cleanupService.runCleanup({ dryRun: false, batchSize: 50 });

    // Strictly queried with isTest: true
    expect(prismaMock.issuedCredential.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isTest: true }),
      }),
    );
    expect(prismaMock.issuedCredential.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["crd_test_old"] }, isTest: true },
    });
    expect(deleteForOrg).toHaveBeenCalledTimes(6);
    expect(result.testCredentialsPruned).toBe(1);
    expect(result.testArtifactsDeleted).toBe(6);
    expect(result.storageOrgsReconciled).toBe(1);
  });

  it("emits billing.downgraded_over_quota audit log and owner notice on subscription.updated downgrade (clearing stale trial) without deleting resources (AC-6)", async () => {
    const auditLogService = {
      record: vi.fn().mockResolvedValue(undefined),
      recordBestEffort: vi.fn().mockResolvedValue(undefined),
    };
    const emailService = {
      send: vi.fn().mockResolvedValue({ provider: "console", messageId: "m1" }),
    };

    const downgradedOrgRow = {
      id: orgId,
      name: "Acme",
      planKey: "pro",
      billingInterval: "month" as const,
      hasHadSubscription: true,
      // Active trial pointing at pro that gets cleared on subscription.updated!
      trialEndsAt: new Date(Date.now() + 7 * 86_400_000),
      planOverridesJson: { trialPlanKey: "pro" },
      quotaGraceAlertedAt: null,
      extraCredits: 0,
      periodCredentialsIssued: 0,
      annualCredentialsIssued: 0,
      periodTestCredentialsIssued: 0,
      testPeriodStart: null,
      storageUsedBytes: 0n,
      annualPeriodStart: null,
      annualPeriodEnd: null,
      activeDesignsCount: 5, // > free limit of 2!
      billingPeriodStart: null,
      billingPeriodEnd: null,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
    };

    const orgRepo = {
      findBillingById: vi.fn().mockResolvedValue({
        ...downgradedOrgRow,
        planKey: "free",
        trialEndsAt: null,
        planOverridesJson: null,
      }),
      findActiveOwnerEmails: vi
        .fn()
        .mockResolvedValue([{ email: "owner@acme.test", name: "Ada Owner" }]),
    };

    const prismaMock = {
      $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(prismaMock)),
      billingWebhookEvent: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({ id: "bwe_1" }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      organization: {
        findFirst: vi.fn().mockResolvedValue(downgradedOrgRow),
        update: vi.fn().mockResolvedValue(downgradedOrgRow),
      },
      workspace: { count: vi.fn().mockResolvedValue(1) },
      orgMember: { count: vi.fn().mockResolvedValue(1) },
      orgInvite: { count: vi.fn().mockResolvedValue(0) },
      achievement: { count: vi.fn().mockResolvedValue(1) },
      apiKey: { count: vi.fn().mockResolvedValue(1) },
      webhookEndpoint: { count: vi.fn().mockResolvedValue(0) },
      organizationKey: { count: vi.fn().mockResolvedValue(1) },
      rosterPreflight: { count: vi.fn().mockResolvedValue(0) },
      issuanceBatch: {
        count: vi.fn().mockResolvedValue(0),
        findMany: vi.fn().mockResolvedValue([]),
      },
      issuedCredential: { count: vi.fn().mockResolvedValue(0) },
      customDomain: { count: vi.fn().mockResolvedValue(2) }, // > starter limit of 0!
      lmsRegistration: { count: vi.fn().mockResolvedValue(0) },
      lmsCourseRule: { count: vi.fn().mockResolvedValue(0) },
    };

    const webhookEventRepo = {
      findByStripeEventId: vi.fn().mockResolvedValue(null),
      ensureEventExists: vi.fn().mockResolvedValue(undefined),
      markFailed: vi.fn().mockResolvedValue(undefined),
    };

    const stripeProvider = new StripeMeteredProvider();
    vi.spyOn(stripeProvider, "constructWebhookEvent").mockReturnValue({
      id: "evt_f035_upsert_downgrade",
      type: "customer.subscription.updated",
      dataObject: {
        id: "sub_1",
        customer: "cus_1",
        status: "active",
        metadata: { organizationId: orgId },
        items: {
          data: [{ price: { id: "price_f035_starter_mo" } }],
        },
      },
    });

    const providerManager = new BillingProviderManager(
      new UnlimitedSelfHostProvider(),
      stripeProvider,
    );
    const billingService = new BillingService(
      prismaMock as never,
      providerManager,
      orgRepo as never,
      { countActiveInOrg: vi.fn().mockResolvedValue(1) } as never,
      { countActiveByOrganization: vi.fn().mockResolvedValue(1) } as never,
      { countPendingUnexpiredByOrganization: vi.fn().mockResolvedValue(0) } as never,
      webhookEventRepo as never,
      undefined,
      undefined,
      auditLogService as never,
      { countActiveInOrg: vi.fn().mockResolvedValue(2) } as never,
      emailService as never,
    );

    // Keep trialEndsAt + planOverridesJson.trialPlanKey ("pro") intact on input org:
    // proves handleSubscriptionUpsertTx clears stale trial fields BEFORE evaluating starter downgrade limits!
    const webhookRes = await billingService.handleStripeWebhook(Buffer.from("{}"), "sig_test");
    expect(webhookRes.httpStatus).toBe(200);

    // Verify orgMember count filters out soft-deleted users (Warning #2)
    expect(prismaMock.orgMember.count).toHaveBeenCalledWith({
      where: { organizationId: orgId, user: { deletedAt: null } },
    });

    // Verify audit log + owner email notice dispatched
    expect(auditLogService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: orgId,
        action: AUDIT_ACTIONS.BILLING_DOWNGRADED_OVER_QUOTA,
        metadata: expect.objectContaining({
          overQuotaMetrics: expect.arrayContaining(["designs", "customDomains"]),
        }),
      }),
      expect.anything(),
    );
    expect(emailService.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "owner@acme.test",
        subject: expect.stringContaining(
          'Plan changed to "starter" — existing resources preserved',
        ),
        text: expect.stringContaining("designs, customDomains"),
      }),
    );

    const summary = await billingService.getBillingSummary(orgId);
    expect(summary.overQuotaMetrics).toEqual(expect.arrayContaining(["designs", "customDomains"]));
  });

  it("emits top-level JSON errorCode and httpStatus through CredifyLoggerService on quota and safety rejections", () => {
    const stdoutLines: string[] = [];
    const credifyLogger = createCredifyLogger("credify-backend", {
      format: "json",
      level: "warn",
      stdout: { write: (chunk) => stdoutLines.push(chunk) },
      stderr: { write: () => {} },
    });
    const metricsService = { recordQuotaRejection: vi.fn() };
    const billingService = new BillingService(
      {} as never,
      new BillingProviderManager(new UnlimitedSelfHostProvider(), undefined as never),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      metricsService as never,
    );

    Logger.overrideLogger(credifyLogger);
    try {
      billingService.recordQuotaRejection(
        "PLAN_LIMIT_EXCEEDED",
        "monthlyIssued",
        402,
        "org_0196f8a2b3c47abc8def012345",
      );
      billingService.recordQuotaRejection(
        "SAFETY_LIMIT_EXCEEDED",
        "maxBatchSize",
        429,
        "org_0196f8a2b3c47abc8def012345",
      );
      billingService.recordQuotaRejection(
        "RATE_LIMIT_EXCEEDED",
        "apiRateLimitPerMin",
        429,
        "org_0196f8a2b3c47abc8def012345",
        "usr_0196f8a2b3c47abc8def012345",
      );
    } finally {
      Logger.overrideLogger(new Logger());
    }

    expect(stdoutLines).toHaveLength(3);
    const planLog = JSON.parse(stdoutLines[0]!) as Record<string, unknown>;
    expect(planLog).toMatchObject({
      severity: "WARNING",
      service: "credify-backend",
      errorCode: "PLAN_LIMIT_EXCEEDED",
      httpStatus: 402,
      meta: {
        event: "quota.rejected",
        errorCode: "PLAN_LIMIT_EXCEEDED",
        metric: "monthlyIssued",
        httpStatus: 402,
        organizationId: "org_0196f8a2b3c47abc8def012345",
      },
    });
    const safetyLog = JSON.parse(stdoutLines[1]!) as Record<string, unknown>;
    expect(safetyLog).toMatchObject({
      severity: "WARNING",
      service: "credify-backend",
      errorCode: "SAFETY_LIMIT_EXCEEDED",
      httpStatus: 429,
      meta: {
        event: "quota.rejected",
        errorCode: "SAFETY_LIMIT_EXCEEDED",
        metric: "maxBatchSize",
        httpStatus: 429,
        organizationId: "org_0196f8a2b3c47abc8def012345",
      },
    });
    const rateLog = JSON.parse(stdoutLines[2]!) as Record<string, unknown>;
    expect(rateLog).toMatchObject({
      severity: "WARNING",
      service: "credify-backend",
      errorCode: "RATE_LIMIT_EXCEEDED",
      httpStatus: 429,
      meta: {
        event: "quota.rejected",
        errorCode: "RATE_LIMIT_EXCEEDED",
        metric: "apiRateLimitPerMin",
        httpStatus: 429,
        organizationId: "org_0196f8a2b3c47abc8def012345",
        userId: "usr_0196f8a2b3c47abc8def012345",
      },
    });
  });
});
