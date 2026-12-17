"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CreditCard, ExternalLink, Lock, ShieldCheck } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  EmptyState,
  createBillingCheckout,
  createBillingPortal,
  useOrgBilling,
  useToast,
  useVariables,
  type BillingPlanCatalogItemDto,
  type PaidPlanTierKey,
  type PlanLimitKey,
  type PlanLimitsMap,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";
import { safeNavigateExternal } from "../../../lib/navigation";

const METRIC_LABELS: ReadonlyArray<{
  key: PlanLimitKey;
  label: string;
  helper?: string;
}> = [
  {
    key: "activeHostedCredentials",
    label: "Active Hosted Credentials",
    helper: "Revoked, expired, and test credentials never count toward your active quota.",
  },
  { key: "annualCredentials", label: "Annual Issuance" },
  { key: "credentials", label: "Credentials (This Period)" },
  { key: "workspaces", label: "Active Workspaces" },
  { key: "members", label: "Members & Pending Invites" },
  { key: "templates", label: "Active Templates" },
];

function formatLimitQuotaPart(value: number | null, suffix: string): string {
  return value === null ? `Unlimited ${suffix}` : `${value.toLocaleString()} ${suffix}`;
}

function formatPlanQuotaSummary(limits: PlanLimitsMap): string {
  return [
    formatLimitQuotaPart(limits.credentials, "/ period"),
    formatLimitQuotaPart(limits.annualCredentials, "/ year"),
    formatLimitQuotaPart(limits.activeHostedCredentials, "active hosted"),
  ].join(" · ");
}

function isPaidPlanItem(
  plan: BillingPlanCatalogItemDto,
): plan is BillingPlanCatalogItemDto & { tier: PaidPlanTierKey } {
  return plan.tier !== "FREE";
}

function BillingPageContent() {
  const searchParams = useSearchParams();
  const { apiBaseUrl, billingEnabled: runtimeBillingEnabled } = useVariables();
  const { toast } = useToast();
  const { activeOrg } = useTenant();

  const isOrgAdmin = activeOrg.role === "OWNER" || activeOrg.role === "ADMIN";
  const { data: summary, isLoading, error } = useOrgBilling(activeOrg.id, isOrgAdmin);

  const [busyTier, setBusyTier] = useState<PaidPlanTierKey | null>(null);
  const [openingPortal, setOpeningPortal] = useState(false);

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
  const availablePlans = summary?.availablePlans ?? [];
  const currentPlanEntry = availablePlans.find((plan) => plan.tier === summary?.planTier);
  const paidPlans = availablePlans.filter(isPaidPlanItem);

  async function handleCheckout(planTier: PaidPlanTierKey) {
    setBusyTier(planTier);
    try {
      const res = await createBillingCheckout(
        activeOrg.id,
        {
          planTier,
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
      setBusyTier(null);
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
          Checkout completed! Your organization plan limits will refresh automatically via Stripe
          webhooks.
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
          {METRIC_LABELS.map((m) => (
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
            <div className="rounded-2xl border border-border bg-surface p-6 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-semibold text-fg">Current Plan</h2>
                  <Badge variant="brand">{currentPlanEntry?.label ?? summary.planTier}</Badge>
                  {summary.meteredOverageEnabled ? (
                    <Badge variant="success">Burst Overage Protection Enabled</Badge>
                  ) : null}
                </div>
                <p className="text-sm text-muted">
                  {summary.extraCredits > 0
                    ? `Includes ${summary.extraCredits.toLocaleString()} extra credential credits.`
                    : "All product features are included on every tier."}
                </p>
              </div>
              <div className="text-right text-xs text-muted space-y-0.5">
                {summary.billingPeriodEnd ? (
                  <p>
                    Current period ends {new Date(summary.billingPeriodEnd).toLocaleDateString()}
                  </p>
                ) : null}
                {summary.annualPeriodEnd ? (
                  <p>Annual window ends {new Date(summary.annualPeriodEnd).toLocaleDateString()}</p>
                ) : null}
              </div>
            </div>
          )}

          {/* Live Usage Counters */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {METRIC_LABELS.map(({ key, label, helper }) => {
              const used = summary.usage[key] ?? 0;
              const limit = isMeteredBilling ? (summary.limits[key] ?? null) : null;
              const pct =
                limit !== null && limit > 0
                  ? Math.min(100, Math.round((used / limit) * 100))
                  : null;

              return (
                <div
                  key={key}
                  className="rounded-2xl border border-border bg-surface p-5 space-y-3"
                >
                  <p className="text-xs font-medium text-muted">{label}</p>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-2xl font-bold text-fg">{used.toLocaleString()}</span>
                    <span className="text-xs text-muted">
                      {limit === null ? "Unlimited" : `of ${limit.toLocaleString()}`}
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
                          pct >= 90 ? "bg-danger" : "bg-brand"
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

          {/* Plan Upgrade Cards (Strictly hidden when !isMeteredBilling) */}
          {isMeteredBilling && paidPlans.length > 0 && (
            <section className="space-y-4">
              <div>
                <h2 className="text-lg font-semibold text-fg">Available Plans</h2>
                <p className="text-sm text-muted">
                  Upgrade to scale credential issuance volume and workspace capacity.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {paidPlans.map((plan) => {
                  const isCurrent = summary.planTier === plan.tier;
                  return (
                    <div
                      key={plan.tier}
                      className="flex flex-col justify-between rounded-2xl border border-border bg-surface p-6 space-y-4"
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-base font-semibold text-fg">{plan.label}</h3>
                          <div className="flex items-center gap-1.5">
                            {plan.priceLabel ? (
                              <Badge variant="neutral">{plan.priceLabel}</Badge>
                            ) : null}
                            {isCurrent && <Badge variant="success">Current</Badge>}
                          </div>
                        </div>
                        <p className="text-sm font-medium text-brand">
                          {formatPlanQuotaSummary(plan.limits)}
                        </p>
                        <p className="text-xs text-muted">{plan.summary}</p>
                      </div>
                      <Button
                        variant={isCurrent ? "secondary" : "primary"}
                        disabled={isCurrent}
                        loading={busyTier === plan.tier}
                        onClick={() => handleCheckout(plan.tier)}
                        className="w-full"
                      >
                        {isCurrent ? "Current Plan" : `Upgrade to ${plan.label}`}
                      </Button>
                    </div>
                  );
                })}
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
