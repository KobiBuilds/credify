"use client";

import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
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
  type PlanQuotaKey,
  type PlanQuotasMap,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";
import {
  safeNavigateExternal,
  safeOpenExternal,
  sanitizeExternalUrl,
} from "../../../lib/navigation";

interface QuotaMetricMeta {
  key: PlanQuotaKey;
  label: string;
  helper?: string;
  unit?: string;
  isPolicyLimitOnly?: boolean;
}

const PRIMARY_COMMERCIAL_METRICS: ReadonlyArray<QuotaMetricMeta> = [
  {
    key: "activeHosted",
    label: "Active Hosted Credentials",
    helper: "Revoked, expired, and test credentials never count toward your active quota.",
  },
  { key: "monthlyIssued", label: "Monthly Issuance" },
  { key: "annualIssued", label: "Annual Issuance" },
  { key: "designs", label: "Active Designs" },
  { key: "achievements", label: "Active Achievements" },
  { key: "workspaces", label: "Active Workspaces" },
  { key: "members", label: "Members & Pending Invites" },
  { key: "customDomains", label: "Custom Domains" },
  { key: "storageMb", label: "Storage Used", unit: "MB" },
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

const METRIC_LABEL_BY_KEY: ReadonlyMap<string, string> = new Map(
  [...PRIMARY_COMMERCIAL_METRICS, ...SECONDARY_SAFETY_METRICS].map((m) => [m.key, m.label]),
);

function formatMetricValue(value: number, unit?: string): string {
  const formatted = value.toLocaleString();
  return unit ? `${formatted} ${unit}` : formatted;
}

function formatLimitQuotaPart(value: number | null, suffix: string): string {
  return value === null ? `Unlimited ${suffix}` : `${value.toLocaleString()} ${suffix}`;
}

function formatPlanQuotaSummary(quotas: PlanQuotasMap): string {
  const parts: string[] = [];
  if (quotas.monthlyIssued !== null) {
    parts.push(formatLimitQuotaPart(quotas.monthlyIssued, "/ mo"));
  }
  if (quotas.annualIssued !== null) {
    parts.push(formatLimitQuotaPart(quotas.annualIssued, "/ yr"));
  }
  if (quotas.activeHosted !== null) {
    parts.push(formatLimitQuotaPart(quotas.activeHosted, "active hosted"));
  }
  if (parts.length === 0) {
    parts.push("Unlimited issuance");
  }
  if (quotas.customDomains !== null) {
    parts.push(
      quotas.customDomains === 0
        ? "No custom domains"
        : `${quotas.customDomains.toLocaleString()} custom domain${quotas.customDomains === 1 ? "" : "s"}`,
    );
  }
  return parts.join(" · ");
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

function BillingPageContent() {
  const searchParams = useSearchParams();
  const { apiBaseUrl, billingEnabled: runtimeBillingEnabled } = useVariables();
  const { toast } = useToast();
  const { activeOrg } = useTenant();

  const isOrgAdmin = activeOrg.role === "OWNER" || activeOrg.role === "ADMIN";
  const { data: summary, isLoading, error } = useOrgBilling(activeOrg.id, isOrgAdmin);

  const [selectedInterval, setSelectedInterval] = useState<BillingInterval | null>(null);
  const [busyPlanKey, setBusyPlanKey] = useState<string | null>(null);
  const [busyCreditPackKey, setBusyCreditPackKey] = useState<string | null>(null);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [showTechnicalLimits, setShowTechnicalLimits] = useState(false);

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

  const checkoutBanner = searchParams.get("checkout");
  const isMeteredBilling = Boolean(
    runtimeBillingEnabled && summary?.billingEnabled && summary.mode === "cloud",
  );
  const trialDaysRemaining = computeTrialDaysRemaining(summary?.trialEndsAt ?? null);
  const displayPlans = availablePlans.filter(
    (plan) => plan.visibility === "contact_sales" || plan.prices.length > 0,
  );
  const overQuotaMetrics = summary?.overQuotaMetrics ?? [];
  const overQuotaSet = new Set(overQuotaMetrics);

  const visiblePrimaryMetrics = (() => {
    if (!summary || !isMeteredBilling) {
      return PRIMARY_COMMERCIAL_METRICS;
    }
    const issuanceKeys = new Set<PlanQuotaKey>(["activeHosted", "monthlyIssued", "annualIssued"]);
    const hasCappedIssuanceAxis = Array.from(issuanceKeys).some((k) => {
      const lim = summary.quotas[k];
      return lim !== null && lim !== undefined;
    });
    const filtered = PRIMARY_COMMERCIAL_METRICS.filter(({ key }) => {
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
    return filtered.length > 0 ? filtered : PRIMARY_COMMERCIAL_METRICS;
  })();

  async function handlePlanCheckout(plan: BillingPlanCatalogItemDto, price: BillingPlanPriceDto) {
    setBusyPlanKey(plan.key);
    try {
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
        title: "Checkout unavailable",
        description: err instanceof ApiError ? err.message : "Unable to start checkout session.",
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

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Billing & Usage</h1>
          <p className="mt-1 text-sm text-muted">
            Live resource usage for <strong>{activeOrg.name}</strong>.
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
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {PRIMARY_COMMERCIAL_METRICS.map((m) => (
            <div
              key={m.key}
              className="h-28 animate-pulse rounded-2xl border border-border bg-surface p-5"
            />
          ))}
        </div>
      ) : (
        <>
          {/* Mode / Plan Banner */}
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
            <div className="space-y-4">
              <div className="rounded-2xl border border-border bg-surface p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-semibold text-fg">Current Plan</h2>
                    <Badge variant="brand">{summary.planLabel || summary.planKey}</Badge>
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
                      ? `Includes ${summary.extraCredits.toLocaleString()} extra credential credits.`
                      : "Upgrade or top up with one-time Credit Packs anytime as issuance grows."}
                  </p>
                </div>
                <div className="text-right text-xs text-muted space-y-0.5">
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

              {summary.isHiddenPlan && (
                <div
                  role="status"
                  className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-fg flex items-start gap-2.5"
                >
                  <ShieldCheck
                    className="mt-0.5 h-4 w-4 shrink-0 text-warning"
                    aria-hidden="true"
                  />
                  <div>
                    <strong className="font-semibold">Legacy Plan:</strong> You are on a
                    grandfathered plan ({summary.planLabel || summary.planKey}). Your current
                    subscription continues renewing normally, or you can switch to any current plan
                    below.
                  </div>
                </div>
              )}

              {trialDaysRemaining !== null && summary.trialEndsAt && (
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
                    Your trial access runs through{" "}
                    {new Date(summary.trialEndsAt).toLocaleDateString()}.
                  </div>
                </div>
              )}

              {summary.inGraceBuffer && (
                <div
                  role="alert"
                  className="rounded-xl border border-warning/50 bg-warning/15 px-4 py-3 text-sm text-fg flex items-start gap-2.5"
                >
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-warning"
                    aria-hidden="true"
                  />
                  <div>
                    <strong className="font-semibold">Grace Buffer Active:</strong> Issuance has
                    exceeded your base plan quota and is using your{" "}
                    {summary.overage.gracePercent ?? 0}% grace buffer. Upgrade your plan or purchase
                    a Credit Pack to avoid reaching the hard ceiling.
                  </div>
                </div>
              )}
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

          {/* Primary Commercial Quota Counters */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visiblePrimaryMetrics.map(({ key, label, helper, unit }) => {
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
                <div
                  key={key}
                  className={`rounded-2xl border bg-surface p-5 space-y-3 ${
                    isOver ? "border-danger/50" : "border-border"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-muted">{label}</p>
                    {isOver ? <Badge variant="danger">Over Quota</Badge> : null}
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-2xl font-bold text-fg">
                      {formatMetricValue(used, unit)}
                    </span>
                    <span className="text-xs text-muted">
                      {limit === null ? "Unlimited" : `of ${formatMetricValue(limit, unit)}`}
                    </span>
                  </div>
                  {pct !== null && (
                    <div
                      className="h-2 w-full overflow-hidden rounded-full bg-surface-elevated"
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

          {/* Collapsible Technical & Safety Limits Panel (F035 §4.7 / AC-8) */}
          <section className="rounded-2xl border border-border bg-surface">
            <button
              type="button"
              aria-expanded={showTechnicalLimits}
              aria-controls="technical-safety-limits-panel"
              onClick={() => setShowTechnicalLimits((prev) => !prev)}
              className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded-2xl"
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
                        <p className="text-sm font-semibold text-fg">
                          {limit === null ? "Unlimited" : formatMetricValue(limit, unit)}
                        </p>
                      ) : (
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-sm font-semibold text-fg">
                            {used.toLocaleString()}
                          </span>
                          <span className="text-xs text-muted">
                            {limit === null ? "Unlimited" : `of ${formatMetricValue(limit, unit)}`}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Plan Upgrade Cards (Strictly hidden when !isMeteredBilling) */}
          {isMeteredBilling && displayPlans.length > 0 && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-fg">Available Plans</h2>
                  <p className="text-sm text-muted">
                    Upgrade to scale credential issuance volume, entitlements, and workspace
                    capacity.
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

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {displayPlans.map((plan) => {
                  const isPaidPlan = plan.prices.length > 0;
                  const isCurrent =
                    summary.planKey === plan.key && (!isPaidPlan || summary.hasActiveSubscription);
                  const isTrialingThisPlan =
                    summary.planKey === plan.key &&
                    isPaidPlan &&
                    !summary.hasActiveSubscription &&
                    trialDaysRemaining !== null;
                  const selectedPrice = selectPriceForInterval(plan.prices, activeInterval);
                  const isContactSales = plan.visibility === "contact_sales";
                  const showTrialNote =
                    !isContactSales &&
                    !isCurrent &&
                    !isTrialingThisPlan &&
                    typeof plan.trialDays === "number" &&
                    plan.trialDays > 0 &&
                    !summary.hasHadSubscription;

                  return (
                    <div
                      key={plan.key}
                      className="flex flex-col justify-between rounded-2xl border border-border bg-surface p-6 space-y-4"
                    >
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-base font-semibold text-fg">{plan.label}</h3>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {plan.badge ? <Badge variant="brand">{plan.badge}</Badge> : null}
                            {selectedPrice ? (
                              <Badge variant="neutral">{selectedPrice.priceLabel}</Badge>
                            ) : isContactSales ? (
                              <Badge variant="neutral">Custom</Badge>
                            ) : null}
                            {isCurrent && <Badge variant="success">Current</Badge>}
                            {isTrialingThisPlan && <Badge variant="brand">Trialing</Badge>}
                          </div>
                        </div>
                        <p className="text-sm font-medium text-brand">
                          {formatPlanQuotaSummary(plan.quotas)}
                        </p>
                        <p className="text-xs text-muted">{plan.summary}</p>
                        {showTrialNote ? (
                          <p className="text-xs font-medium text-success">
                            Includes {plan.trialDays}-day free trial
                          </p>
                        ) : null}

                        <div
                          data-testid={`plan-card-details-${plan.key}`}
                          className="mt-3 space-y-2.5 border-t border-border pt-3 text-xs"
                        >
                          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-muted">
                            <div>
                              <dt className="inline">Team Members: </dt>
                              <dd className="inline font-medium text-fg">
                                {plan.quotas.members === null
                                  ? "Unlimited"
                                  : plan.quotas.members.toLocaleString()}
                              </dd>
                            </div>
                            <div>
                              <dt className="inline">Workspaces: </dt>
                              <dd className="inline font-medium text-fg">
                                {plan.quotas.workspaces === null
                                  ? "Unlimited"
                                  : plan.quotas.workspaces.toLocaleString()}
                              </dd>
                            </div>
                            <div>
                              <dt className="inline">Designs: </dt>
                              <dd className="inline font-medium text-fg">
                                {plan.quotas.designs === null
                                  ? "Unlimited"
                                  : plan.quotas.designs.toLocaleString()}
                              </dd>
                            </div>
                            <div>
                              <dt className="inline">Custom Domains: </dt>
                              <dd className="inline font-medium text-fg">
                                {plan.quotas.customDomains === null
                                  ? "Unlimited"
                                  : plan.quotas.customDomains.toLocaleString()}
                              </dd>
                            </div>
                            <div className="col-span-2">
                              <dt className="inline">Storage: </dt>
                              <dd className="inline font-medium text-fg">
                                {plan.quotas.storageMb === null
                                  ? "Unlimited"
                                  : `${plan.quotas.storageMb.toLocaleString()} MB`}
                              </dd>
                            </div>
                          </dl>

                          {plan.entitlements ? (
                            <ul className="space-y-1 pt-1">
                              {(
                                [
                                  {
                                    key: "hideCredifyBranding",
                                    label: "Remove Credify Branding",
                                  },
                                  {
                                    key: "customEmail",
                                    label: "Custom Email / SMTP / SES",
                                  },
                                  {
                                    key: "walletPasses",
                                    label: "Apple & Google Wallets",
                                  },
                                  {
                                    key: "lms",
                                    label: "LMS / LTI 1.3",
                                  },
                                  {
                                    key: "mcp",
                                    label: "MCP / AI Agents",
                                  },
                                ] as const
                              ).map(({ key, label }) => {
                                const enabled = Boolean(plan.entitlements?.[key]);
                                return (
                                  <li
                                    key={key}
                                    className={`flex items-center gap-1.5 ${
                                      enabled ? "text-fg" : "text-muted line-through opacity-65"
                                    }`}
                                  >
                                    <span
                                      aria-hidden="true"
                                      className={`inline-block h-1.5 w-1.5 rounded-full ${
                                        enabled ? "bg-success" : "bg-border"
                                      }`}
                                    />
                                    <span>{label}</span>
                                  </li>
                                );
                              })}
                            </ul>
                          ) : null}
                        </div>
                      </div>

                      {isContactSales ? (
                        <Button
                          variant="secondary"
                          disabled={!plan.contactUrl}
                          onClick={() => handleContactSales(plan.contactUrl)}
                          className="w-full"
                        >
                          <span>Contact Sales</span>
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      ) : (
                        <Button
                          variant={isCurrent ? "secondary" : "primary"}
                          disabled={isCurrent || !selectedPrice}
                          loading={busyPlanKey === plan.key}
                          onClick={() => {
                            if (selectedPrice) {
                              void handlePlanCheckout(plan, selectedPrice);
                            }
                          }}
                          className="w-full"
                        >
                          {isCurrent
                            ? "Current Plan"
                            : isTrialingThisPlan
                              ? `Subscribe to ${plan.label}`
                              : `Upgrade to ${plan.label}`}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* One-Time Credit Packs (Strictly hidden when !isMeteredBilling) */}
          {isMeteredBilling && availableCreditPacks.length > 0 && (
            <section className="space-y-4">
              <div>
                <h2 className="text-lg font-semibold text-fg">Credit Packs</h2>
                <p className="text-sm text-muted">
                  One-time issuance credit top-ups that roll over until consumed without changing
                  your subscription.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {availableCreditPacks.map((pack) => (
                  <div
                    key={pack.key}
                    className="flex flex-col justify-between rounded-2xl border border-border bg-surface p-6 space-y-4"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-base font-semibold text-fg">{pack.label}</h3>
                        <Badge variant="neutral">{pack.priceLabel}</Badge>
                      </div>
                      <p className="text-sm font-medium text-brand">
                        +{pack.credits.toLocaleString()} credential credits
                      </p>
                      <p className="text-xs text-muted">{pack.summary}</p>
                    </div>
                    <Button
                      variant="secondary"
                      loading={busyCreditPackKey === pack.key}
                      onClick={() => void handleCreditPackCheckout(pack.key)}
                      className="w-full"
                    >
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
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
    <Suspense fallback={<p className="text-sm text-muted">Loading billing...</p>}>
      <BillingPageContent />
    </Suspense>
  );
}
