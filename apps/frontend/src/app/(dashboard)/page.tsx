"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Award,
  Blocks,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Eye,
  ExternalLink,
  FileCheck2,
  Palette,
  Send,
  Share2,
  Sparkles,
} from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  EmptyState,
  quickIssueSelfCredential,
  useAnalyticsOverview,
  useCredentials,
  useToast,
  useVariables,
  useWorkspaceActivationStatus,
  type IssuedCredentialDto,
} from "@credify/react-shared";
import { useTenant } from "../../context/tenant-context";

function computeLast30DaysRange(): { from: string; to: string } {
  const now = new Date();
  const to = now.toISOString().slice(0, 10);
  const fromDate = new Date(now.getTime() - 29 * 86_400_000);
  const from = fromDate.toISOString().slice(0, 10);
  return { from, to };
}

function statusBadgeVariant(
  cred: IssuedCredentialDto,
): "success" | "danger" | "warning" | "neutral" {
  const effective = cred.effectiveStatus ?? cred.status;
  if (effective === "ACTIVE") return "success";
  if (effective === "REVOKED") return "danger";
  if (effective === "SUSPENDED" || effective === "EXPIRED" || effective === "NOT_YET_VALID") {
    return "warning";
  }
  return "neutral";
}

export default function DashboardOverviewPage() {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();
  const { user, activeOrg, activeWorkspace } = useTenant();

  const effectiveWorkspaceRole = activeWorkspace.role ?? activeOrg.role;
  const canIssueCredentials =
    activeOrg.role === "OWNER" ||
    activeOrg.role === "ADMIN" ||
    effectiveWorkspaceRole === "OWNER" ||
    effectiveWorkspaceRole === "ADMIN" ||
    effectiveWorkspaceRole === "MEMBER";

  const dateRange = useMemo(() => computeLast30DaysRange(), []);

  const analyticsQuery = useAnalyticsOverview(activeOrg.id, activeWorkspace.id, dateRange, true);
  const activationQuery = useWorkspaceActivationStatus(activeOrg.id, activeWorkspace.id, true);
  const recentCredentialsQuery = useCredentials(
    activeOrg.id,
    activeWorkspace.id,
    { page: 1, limit: 5 },
    true,
  );

  const activation = activationQuery.data;
  const kpis = analyticsQuery.data?.kpis;
  const recentCredentials = recentCredentialsQuery.data?.items ?? [];

  const [checklistExpanded, setChecklistExpanded] = useState(true);
  const [userToggledChecklist, setUserToggledChecklist] = useState(false);
  const [quickIssuing, setQuickIssuing] = useState(false);
  const [quickIssuedResult, setQuickIssuedResult] = useState<{
    publicCode: string;
    portalUrl: string;
  } | null>(null);

  // Reset workspace-scoped quick-issue and checklist toggle state on tenant/workspace switches
  useEffect(() => {
    setQuickIssuedResult(null);
    setUserToggledChecklist(false);
  }, [activeOrg.id, activeWorkspace.id]);

  // Auto-collapse checklist once all 4 activation steps are complete (unless user manually expanded)
  useEffect(() => {
    if (!userToggledChecklist && activation) {
      setChecklistExpanded(activation.completedSteps < activation.totalSteps);
    }
  }, [activation, userToggledChecklist]);

  async function handleQuickIssueSelf() {
    if (!canIssueCredentials) return;
    setQuickIssuing(true);
    try {
      const issued = await quickIssueSelfCredential(activeOrg.id, activeWorkspace.id, apiBaseUrl);
      setQuickIssuedResult({
        publicCode: issued.publicCode,
        portalUrl: issued.portalUrl,
      });
      await Promise.all([
        activationQuery.mutate(),
        recentCredentialsQuery.mutate(),
        analyticsQuery.mutate(),
      ]);
      toast({
        title: "Verified credential issued to your email",
        description: `Sent to ${user.email}. Open your public portal to preview verification and LinkedIn sharing.`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Quick-issue failed",
        description: err instanceof ApiError ? err.message : "Could not issue preview credential.",
        variant: "error",
      });
    } finally {
      setQuickIssuing(false);
    }
  }

  const completedSteps = activation?.completedSteps ?? 0;
  const totalSteps = activation?.totalSteps ?? 4;
  const firstPortalCode =
    quickIssuedResult?.publicCode ?? activation?.firstCredentialPublicCode ?? null;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-3xl font-bold tracking-tight text-fg">Welcome back, {user.name}</h1>
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-brand">
              {activeOrg.name}
            </h2>
            <span aria-hidden="true">·</span>
            <span>{activeWorkspace.name}</span>
          </div>
          <p className="text-sm text-muted">
            Monitor live 30-day issuance metrics, complete your first verified credential, and
            inspect recent recipients.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="brand">{activeOrg.role}</Badge>
          <Badge variant="neutral">{activeWorkspace.slug}</Badge>
        </div>
      </div>

      {/* Live 30-Day KPI Cards (F037 §4.4) */}
      <section aria-label="30-day workspace metrics" data-testid="dashboard-kpis">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-border bg-surface p-5">
            <div className="flex items-center justify-between text-xs font-medium text-muted">
              <span>Issued (30d)</span>
              <Award className="h-4 w-4 text-brand" aria-hidden="true" />
            </div>
            <p className="mt-2 text-2xl font-bold text-fg" data-testid="kpi-issued-count">
              {analyticsQuery.isLoading ? "…" : (kpis?.totalIssued ?? 0).toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-muted">Signed OB 3.0 credentials</p>
          </div>

          <div className="rounded-2xl border border-border bg-surface p-5">
            <div className="flex items-center justify-between text-xs font-medium text-muted">
              <span>Portal Views (30d)</span>
              <Eye className="h-4 w-4 text-brand" aria-hidden="true" />
            </div>
            <p className="mt-2 text-2xl font-bold text-fg" data-testid="kpi-views-count">
              {analyticsQuery.isLoading ? "…" : (kpis?.totalViews ?? 0).toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-muted">Cookieless verification views</p>
          </div>

          <div className="rounded-2xl border border-border bg-surface p-5">
            <div className="flex items-center justify-between text-xs font-medium text-muted">
              <span>Claims (30d)</span>
              <FileCheck2 className="h-4 w-4 text-brand" aria-hidden="true" />
            </div>
            <p className="mt-2 text-2xl font-bold text-fg" data-testid="kpi-claims-count">
              {analyticsQuery.isLoading ? "…" : (kpis?.totalClaimed ?? 0).toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-muted">
              {kpis ? `${kpis.claimRatePct.toFixed(0)}% claim rate` : "Recipient email claims"}
            </p>
          </div>

          <div className="rounded-2xl border border-border bg-surface p-5">
            <div className="flex items-center justify-between text-xs font-medium text-muted">
              <span>LinkedIn Shares (30d)</span>
              <Share2 className="h-4 w-4 text-brand" aria-hidden="true" />
            </div>
            <p className="mt-2 text-2xl font-bold text-fg" data-testid="kpi-linkedin-count">
              {analyticsQuery.isLoading
                ? "…"
                : (kpis?.sharesByChannel.linkedin ?? 0).toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-muted">Add-to-Profile shares</p>
          </div>
        </div>
      </section>

      {/* Collapsible 4-Step First-Credential 60-Second Activation Checklist (F037 §4.4) */}
      <section
        aria-label="First-Credential 60-Second Activation Checklist"
        data-testid="activation-checklist-section"
        className="rounded-2xl border border-border bg-surface p-6 shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-fg">
                  First-Credential 60-Second Checklist
                </h2>
                <Badge
                  variant={completedSteps === totalSteps ? "success" : "brand"}
                  data-testid="activation-progress-badge"
                >
                  {completedSteps} / {totalSteps} complete
                </Badge>
              </div>
              <p className="text-xs text-muted">
                Brand your workspace, pick a starter template, and send yourself a live
                cryptographically signed credential in under a minute.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setUserToggledChecklist(true);
              setChecklistExpanded((prev) => !prev);
            }}
            aria-expanded={checklistExpanded}
            data-testid="toggle-activation-checklist"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand cursor-pointer"
          >
            <span>{checklistExpanded ? "Collapse" : "Expand"}</span>
            {checklistExpanded ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>

        {/* Progress Bar */}
        <div className="mt-4 h-2 w-full overflow-hidden rounded-full bg-surface-elevated">
          <div
            className="h-full rounded-full bg-brand transition-all duration-300"
            style={{ width: `${Math.round((completedSteps / totalSteps) * 100)}%` }}
          />
        </div>

        {checklistExpanded ? (
          <ol className="mt-5 space-y-3" data-testid="activation-checklist-steps">
            {/* Step 1: Branding */}
            <li
              data-testid="activation-step-branding"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-elevated/40 px-4 py-3"
            >
              <div className="flex items-start gap-3">
                {activation?.hasBranding ? (
                  <CheckCircle2
                    className="mt-0.5 h-5 w-5 shrink-0 text-success"
                    aria-hidden="true"
                  />
                ) : (
                  <Circle className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
                )}
                <div>
                  <p className="text-sm font-medium text-fg">
                    1. Set your brand color or organization logo
                  </p>
                  <p className="text-xs text-muted">
                    Auto-tints Starter Gallery certificates &amp; badges and styles your recipient
                    portal.
                  </p>
                </div>
              </div>
              <Link
                href="/settings"
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
              >
                {activation?.hasBranding ? "Review Brand Kit" : "Configure Brand Kit"}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </li>

            {/* Step 2: Pick a starter design */}
            <li
              data-testid="activation-step-design"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-elevated/40 px-4 py-3"
            >
              <div className="flex items-start gap-3">
                {activation?.hasDesign ? (
                  <CheckCircle2
                    className="mt-0.5 h-5 w-5 shrink-0 text-success"
                    aria-hidden="true"
                  />
                ) : (
                  <Circle className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
                )}
                <div>
                  <p className="text-sm font-medium text-fg">
                    2. Pick a starter Certificate or Digital Badge
                  </p>
                  <p className="text-xs text-muted">
                    Choose from 24 curated starter templates or upload custom SVG/PNG artwork.
                  </p>
                </div>
              </div>
              <Link
                href="/designs"
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
              >
                {activation?.hasDesign ? "Open Designs" : "Browse Starters"}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </li>

            {/* Step 3: 1-click quick-issue-self */}
            <li
              data-testid="activation-step-issue"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-elevated/40 px-4 py-3"
            >
              <div className="flex items-start gap-3">
                {activation?.hasIssuedCredential ? (
                  <CheckCircle2
                    className="mt-0.5 h-5 w-5 shrink-0 text-success"
                    aria-hidden="true"
                  />
                ) : (
                  <Circle className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
                )}
                <div>
                  <p className="text-sm font-medium text-fg">
                    3. Issue a real verified credential to yourself in 1 click
                  </p>
                  <p className="text-xs text-muted">
                    Signs an authentic OB 3.0 credential and emails it to{" "}
                    <span className="font-mono">{user.email}</span> (works immediately before email
                    verification).
                  </p>
                </div>
              </div>
              {canIssueCredentials ? (
                <Button
                  type="button"
                  size="sm"
                  loading={quickIssuing}
                  onClick={() => void handleQuickIssueSelf()}
                  data-testid="quick-issue-self-button"
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  Send myself a verified credential
                </Button>
              ) : (
                <Badge variant="neutral" data-testid="quick-issue-viewer-note">
                  Requires Member or Admin role
                </Badge>
              )}
            </li>

            {/* Step 4: Open portal & preview LinkedIn share */}
            <li
              data-testid="activation-step-portal"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-elevated/40 px-4 py-3"
            >
              <div className="flex items-start gap-3">
                {activation?.hasViewedPortal ? (
                  <CheckCircle2
                    className="mt-0.5 h-5 w-5 shrink-0 text-success"
                    aria-hidden="true"
                  />
                ) : (
                  <Circle className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
                )}
                <div>
                  <p className="text-sm font-medium text-fg">
                    4. Open your public portal &amp; preview LinkedIn share
                  </p>
                  <p className="text-xs text-muted">
                    Inspect cryptographic proof verification, baked PDF/PNG downloads, and the
                    1-click Add to LinkedIn button.
                  </p>
                </div>
              </div>
              {firstPortalCode ? (
                <Link
                  href={`/c/${encodeURIComponent(firstPortalCode)}`}
                  data-testid="activation-open-portal-link"
                  className="inline-flex items-center gap-1 rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-brand-hover"
                >
                  Open Portal
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              ) : (
                <Link
                  href="/issued"
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                >
                  View Issued Ledger
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              )}
            </li>
          </ol>
        ) : null}
      </section>

      {/* Recent Issued Credentials (Latest 5) */}
      <section
        aria-label="Recent issued credentials"
        data-testid="dashboard-recent-credentials"
        className="rounded-2xl border border-border bg-surface p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-fg">Recent Issued Credentials</h2>
            <p className="text-xs text-muted">
              Latest 5 credentials issued in {activeWorkspace.name}.
            </p>
          </div>
          <Link
            href="/issued"
            className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
          >
            View full ledger
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>

        {recentCredentials.length === 0 ? (
          <EmptyState
            title="No credentials issued yet"
            description="Use the 1-click checklist above or create a credential to issue your first verifiable Open Badge 3.0 record."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs uppercase tracking-wider text-muted">
                  <th className="pb-2.5 pr-4 font-semibold">Recipient</th>
                  <th className="pb-2.5 pr-4 font-semibold">Achievement</th>
                  <th className="pb-2.5 pr-4 font-semibold">Status</th>
                  <th className="pb-2.5 pr-4 font-semibold">Issued</th>
                  <th className="pb-2.5 text-right font-semibold">Portal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {recentCredentials.map((cred) => (
                  <tr key={cred.id} className="hover:bg-surface-elevated/40">
                    <td className="py-3 pr-4">
                      <p className="font-medium text-fg">{cred.recipientName}</p>
                      <p className="text-xs text-muted">{cred.recipientEmail}</p>
                    </td>
                    <td className="py-3 pr-4 text-fg">{cred.achievementName}</td>
                    <td className="py-3 pr-4">
                      <div className="flex items-center gap-1.5">
                        <Badge variant={statusBadgeVariant(cred)}>
                          {cred.effectiveStatus ?? cred.status}
                        </Badge>
                        {cred.isTest ? <Badge variant="warning">TEST</Badge> : null}
                      </div>
                    </td>
                    <td className="py-3 pr-4 text-xs text-muted">
                      {new Date(cred.issuedAt).toLocaleDateString("en-US", {
                        year: "numeric",
                        month: "short",
                        day: "numeric",
                        timeZone: "UTC",
                      })}
                    </td>
                    <td className="py-3 text-right">
                      <Link
                        href={`/c/${encodeURIComponent(cred.publicCode)}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
                      >
                        /c/{cred.publicCode}
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Quick Actions */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Link
          href="/credentials"
          className="group rounded-2xl border border-border bg-surface p-5 transition-colors hover:border-brand/50"
        >
          <div className="flex items-center justify-between">
            <Award className="h-5 w-5 text-brand" aria-hidden="true" />
            <ArrowRight
              className="h-4 w-4 text-muted transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
          <h3 className="mt-3 text-sm font-semibold text-fg">Manage Credentials</h3>
          <p className="mt-1 text-xs text-muted">
            Define courses and achievements pairing Certificates, Digital Badges, or both in one
            click.
          </p>
        </Link>

        <Link
          href="/designs"
          className="group rounded-2xl border border-border bg-surface p-5 transition-colors hover:border-brand/50"
        >
          <div className="flex items-center justify-between">
            <Palette className="h-5 w-5 text-brand" aria-hidden="true" />
            <ArrowRight
              className="h-4 w-4 text-muted transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
          <h3 className="mt-3 text-sm font-semibold text-fg">Designs &amp; Starter Gallery</h3>
          <p className="mt-1 text-xs text-muted">
            Start from brand-tinted Certificate &amp; Badge templates or customize your own artwork.
          </p>
        </Link>

        <Link
          href="/integrations"
          className="group rounded-2xl border border-border bg-surface p-5 transition-colors hover:border-brand/50"
        >
          <div className="flex items-center justify-between">
            <Blocks className="h-5 w-5 text-brand" aria-hidden="true" />
            <ArrowRight
              className="h-4 w-4 text-muted transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
          <h3 className="mt-3 text-sm font-semibold text-fg">No-Code &amp; Integrations Hub</h3>
          <p className="mt-1 text-xs text-muted">
            Download n8n &amp; Make blueprints, connect LTI 1.3 LMS platforms, or test B2B API
            payloads.
          </p>
        </Link>
      </div>
    </div>
  );
}
