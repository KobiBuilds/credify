"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  CreditCard,
  ExternalLink,
  Lock,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  EmptyState,
  createBillingCheckout,
  createBillingPortal,
  createCreditPackCheckout,
  useOrgBilling,
  useToast,
  useVariables,
  type BillingInterval,
  type BillingPlanCatalogItemDto,
  type BillingPlanPriceDto,
  type CloudEntitlementKey,
  type PlanQuotaKey,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";
import {
  safeNavigateExternal,
  safeOpenExternal,
  sanitizeExternalUrl,
} from "../../../lib/navigation";

type BillingTabKey = "overview" | "plans" | "credits";

interface QuotaMetricMeta {
  key: PlanQuotaKey;
  label: string;
  helper?: string;
  unit?: string;
  isPolicyLimitOnly?: boolean;
}

const ISSUANCE_HOSTING_METRICS: ReadonlyArray<QuotaMetricMeta> = [
  {
    key: "activeHosted",
    label: "Active Hosted Credentials",
    helper: "Revoked, expired, and test credentials never count toward your active quota.",
  },
  { key: "monthlyIssued", label: "Monthly Issuance" },
  { key: "annualIssued", label: "Annual Issuance" },
  { key: "storageMb", label: "Storage Used", unit: "MB" },
];

const WORKSPACE_CAPACITY_METRICS: ReadonlyArray<QuotaMetricMeta> = [
  { key: "designs", label: "Active Designs" },
  { key: "achievements", label: "Active Achievements" },
  { key: "workspaces", label: "Active Workspaces" },
  { key: "members", label: "Members & Pending Invites" },
  { key: "customDomains", label: "Custom Domains" },
];

const PRIMARY_COMMERCIAL_METRICS: ReadonlyArray<QuotaMetricMeta> = [
  ...ISSUANCE_HOSTING_METRICS,
  ...WORKSPACE_CAPACITY_METRICS,
];

const SECONDARY_SAFETY_METRICS: ReadonlyArray<QuotaMetricMeta> = [
  { key: "testCredentialsMonthly", label: "Test Credentials (Rolling 30d)" },
  { key: "maxBatchSize", label: "Max Batch Size", unit: "rows", isPolicyLimitOnly: true },
  { key: "maxConcurrentBatches", label: "Concurrent Batches" },
  { key: "apiKeys", label: "Active API Keys" },
  { key: "webhooks", label: "Webhook Endpoints" },
  { key: "lmsRegistrations", label: "LMS Registrations" },
  { key: "lmsCourseRules", label: "LMS Course Rules" },
  { key: "signingKeys", label: "Active Signing Keys" },
  { key: "stagedRosters", label: "Staged Rosters" },
  { key: "emailsPerDay", label: "Emails Sent Today", unit: "/ day" },
  { key: "webhookDeliveriesPerDay", label: "Webhook Deliveries Today", unit: "/ day" },
  { key: "rerendersPerDay", label: "Re-renders Today", unit: "/ day" },
  { key: "dsarExportsPerDay", label: "DSAR Exports Today", unit: "/ day" },
  {
    key: "apiRateLimitPerMin",
    label: "B2B API Rate Limit",
    unit: "req/min",
    isPolicyLimitOnly: true,
  },
  { key: "mcpRateLimitPerMin", label: "MCP Rate Limit", unit: "req/min", isPolicyLimitOnly: true },
  {
    key: "auditLogRetentionDays",
    label: "Audit Log Retention",
    unit: "days",
    isPolicyLimitOnly: true,
  },
];

const CLOUD_ENTITLEMENT_ITEMS: ReadonlyArray<{ key: CloudEntitlementKey; label: string }> = [
  { key: "hideCredifyBranding", label: "Remove Credify Branding" },
  { key: "customEmail", label: "Custom Email / SMTP / SES" },
  { key: "walletPasses", label: "Apple & Google Wallets" },
  { key: "lms", label: "LMS / LTI 1.3" },
  { key: "mcp", label: "MCP / AI Agents" },
];

const METRIC_LABEL_BY_KEY: ReadonlyMap<string, string> = new Map(
  [...PRIMARY_COMMERCIAL_METRICS, ...SECONDARY_SAFETY_METRICS].map((m) => [m.key, m.label]),
);

function formatStorageMb(mb: number): string {
  if (mb >= 1024 && mb % 1024 === 0) {
    return `${(mb / 1024).toLocaleString()} GB`;
  }
  return `${mb.toLocaleString()} MB`;
}

function formatMetricValue(value: number, unit?: string): string {
  if (unit === "MB") {
    return formatStorageMb(value);
  }
  const formatted = value.toLocaleString();
  return unit ? `${formatted} ${unit}` : formatted;
}

function formatPlanQuotaNumber(value: number | null, unit?: string): string {
  if (value === null) {
    return "Unlimited";
  }
  return formatMetricValue(value, unit);
}

function splitPriceLabel(label: string): { main: string; suffix: string | null } {
  const trimmed = label.trim();
  const match = /^([^/\s]+(?:\s+[^/\s]+)?)\s*(\/\s*.+)$/.exec(trimmed);
  if (match && match[1] && match[2]) {
    return { main: match[1].trim(), suffix: match[2].trim() };
  }
  return { main: trimmed, suffix: null };
}

function selectPriceForInterval(
  prices: BillingPlanPriceDto[],
  interval: BillingInterval,
): BillingPlanPriceDto | null {
  if (prices.length === 0) return null;
  return prices.find((p) => p.interval === interval) ?? prices[0] ?? null;
}

function computeTrialDaysRemaining(trialEndsAt: string | null): number | null {
  if (!trialEndsAt) return null;
  const endMs = Date.parse(trialEndsAt);
  if (!Number.isFinite(endMs) || endMs <= Date.now()) {
    return null;
  }
  return Math.max(1, Math.ceil((endMs - Date.now()) / (24 * 60 * 60 * 1000)));
}

function parseRequestedTab(raw: string | null): BillingTabKey {
  if (raw === "plans") return "plans";
  if (raw === "credits") return "credits";
  return "overview";
}

function BillingPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiBaseUrl, billingEnabled: runtimeBillingEnabled } = useVariables();
  const { toast } = useToast();
  const { activeOrg } = useTenant();

  const isOrgAdmin = activeOrg.role === "OWNER" || activeOrg.role === "ADMIN";
  const { data: summary, isLoading, error, mutate } = useOrgBilling(activeOrg.id, isOrgAdmin);

  const requestedTab = parseRequestedTab(searchParams.get("tab"));
  const [activeTab, setActiveTab] = useState<BillingTabKey>(requestedTab);
  const [selectedInterval, setSelectedInterval] = useState<BillingInterval | null>(null);
  const [busyPlanKey, setBusyPlanKey] = useState<string | null>(null);
  const [busyCreditPackKey, setBusyCreditPackKey] = useState<string | null>(null);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [showTechnicalLimits, setShowTechnicalLimits] = useState(false);

  const checkoutBanner = searchParams.get("checkout");
  const portalBanner = searchParams.get("portal");

  useEffect(() => {
    setActiveTab(requestedTab);
  }, [requestedTab]);

  useEffect(() => {
    if (portalBanner === "updated" || checkoutBanner === "success") {
      void mutate();
    }
  }, [portalBanner, checkoutBanner, mutate]);

  const availablePlans = useMemo(
    () => [...(summary?.availablePlans ?? [])].sort((a, b) => a.sortOrder - b.sortOrder),
    [summary?.availablePlans],
  );
  const availableCreditPacks = useMemo(
    () => [...(summary?.availableCreditPacks ?? [])].sort((a, b) => a.sortOrder - b.sortOrder),
    [summary?.availableCreditPacks],
  );

  const hasMonthlyPrices = useMemo(
    () => availablePlans.some((p) => p.prices.some((pr) => pr.interval === "month")),
    [availablePlans],
  );
  const hasAnnualPrices = useMemo(
    () => availablePlans.some((p) => p.prices.some((pr) => pr.interval === "year")),
    [availablePlans],
  );
  const showIntervalToggle = hasMonthlyPrices && hasAnnualPrices;
  const activeInterval: BillingInterval =
    selectedInterval ??
    summary?.billingInterval ??
    (hasMonthlyPrices ? "month" : hasAnnualPrices ? "year" : "month");

  const displayPlans = useMemo(
    () =>
      availablePlans.filter(
        (plan) => plan.visibility === "contact_sales" || plan.prices.length > 0,
      ),
    [availablePlans],
  );
  const selfServePlans = useMemo(
    () =>
      displayPlans.filter((plan) => plan.visibility !== "contact_sales" && plan.prices.length > 0),
    [displayPlans],
  );
  const contactSalesPlans = useMemo(
    () => displayPlans.filter((plan) => plan.visibility === "contact_sales"),
    [displayPlans],
  );

  const currentPlanSortOrder = useMemo(() => {
    if (!summary) return -1;
    const match = availablePlans.find((p) => p.key === summary.planKey);
    return match ? match.sortOrder : -1;
  }, [availablePlans, summary]);

  // Catalog-driven entitlement grouping (Law #3: zero hardcoded tier rules)
  const { sharedPaidEntitlements, perCardEntitlements } = useMemo(() => {
    if (selfServePlans.length <= 1) {
      return {
        sharedPaidEntitlements: [] as ReadonlyArray<{ key: CloudEntitlementKey; label: string }>,
        perCardEntitlements: CLOUD_ENTITLEMENT_ITEMS,
      };
    }
    const shared: Array<{ key: CloudEntitlementKey; label: string }> = [];
    const varying: Array<{ key: CloudEntitlementKey; label: string }> = [];
    for (const item of CLOUD_ENTITLEMENT_ITEMS) {
      const enabledOnAll = selfServePlans.every((plan) => Boolean(plan.entitlements?.[item.key]));
      if (enabledOnAll) {
        shared.push(item);
      } else {
        varying.push(item);
      }
    }
    return { sharedPaidEntitlements: shared, perCardEntitlements: varying };
  }, [selfServePlans]);

  if (!isOrgAdmin) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Billing & Usage</h1>
          <p className="mt-1 text-sm text-muted">
            Organization quota usage and subscription management.
          </p>
        </div>
        <EmptyState
          icon={<Lock className="h-6 w-6" aria-hidden="true" />}
          title="Administrator access required"
          description="Only organization Owners and Admins can view billing and usage details."
        />
      </div>
    );
  }

  const isMeteredBilling = Boolean(
    runtimeBillingEnabled && summary?.billingEnabled && summary.mode === "cloud",
  );
  const trialDaysRemaining = computeTrialDaysRemaining(summary?.trialEndsAt ?? null);

  const showPlansTab = isMeteredBilling && displayPlans.length > 0;
  const showCreditsTab = isMeteredBilling && availableCreditPacks.length > 0;
  const showTabBar = showPlansTab || showCreditsTab;
  const effectiveTab: BillingTabKey =
    (activeTab === "plans" && !showPlansTab) || (activeTab === "credits" && !showCreditsTab)
      ? "overview"
      : activeTab;

  const overQuotaMetrics = summary?.overQuotaMetrics ?? [];
  const overQuotaSet = new Set(overQuotaMetrics);

  function filterGroupMetrics(group: ReadonlyArray<QuotaMetricMeta>): QuotaMetricMeta[] {
    if (!summary || !isMeteredBilling) {
      return [...group];
    }
    const issuanceKeys = new Set<PlanQuotaKey>(["activeHosted", "monthlyIssued", "annualIssued"]);
    const hasCappedIssuanceAxis = Array.from(issuanceKeys).some((k) => {
      const lim = summary.quotas[k];
      return lim !== null && lim !== undefined;
    });
    const filtered = group.filter(({ key }) => {
      const limit = summary.quotas[key];
      const used = summary.usage[key] ?? 0;
      if (
        issuanceKeys.has(key) &&
        hasCappedIssuanceAxis &&
        limit === null &&
        !overQuotaSet.has(key)
      ) {
        return false;
      }
      return (limit !== null && limit !== undefined) || used > 0 || overQuotaSet.has(key);
    });
    return filtered.length > 0 ? filtered : [...group];
  }

  function handleSelectTab(next: BillingTabKey) {
    setActiveTab(next);
    const params = new URLSearchParams(searchParams.toString());
    if (next === "overview") {
      params.delete("tab");
    } else {
      params.set("tab", next);
    }
    const query = params.toString();
    router.replace(query ? `/billing?${query}` : "/billing", { scroll: false });
  }

  async function handlePlanAction(plan: BillingPlanCatalogItemDto, price: BillingPlanPriceDto) {
    setBusyPlanKey(plan.key);
    try {
      if (summary?.hasActiveSubscription) {
        const res = await createBillingPortal(
          activeOrg.id,
          {
            returnPath: "/billing?tab=plans",
            planKey: plan.key,
            priceKey: price.key,
            afterCompletionPath: "/billing?portal=updated",
          },
          apiBaseUrl,
        );
        if (!safeNavigateExternal(res.portalUrl)) {
          toast({
            title: "Billing portal unavailable",
            description: "Received an invalid billing portal redirect URL.",
            variant: "error",
          });
        }
        return;
      }

      const res = await createBillingCheckout(
        activeOrg.id,
        {
          planKey: plan.key,
          priceKey: price.key,
          successPath: "/billing?checkout=success",
          cancelPath: "/billing?checkout=cancel",
        },
        apiBaseUrl,
      );
      if (!safeNavigateExternal(res.checkoutUrl)) {
        toast({
          title: "Checkout unavailable",
          description: "Received an invalid checkout redirect URL.",
          variant: "error",
        });
      }
    } catch (err) {
      toast({
        title: summary?.hasActiveSubscription ? "Unable to switch plan" : "Checkout unavailable",
        description:
          err instanceof ApiError
            ? err.message
            : "Unable to start billing session right now. Please try again.",
        variant: "error",
      });
    } finally {
      setBusyPlanKey(null);
    }
  }

  function handleContactSales(contactUrl: string | undefined) {
    const safeUrl = sanitizeExternalUrl(contactUrl, {
      allowRelativePaths: ["/"],
      allowLoopbackHttp: false,
    });
    if (!safeUrl) {
      toast({
        title: "Contact link unavailable",
        description: "No valid sales contact URL is configured for this plan.",
        variant: "error",
      });
      return;
    }
    if (safeUrl.startsWith("/")) {
      safeNavigateExternal(safeUrl, { allowRelativePaths: ["/"], allowLoopbackHttp: false });
      return;
    }
    safeOpenExternal(safeUrl, { allowLoopbackHttp: false });
  }

  async function handleCreditPackCheckout(creditPackKey: string) {
    setBusyCreditPackKey(creditPackKey);
    try {
      const res = await createCreditPackCheckout(
        activeOrg.id,
        {
          creditPackKey,
          successPath: "/billing?checkout=success",
          cancelPath: "/billing?checkout=cancel",
        },
        apiBaseUrl,
      );
      if (!safeNavigateExternal(res.checkoutUrl)) {
        toast({
          title: "Checkout unavailable",
          description: "Received an invalid checkout redirect URL.",
          variant: "error",
        });
      }
    } catch (err) {
      toast({
        title: "Checkout unavailable",
        description:
          err instanceof ApiError ? err.message : "Unable to start credit pack checkout.",
        variant: "error",
      });
    } finally {
      setBusyCreditPackKey(null);
    }
  }

  async function handleOpenPortal() {
    setOpeningPortal(true);
    try {
      const res = await createBillingPortal(activeOrg.id, { returnPath: "/billing" }, apiBaseUrl);
      if (!safeNavigateExternal(res.portalUrl)) {
        toast({
          title: "Billing portal unavailable",
          description: "Received an invalid billing portal redirect URL.",
          variant: "error",
        });
      }
    } catch (err) {
      toast({
        title: "Billing portal unavailable",
        description: err instanceof ApiError ? err.message : "Unable to open billing portal.",
        variant: "error",
      });
    } finally {
      setOpeningPortal(false);
    }
  }

  function renderCompactQuotaRows(metrics: ReadonlyArray<QuotaMetricMeta>) {
    if (!summary) return null;
    return (
      <div className="divide-y divide-border/70">
        {metrics.map(({ key, label, helper, unit }) => {
          const used = summary.usage[key] ?? 0;
          const limit = summary.quotas[key] ?? null;
          const isOver = overQuotaSet.has(key);
          const pct =
            limit !== null && limit > 0
              ? Math.min(100, Math.round((used / limit) * 100))
              : limit === 0 && used > 0
                ? 100
                : null;

          return (
            <div key={key} className="py-3.5 first:pt-0 last:pb-0 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-sm font-medium text-fg">{label}</span>
                  {isOver ? <Badge variant="danger">Over Quota</Badge> : null}
                </div>
                <div className="shrink-0 text-right text-sm tabular-nums">
                  <span className="font-semibold text-fg">{formatMetricValue(used, unit)}</span>
                  <span className="ml-1.5 text-xs text-muted">
                    {limit === null ? "Unlimited" : `/ ${formatMetricValue(limit, unit)}`}
                  </span>
                </div>
              </div>

              {pct !== null && (
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated"
                  role="progressbar"
                  aria-valuenow={used}
                  aria-valuemin={0}
                  aria-valuemax={limit ?? undefined}
                  aria-label={label}
                >
                  <div
                    className={`h-full rounded-full transition-all ${
                      pct >= 90 || isOver ? "bg-danger" : "bg-brand"
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              )}

              {helper ? <p className="text-xs text-muted">{helper}</p> : null}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Billing & Usage</h1>
          <p className="mt-1 text-sm text-muted">
            Live resource usage and plan management for <strong>{activeOrg.name}</strong>.
          </p>
        </div>

        {isMeteredBilling && summary?.hasBillingCustomer && (
          <Button variant="secondary" loading={openingPortal} onClick={handleOpenPortal}>
            <CreditCard className="h-4 w-4" aria-hidden="true" />
            <span>Manage Subscription</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>

      {checkoutBanner === "success" && (
        <div
          role="status"
          className="rounded-xl border border-success/40 bg-success/10 px-4 py-3 text-sm text-fg"
        >
          Checkout completed! Your organization plan limits and credits will refresh automatically
          via Stripe webhooks.
        </div>
      )}

      {portalBanner === "updated" && (
        <div
          role="status"
          className="rounded-xl border border-success/40 bg-success/10 px-4 py-3 text-sm text-fg"
        >
          Subscription updated! Your plan and quotas sync automatically via Stripe webhooks.
        </div>
      )}

      {checkoutBanner === "cancel" && (
        <div
          role="status"
          className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-fg"
        >
          Checkout was cancelled. Your current plan remains unchanged.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger"
        >
          {error.message}
        </div>
      )}

      {isLoading || !summary ? (
        <div className="space-y-4">
          <div className="h-36 animate-pulse rounded-2xl border border-border bg-surface p-6" />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="h-64 animate-pulse rounded-2xl border border-border bg-surface p-6" />
            <div className="h-64 animate-pulse rounded-2xl border border-border bg-surface p-6" />
          </div>
        </div>
      ) : (
        <>
          {/* Compact Plan Hero Card + 3-Metric Strip + Tab Bar */}
          {!isMeteredBilling ? (
            <div className="rounded-2xl border border-success/35 bg-success/10 p-6 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-success/15 text-success">
                  <ShieldCheck className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-lg font-semibold text-fg">Self-Hosted · Unlimited</h2>
                  <p className="mt-1 text-sm text-muted">
                    Full zero-fork feature parity is enabled with no plan limits, paywalls, or
                    issuance caps.
                  </p>
                </div>
              </div>
              <Badge variant="success">Self-Hosted · Unlimited</Badge>
            </div>
          ) : (
            <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-semibold text-fg">
                      {summary.planLabel || summary.planKey}
                    </h2>
                    {summary.billingInterval ? (
                      <Badge variant="neutral">
                        {summary.billingInterval === "year" ? "Annual" : "Monthly"}
                      </Badge>
                    ) : null}
                    {summary.isHiddenPlan ? <Badge variant="warning">Legacy Plan</Badge> : null}
                    {summary.meteredOverageEnabled ? (
                      <Badge variant="success">Burst Overage Protection Enabled</Badge>
                    ) : null}
                    {summary.overage.mode === "grace_buffer" && summary.overage.gracePercent ? (
                      <Badge variant="neutral">+{summary.overage.gracePercent}% Grace Buffer</Badge>
                    ) : null}
                  </div>
                  <p className="text-sm text-muted">
                    {summary.extraCredits > 0
                      ? `Includes ${summary.extraCredits.toLocaleString()} extra credential credits that roll over until used.`
                      : "Upgrade, switch intervals with automatic proration, or add rollover Credit Packs anytime."}
                  </p>
                </div>

                <div className="flex flex-col items-start sm:items-end gap-1 text-xs text-muted">
                  {summary.billingPeriodEnd ? (
                    <p>
                      Current period ends {new Date(summary.billingPeriodEnd).toLocaleDateString()}
                    </p>
                  ) : null}
                  {summary.annualPeriodEnd ? (
                    <p>
                      Annual window ends {new Date(summary.annualPeriodEnd).toLocaleDateString()}
                    </p>
                  ) : null}
                </div>
              </div>

              {/* Compact 3-Metric Strip */}
              <div className="grid grid-cols-1 gap-3 border-t border-border pt-4 sm:grid-cols-3">
                {(
                  [
                    { key: "monthlyIssued" as PlanQuotaKey, label: "Monthly Issuance" },
                    { key: "activeHosted" as PlanQuotaKey, label: "Active Hosted" },
                    { key: "storageMb" as PlanQuotaKey, label: "Storage", unit: "MB" },
                  ] as const
                ).map((item) => {
                  const used = summary.usage[item.key] ?? 0;
                  const limit = summary.quotas[item.key] ?? null;
                  const isOver = overQuotaSet.has(item.key);
                  const pct =
                    limit !== null && limit > 0
                      ? Math.min(100, Math.round((used / limit) * 100))
                      : 0;
                  return (
                    <div
                      key={item.key}
                      className="rounded-xl border border-border/80 bg-surface-elevated/40 px-3.5 py-2.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-muted">{item.label}</span>
                        <span className="font-semibold tabular-nums text-fg">
                          {formatMetricValue(used, "unit" in item ? item.unit : undefined)}{" "}
                          <span className="font-normal text-muted">
                            /{" "}
                            {limit === null
                              ? "Unlimited"
                              : formatMetricValue(limit, "unit" in item ? item.unit : undefined)}
                          </span>
                        </span>
                      </div>
                      {limit !== null && (
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
                          <div
                            className={`h-full rounded-full ${pct >= 90 || isOver ? "bg-danger" : "bg-brand"}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Section Tablist */}
              {showTabBar && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                  <div
                    role="tablist"
                    aria-label="Billing sections"
                    className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-border bg-bg p-1"
                  >
                    <button
                      type="button"
                      role="tab"
                      id="billing-tab-overview"
                      aria-selected={effectiveTab === "overview"}
                      aria-controls="billing-panel-overview"
                      onClick={() => handleSelectTab("overview")}
                      className={`min-h-[36px] sm:min-h-0 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        effectiveTab === "overview"
                          ? "bg-surface text-fg shadow-xs"
                          : "text-muted hover:text-fg"
                      }`}
                    >
                      Usage & Quotas
                    </button>
                    {showPlansTab && (
                      <button
                        type="button"
                        role="tab"
                        id="billing-tab-plans"
                        aria-selected={effectiveTab === "plans"}
                        aria-controls="billing-panel-plans"
                        onClick={() => handleSelectTab("plans")}
                        className={`min-h-[36px] sm:min-h-0 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                          effectiveTab === "plans"
                            ? "bg-surface text-fg shadow-xs"
                            : "text-muted hover:text-fg"
                        }`}
                      >
                        Plans & Pricing
                      </button>
                    )}
                    {showCreditsTab && (
                      <button
                        type="button"
                        role="tab"
                        id="billing-tab-credits"
                        aria-selected={effectiveTab === "credits"}
                        aria-controls="billing-panel-credits"
                        onClick={() => handleSelectTab("credits")}
                        className={`min-h-[36px] sm:min-h-0 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                          effectiveTab === "credits"
                            ? "bg-surface text-fg shadow-xs"
                            : "text-muted hover:text-fg"
                        }`}
                      >
                        Credit Packs
                      </button>
                    )}
                  </div>

                  {effectiveTab === "overview" && showPlansTab && (
                    <button
                      type="button"
                      onClick={() => handleSelectTab("plans")}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-brand hover:underline cursor-pointer"
                    >
                      <span>Compare plans</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Persistent Contextual Alerts */}
          {isMeteredBilling && summary.isHiddenPlan && (
            <div
              role="status"
              className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-fg flex items-start gap-2.5"
            >
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <div>
                <strong className="font-semibold">Legacy Plan:</strong> You are on a grandfathered
                plan ({summary.planLabel || summary.planKey}). Your current subscription continues
                renewing normally, or you can switch to any current plan in Plans & Pricing.
              </div>
            </div>
          )}

          {isMeteredBilling && trialDaysRemaining !== null && summary.trialEndsAt && (
            <div
              role="status"
              className="rounded-xl border border-brand/40 bg-brand/10 px-4 py-3 text-sm text-fg flex items-start gap-2.5"
            >
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
              <div>
                <strong className="font-semibold">
                  Trial Active ({trialDaysRemaining} day{trialDaysRemaining === 1 ? "" : "s"}{" "}
                  remaining):
                </strong>{" "}
                Your trial access runs through {new Date(summary.trialEndsAt).toLocaleDateString()}.
              </div>
            </div>
          )}

          {isMeteredBilling && summary.inGraceBuffer && (
            <div
              role="alert"
              className="rounded-xl border border-warning/50 bg-warning/15 px-4 py-3 text-sm text-fg flex items-start gap-2.5"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <div>
                <strong className="font-semibold">Grace Buffer Active:</strong> Issuance has
                exceeded your base plan quota and is using your {summary.overage.gracePercent ?? 0}%
                grace buffer. Upgrade your plan or purchase a Credit Pack to avoid reaching the hard
                ceiling.
              </div>
            </div>
          )}

          {overQuotaMetrics.length > 0 && (
            <div
              role="alert"
              className="rounded-xl border border-danger/45 bg-danger/10 px-4 py-3.5 text-sm text-fg flex items-start gap-3"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
              <div>
                <strong className="font-semibold">Over Quota — Read-Only for New Items:</strong>{" "}
                Your existing credentials, designs, and public verification links remain online.
                Creating new items in{" "}
                <span className="font-medium">
                  {overQuotaMetrics
                    .map((metric) => METRIC_LABEL_BY_KEY.get(metric) ?? metric)
                    .join(", ")}
                </span>{" "}
                is paused until usage falls within your current plan limits or you upgrade.
              </div>
            </div>
          )}

          {/* TAB 1: Usage & Quotas */}
          {effectiveTab === "overview" && (
            <div
              id="billing-panel-overview"
              role={showTabBar ? "tabpanel" : undefined}
              aria-labelledby={showTabBar ? "billing-tab-overview" : undefined}
              className="space-y-6"
            >
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6 space-y-4">
                  <div>
                    <h2 className="text-sm font-semibold text-fg">Issuance & Hosting</h2>
                    <p className="mt-0.5 text-xs text-muted">
                      Active hosted credentials, issuance volume, and asset storage.
                    </p>
                  </div>
                  {renderCompactQuotaRows(filterGroupMetrics(ISSUANCE_HOSTING_METRICS))}
                </section>

                <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6 space-y-4">
                  <div>
                    <h2 className="text-sm font-semibold text-fg">Workspace Capacity</h2>
                    <p className="mt-0.5 text-xs text-muted">
                      Designs, achievements, workspaces, team seats, and white-label domains.
                    </p>
                  </div>
                  {renderCompactQuotaRows(filterGroupMetrics(WORKSPACE_CAPACITY_METRICS))}
                </section>
              </div>

              {/* Collapsible Technical & Safety Limits Panel (F035 §4.7 / AC-8) */}
              <section className="rounded-2xl border border-border bg-surface">
                <button
                  type="button"
                  aria-expanded={showTechnicalLimits}
                  aria-controls="technical-safety-limits-panel"
                  onClick={() => setShowTechnicalLimits((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded-2xl cursor-pointer"
                >
                  <div>
                    <h2 className="text-sm font-semibold text-fg">Technical & Safety Limits</h2>
                    <p className="mt-0.5 text-xs text-muted">
                      Operational throughput, daily velocity caps, test credentials, and retention
                      ceilings.
                    </p>
                  </div>
                  {showTechnicalLimits ? (
                    <ChevronUp className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                  )}
                </button>

                {showTechnicalLimits && (
                  <div
                    id="technical-safety-limits-panel"
                    className="border-t border-border px-5 py-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
                  >
                    {SECONDARY_SAFETY_METRICS.map(({ key, label, unit, isPolicyLimitOnly }) => {
                      const used = summary.usage[key] ?? 0;
                      const limit = summary.quotas[key] ?? null;
                      const isOver = overQuotaSet.has(key);

                      return (
                        <div
                          key={key}
                          className={`rounded-xl border bg-surface-elevated/40 p-3.5 space-y-1.5 ${
                            isOver ? "border-danger/50" : "border-border"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-medium text-muted">{label}</p>
                            {isOver ? <Badge variant="danger">Over</Badge> : null}
                          </div>
                          {isPolicyLimitOnly ? (
                            <p className="text-sm font-semibold tabular-nums text-fg">
                              {limit === null ? "Unlimited" : formatMetricValue(limit, unit)}
                            </p>
                          ) : (
                            <div className="flex items-baseline justify-between gap-2 tabular-nums">
                              <span className="text-sm font-semibold text-fg">
                                {used.toLocaleString()}
                              </span>
                              <span className="text-xs text-muted">
                                {limit === null
                                  ? "Unlimited"
                                  : `of ${formatMetricValue(limit, unit)}`}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 2: Plans & Pricing (Strictly hidden when !isMeteredBilling) */}
          {effectiveTab === "plans" && showPlansTab && (
            <section
              id="billing-panel-plans"
              role="tabpanel"
              aria-labelledby="billing-tab-plans"
              className="space-y-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-fg">Compare Plans</h2>
                  <p className="text-sm text-muted">
                    {summary.hasActiveSubscription
                      ? "Plan and interval changes open Stripe's confirmation screen with automatic proration."
                      : "Upgrade to scale credential issuance volume, entitlements, and workspace capacity."}
                  </p>
                </div>

                {showIntervalToggle && (
                  <div
                    role="group"
                    aria-label="Billing interval"
                    className="inline-flex items-center gap-1 rounded-xl border border-border bg-surface p-1"
                  >
                    <Button
                      type="button"
                      size="sm"
                      variant={activeInterval === "month" ? "primary" : "ghost"}
                      aria-pressed={activeInterval === "month"}
                      onClick={() => setSelectedInterval("month")}
                    >
                      Monthly
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={activeInterval === "year" ? "primary" : "ghost"}
                      aria-pressed={activeInterval === "year"}
                      onClick={() => setSelectedInterval("year")}
                    >
                      Annual
                    </Button>
                  </div>
                )}
              </div>

              {selfServePlans.length > 0 && (
                <div
                  className={`grid grid-cols-1 gap-5 ${
                    selfServePlans.length === 1
                      ? "max-w-md"
                      : selfServePlans.length === 2
                        ? "md:grid-cols-2"
                        : "lg:grid-cols-3"
                  }`}
                >
                  {selfServePlans.map((plan) => {
                    const selectedPrice = selectPriceForInterval(plan.prices, activeInterval);
                    const isCurrentTier =
                      summary.planKey === plan.key && summary.hasActiveSubscription;
                    const isExactCurrent =
                      isCurrentTier &&
                      (!showIntervalToggle ||
                        !selectedPrice ||
                        summary.billingInterval === selectedPrice.interval);
                    const isIntervalSwitch = isCurrentTier && !isExactCurrent;
                    const isTrialingThisPlan =
                      summary.planKey === plan.key &&
                      !summary.hasActiveSubscription &&
                      trialDaysRemaining !== null;
                    const isDowngrade =
                      summary.hasActiveSubscription &&
                      !isCurrentTier &&
                      currentPlanSortOrder >= 0 &&
                      plan.sortOrder < currentPlanSortOrder;
                    const showTrialNote =
                      !isCurrentTier &&
                      !isTrialingThisPlan &&
                      typeof plan.trialDays === "number" &&
                      plan.trialDays > 0 &&
                      !summary.hasHadSubscription;

                    const priceParts = selectedPrice
                      ? splitPriceLabel(selectedPrice.priceLabel)
                      : null;

                    const singlePill = isCurrentTier
                      ? { label: "Current", variant: "success" as const }
                      : isTrialingThisPlan
                        ? { label: "Trialing", variant: "brand" as const }
                        : plan.badge
                          ? { label: plan.badge, variant: "brand" as const }
                          : null;

                    const ctaLabel = isExactCurrent
                      ? "Current Plan"
                      : isIntervalSwitch
                        ? activeInterval === "year"
                          ? "Switch to Annual"
                          : "Switch to Monthly"
                        : isTrialingThisPlan
                          ? `Subscribe to ${plan.label}`
                          : isDowngrade
                            ? `Switch to ${plan.label}`
                            : `Upgrade to ${plan.label}`;

                    const specRows: Array<{ label: string; value: string }> = [
                      {
                        label: "Monthly issuance",
                        value: formatPlanQuotaNumber(plan.quotas.monthlyIssued),
                      },
                      {
                        label: "Annual issuance",
                        value: formatPlanQuotaNumber(plan.quotas.annualIssued),
                      },
                      {
                        label: "Active hosted",
                        value: formatPlanQuotaNumber(plan.quotas.activeHosted),
                      },
                      {
                        label: "Custom domains",
                        value: formatPlanQuotaNumber(plan.quotas.customDomains),
                      },
                      {
                        label: "Workspaces",
                        value: formatPlanQuotaNumber(plan.quotas.workspaces),
                      },
                      {
                        label: "Team members",
                        value: formatPlanQuotaNumber(plan.quotas.members),
                      },
                      {
                        label: "Designs",
                        value: formatPlanQuotaNumber(plan.quotas.designs),
                      },
                      {
                        label: "Storage",
                        value: formatPlanQuotaNumber(plan.quotas.storageMb, "MB"),
                      },
                    ];

                    return (
                      <div
                        key={plan.key}
                        className={`flex flex-col justify-between rounded-2xl border bg-surface p-6 space-y-5 ${
                          isCurrentTier
                            ? "border-brand ring-1 ring-brand/25"
                            : plan.badge
                              ? "border-brand/40"
                              : "border-border"
                        }`}
                      >
                        <div className="space-y-4">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="text-base font-semibold text-fg">{plan.label}</h3>
                            {singlePill ? (
                              <Badge variant={singlePill.variant}>{singlePill.label}</Badge>
                            ) : null}
                          </div>

                          {priceParts ? (
                            <div className="flex items-baseline gap-1.5">
                              <span className="text-3xl font-bold tracking-tight tabular-nums text-fg">
                                {priceParts.main}
                              </span>
                              {priceParts.suffix ? (
                                <span className="text-sm text-muted">{priceParts.suffix}</span>
                              ) : null}
                            </div>
                          ) : null}

                          <p className="text-xs leading-relaxed text-muted">{plan.summary}</p>

                          {showTrialNote ? (
                            <p className="text-xs font-medium text-success">
                              Includes {plan.trialDays}-day free trial
                            </p>
                          ) : null}

                          <div
                            data-testid={`plan-card-details-${plan.key}`}
                            className="space-y-3 border-t border-border pt-4 text-xs"
                          >
                            <dl className="space-y-2">
                              {specRows.map((row) => (
                                <div
                                  key={row.label}
                                  className="flex items-center justify-between gap-3"
                                >
                                  <dt className="text-muted">{row.label}</dt>
                                  <dd className="shrink-0 font-medium tabular-nums text-fg">
                                    {row.value}
                                  </dd>
                                </div>
                              ))}
                            </dl>

                            {plan.entitlements && perCardEntitlements.length > 0 ? (
                              <ul className="space-y-1.5 border-t border-border/70 pt-3">
                                {perCardEntitlements.map(({ key, label }) => {
                                  const enabled = Boolean(plan.entitlements?.[key]);
                                  return (
                                    <li
                                      key={key}
                                      className={`flex items-center gap-2 ${
                                        enabled ? "text-fg" : "text-muted line-through"
                                      }`}
                                    >
                                      <Check
                                        className={`h-3.5 w-3.5 shrink-0 ${
                                          enabled ? "text-success" : "text-border"
                                        }`}
                                        aria-hidden="true"
                                      />
                                      <span>{label}</span>
                                    </li>
                                  );
                                })}
                              </ul>
                            ) : null}
                          </div>
                        </div>

                        <Button
                          variant={isExactCurrent || isDowngrade ? "secondary" : "primary"}
                          disabled={isExactCurrent || !selectedPrice}
                          loading={busyPlanKey === plan.key}
                          onClick={() => {
                            if (selectedPrice) {
                              void handlePlanAction(plan, selectedPrice);
                            }
                          }}
                          className="w-full"
                        >
                          {ctaLabel}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Catalog-driven shared entitlements bar (only shown when all self-serve tiers share entitlements) */}
              {sharedPaidEntitlements.length > 0 && (
                <div className="rounded-xl border border-border bg-surface-elevated/40 px-4 py-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                  <span className="font-semibold text-fg">Included on all paid plans:</span>
                  {sharedPaidEntitlements.map((item) => (
                    <span key={item.key} className="inline-flex items-center gap-1.5 text-muted">
                      <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                      <span>{item.label}</span>
                    </span>
                  ))}
                </div>
              )}

              {/* Full-Width Horizontal Contact Sales / Enterprise Banner(s) */}
              {contactSalesPlans.map((plan) => (
                <div
                  key={plan.key}
                  data-testid={`plan-card-details-${plan.key}`}
                  className="rounded-2xl border border-border bg-surface p-6 flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1.5 max-w-2xl">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-fg">{plan.label}</h3>
                      <Badge variant="neutral">Custom</Badge>
                    </div>
                    <p className="text-sm text-muted">{plan.summary}</p>
                    <p className="text-xs text-muted">
                      {formatPlanQuotaNumber(plan.quotas.monthlyIssued)} monthly ·{" "}
                      {formatPlanQuotaNumber(plan.quotas.customDomains)} custom domains ·{" "}
                      {formatPlanQuotaNumber(plan.quotas.storageMb, "MB")} storage · Dedicated SLA &
                      onboarding
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    disabled={!plan.contactUrl}
                    onClick={() => handleContactSales(plan.contactUrl)}
                    className="shrink-0"
                  >
                    <span>Contact Sales</span>
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              ))}
            </section>
          )}

          {/* TAB 3: One-Time Credit Packs (Strictly hidden when !isMeteredBilling) */}
          {effectiveTab === "credits" && showCreditsTab && (
            <section
              id="billing-panel-credits"
              role="tabpanel"
              aria-labelledby="billing-tab-credits"
              className="space-y-5"
            >
              <div>
                <h2 className="text-lg font-semibold text-fg">Credit Packs</h2>
                <p className="text-sm text-muted">
                  One-time issuance credit top-ups that roll over until consumed without changing
                  your subscription.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                {availableCreditPacks.map((pack) => (
                  <div
                    key={pack.key}
                    className="flex flex-col justify-between rounded-2xl border border-border bg-surface p-6 space-y-5"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h3 className="text-base font-semibold text-fg">{pack.label}</h3>
                          <p className="mt-0.5 text-sm font-medium text-brand">
                            +{pack.credits.toLocaleString()} credential credits
                          </p>
                        </div>
                        <span className="text-2xl font-bold tracking-tight tabular-nums text-fg">
                          {pack.priceLabel}
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-muted">{pack.summary}</p>
                    </div>

                    <Button
                      variant="secondary"
                      loading={busyCreditPackKey === pack.key}
                      onClick={() => void handleCreditPackCheckout(pack.key)}
                      className="w-full"
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Buy {pack.label}</span>
                    </Button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

export default function BillingPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4">
          <div className="h-8 w-48 animate-pulse rounded-lg bg-surface-elevated" />
          <div className="h-40 animate-pulse rounded-2xl border border-border bg-surface p-6" />
        </div>
      }
    >
      <BillingPageContent />
    </Suspense>
  );
}
