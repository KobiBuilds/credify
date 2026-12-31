"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  Download,
  ExternalLink,
  Eye,
  Mail,
  MousePointerClick,
  Share2,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  Select,
  downloadAnalyticsCsv,
  useAchievements,
  useAnalyticsOverview,
  useToast,
  useVariables,
  type AnalyticsDailyPointDto,
  type AnalyticsTopCredentialDto,
  type DataTableColumn,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";

type RangePreset = "7d" | "30d" | "90d" | "custom";

function computeUtcDateRange(preset: Exclude<RangePreset, "custom">): { from: string; to: string } {
  const now = new Date();
  const toUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const daysBack = preset === "7d" ? 6 : preset === "90d" ? 89 : 29;
  const fromUtc = new Date(toUtc.getTime() - daysBack * 86_400_000);
  return {
    from: fromUtc.toISOString().slice(0, 10),
    to: toUtc.toISOString().slice(0, 10),
  };
}

function validateCustomDateRange(from: string, to: string): string | null {
  if (!from || !to) {
    return "Select both a start date and an end date.";
  }
  const fromMs = Date.parse(`${from}T00:00:00.000Z`);
  const toMs = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    return "Enter valid calendar dates.";
  }
  if (fromMs > toMs) {
    return "Start date must be on or before end date.";
  }
  const spanDays = Math.round((toMs - fromMs) / 86_400_000) + 1;
  if (spanDays > 365) {
    return "Custom date range cannot exceed 365 days.";
  }
  return null;
}

function DeltaPill({ current, previous }: { current: number; previous: number | undefined }) {
  if (previous === undefined) return null;
  if (previous === 0 && current === 0) {
    return (
      <span
        data-testid="kpi-delta-pill"
        className="inline-flex items-center rounded-full bg-surface-elevated px-2 py-0.5 text-[10px] font-semibold text-muted"
      >
        —
      </span>
    );
  }
  if (previous === 0 && current > 0) {
    return (
      <span
        data-testid="kpi-delta-pill"
        className="inline-flex items-center rounded-full bg-success/15 px-2 py-0.5 text-[10px] font-semibold text-success"
      >
        New
      </span>
    );
  }
  const pct = Math.round(((current - previous) / previous) * 100);
  const label = pct > 0 ? `+${pct}%` : `${pct}%`;
  const tone =
    pct > 0
      ? "bg-success/15 text-success"
      : pct < 0
        ? "bg-danger/15 text-danger"
        : "bg-surface-elevated text-muted";
  return (
    <span
      data-testid="kpi-delta-pill"
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${tone}`}
    >
      {label}
    </span>
  );
}

/**
 * Owned native interactive SVG engagement trend chart (zero third-party charting libraries per Law #10 & ADR-006).
 * Preserves svg[role="img"] and 4 <polyline> elements while adding hover crosshair, markers & live readout.
 */
function NativeEngagementSvgChart({ series }: { series: AnalyticsDailyPointDto[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const width = 760;
  const height = 240;
  const padLeft = 44;
  const padRight = 18;
  const padTop = 16;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxVal = useMemo(() => {
    let m = 1;
    for (const pt of series) {
      m = Math.max(m, pt.views, pt.claims, pt.downloads, pt.shares);
    }
    return m;
  }, [series]);

  const xForIndex = (idx: number): number =>
    series.length <= 1 ? padLeft + plotW / 2 : padLeft + (idx / (series.length - 1)) * plotW;

  const yForValue = (val: number): number => padTop + plotH - (val / maxVal) * plotH;

  const toPoints = (selector: (pt: AnalyticsDailyPointDto) => number): string => {
    if (series.length === 0) return "";
    return series
      .map((pt, idx) => `${xForIndex(idx).toFixed(1)},${yForValue(selector(pt)).toFixed(1)}`)
      .join(" ");
  };

  const gridLines = [0, 0.25, 0.5, 0.75, 1];
  const labelIndices =
    series.length <= 5
      ? series.map((_, idx) => idx)
      : [0, Math.floor(series.length / 2), series.length - 1];

  const activePoint =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < series.length
      ? series[hoveredIdx]
      : null;

  function handlePointerMove(event: React.MouseEvent<SVGSVGElement>) {
    if (series.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((event.clientX - rect.left) / rect.width) * width;
    const clamped = Math.max(padLeft, Math.min(width - padRight, relX));
    const ratio = plotW > 0 ? (clamped - padLeft) / plotW : 0;
    const idx = series.length === 1 ? 0 : Math.round(ratio * (series.length - 1));
    setHoveredIdx(Math.max(0, Math.min(series.length - 1, idx)));
  }

  return (
    <div className="w-full space-y-2">
      <div
        data-testid="analytics-chart-hover-readout"
        className="flex min-h-7 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-bg px-3 py-1.5 text-xs"
      >
        {activePoint ? (
          <>
            <span className="font-mono font-semibold text-fg">{activePoint.date} (UTC)</span>
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
              <span className="text-brand">Views: {activePoint.views}</span>
              <span className="text-success">Claims: {activePoint.claims}</span>
              <span className="text-warning">Downloads: {activePoint.downloads}</span>
              <span className="text-sky-600 dark:text-sky-400">Shares: {activePoint.shares}</span>
              <span className="text-muted">CTA Clicks: {activePoint.ctaClicks ?? 0}</span>
            </div>
          </>
        ) : (
          <span className="text-muted">
            Hover over or tap any day on the chart to inspect exact daily counts.
          </span>
        )}
      </div>

      <div
        tabIndex={0}
        className="w-full overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      >
        <svg
          role="img"
          aria-label="Daily engagement trend chart showing views, claims, downloads, and shares"
          viewBox={`0 0 ${width} ${height}`}
          className="h-60 w-full min-w-[520px] select-none"
          onMouseMove={handlePointerMove}
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {gridLines.map((ratio) => {
            const y = padTop + plotH * (1 - ratio);
            const val = Math.round(maxVal * ratio);
            return (
              <g key={ratio}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  strokeOpacity={0.12}
                  strokeDasharray="3 3"
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11"
                  fill="currentColor"
                  opacity={0.6}
                >
                  {val}
                </text>
              </g>
            );
          })}

          {series.length > 0 ? (
            <>
              <polyline
                fill="none"
                stroke="var(--credify-brand)"
                strokeWidth="2.5"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={toPoints((p) => p.views)}
              />
              <polyline
                fill="none"
                stroke="var(--credify-success)"
                strokeWidth="2.2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={toPoints((p) => p.claims)}
              />
              <polyline
                fill="none"
                stroke="var(--credify-warning)"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={toPoints((p) => p.downloads)}
              />
              <polyline
                fill="none"
                stroke="#0ea5e9"
                strokeWidth="2"
                strokeDasharray="5 3"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={toPoints((p) => p.shares)}
              />
            </>
          ) : null}

          {activePoint !== null && hoveredIdx !== null ? (
            <g>
              <line
                x1={xForIndex(hoveredIdx)}
                x2={xForIndex(hoveredIdx)}
                y1={padTop}
                y2={padTop + plotH}
                stroke="var(--credify-brand)"
                strokeOpacity={0.45}
                strokeDasharray="3 3"
              />
              <circle
                cx={xForIndex(hoveredIdx)}
                cy={yForValue(activePoint.views)}
                r={4}
                fill="var(--credify-brand)"
              />
              <circle
                cx={xForIndex(hoveredIdx)}
                cy={yForValue(activePoint.claims)}
                r={3.5}
                fill="var(--credify-success)"
              />
              <circle
                cx={xForIndex(hoveredIdx)}
                cy={yForValue(activePoint.downloads)}
                r={3.5}
                fill="var(--credify-warning)"
              />
              <circle
                cx={xForIndex(hoveredIdx)}
                cy={yForValue(activePoint.shares)}
                r={3.5}
                fill="#0ea5e9"
              />
            </g>
          ) : null}

          {labelIndices.map((idx) => {
            const pt = series[idx];
            if (!pt) return null;
            return (
              <text
                key={`${pt.date}-${idx}`}
                x={xForIndex(idx)}
                y={height - 10}
                textAnchor="middle"
                fontSize="11"
                fill="currentColor"
                opacity={0.65}
              >
                {pt.date.slice(5)}
              </text>
            );
          })}
        </svg>

        <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-brand" /> Views
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-success" /> Claims
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-warning" /> Downloads
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-sky-500" /> Shares
          </span>
        </div>
      </div>
    </div>
  );
}

export default function AnalyticsPage() {
  const { activeOrg, activeWorkspace } = useTenant();
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const orgId = activeOrg?.id;
  const workspaceId = activeWorkspace?.id;

  const initial30d = useMemo(() => computeUtcDateRange("30d"), []);
  const [preset, setPreset] = useState<RangePreset>("30d");
  const [customFrom, setCustomFrom] = useState(initial30d.from);
  const [customTo, setCustomTo] = useState(initial30d.to);
  const [achievementId, setAchievementId] = useState<string>("");
  const [exportingCsv, setExportingCsv] = useState(false);

  const customRangeError = useMemo(
    () => (preset === "custom" ? validateCustomDateRange(customFrom, customTo) : null),
    [preset, customFrom, customTo],
  );

  const dateRange = useMemo(() => {
    if (preset === "custom") {
      return { from: customFrom, to: customTo };
    }
    return computeUtcDateRange(preset);
  }, [preset, customFrom, customTo]);

  const canFetchOverview = Boolean(orgId && workspaceId && !customRangeError);

  const achievementsQuery = useAchievements(orgId, workspaceId, Boolean(orgId && workspaceId));
  const overviewQuery = useAnalyticsOverview(
    orgId,
    workspaceId,
    {
      from: dateRange.from,
      to: dateRange.to,
      achievementId: achievementId || undefined,
    },
    canFetchOverview,
  );

  const achievementOptions = useMemo(
    () => [
      { value: "", label: "All Credentials" },
      ...(achievementsQuery.data?.items ?? []).map((a) => ({
        value: a.id,
        label: a.name,
      })),
    ],
    [achievementsQuery.data?.items],
  );

  const columns: DataTableColumn<AnalyticsTopCredentialDto>[] = useMemo(
    () => [
      {
        key: "credential",
        header: "Credential",
        cell: (row) => (
          <div>
            <Link
              href={`/issued?credentialId=${encodeURIComponent(row.credentialId)}`}
              data-testid={`top-credential-link-${row.credentialId}`}
              className="inline-flex items-center gap-1 font-medium text-fg hover:text-brand hover:underline"
            >
              <span>{row.achievementName}</span>
              <ExternalLink className="h-3 w-3 text-muted" aria-hidden="true" />
            </Link>
            <p className="text-xs text-muted">{row.recipientName}</p>
          </div>
        ),
      },
      {
        key: "claimed",
        header: "Claimed",
        cell: (row) =>
          row.claimedAt ? (
            <Badge variant="success">Claimed</Badge>
          ) : (
            <Badge variant="neutral">Unclaimed</Badge>
          ),
      },
      {
        key: "views",
        header: "Views (Unique)",
        align: "right",
        cell: (row) => (
          <span className="font-mono text-xs text-fg">
            {row.views} ({row.uniqueViews})
          </span>
        ),
      },
      {
        key: "downloads",
        header: "Downloads",
        align: "right",
        cell: (row) => <span className="font-mono text-xs text-fg">{row.downloads}</span>,
      },
      {
        key: "shares",
        header: "Shares",
        align: "right",
        cell: (row) => <span className="font-mono text-xs text-fg">{row.shares}</span>,
      },
      {
        key: "verifies",
        header: "Verifications",
        align: "right",
        cell: (row) => <span className="font-mono text-xs text-fg">{row.verifies}</span>,
      },
    ],
    [],
  );

  async function handleExportCsv() {
    if (!orgId || !workspaceId || customRangeError) return;
    setExportingCsv(true);
    try {
      const { blob, filename } = await downloadAnalyticsCsv(
        orgId,
        workspaceId,
        {
          from: dateRange.from,
          to: dateRange.to,
          achievementId: achievementId || undefined,
        },
        apiBaseUrl,
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast({
        title: "Analytics CSV exported",
        description: filename,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "CSV export failed",
        description: err instanceof Error ? err.message : "Unable to export CSV.",
        variant: "error",
      });
    } finally {
      setExportingCsv(false);
    }
  }

  const overview = overviewQuery.data;
  const kpis = overview?.kpis;
  const prev = overview?.previousPeriodKpis;
  const funnel = overview?.emailFunnel;

  const downloadTotal = Math.max(1, kpis?.totalDownloads ?? 0);
  const shareTotal = Math.max(1, kpis?.totalShares ?? 0);

  // Non-double-counted granular share breakdown (F045 §4.4)
  const shareChannels = useMemo(() => {
    const sc = kpis?.sharesByChannel;
    if (!sc) {
      return [
        ["LinkedIn Profile", 0],
        ["LinkedIn Feed", 0],
        ["Copy Portal Link", 0],
        ["Apple & Google Wallets", 0],
        ["X", 0],
        ["Email", 0],
        ["HTML Embed", 0],
        ["Other", 0],
      ] as const;
    }
    const linkedinFeed = sc.linkedinFeed ?? 0;
    const linkedinProfile =
      (sc.linkedinProfile ?? 0) === 0 && linkedinFeed === 0
        ? (sc.linkedin ?? 0)
        : (sc.linkedinProfile ?? 0);
    const xCount = sc.x ?? 0;
    const emailCount = sc.email ?? 0;
    const walletCount = sc.wallet ?? 0;
    const embedCount = sc.embed ?? 0;
    const residualOther = Math.max(
      0,
      (sc.other ?? 0) - (xCount + emailCount + walletCount + embedCount),
    );
    return [
      ["LinkedIn Profile", linkedinProfile],
      ["LinkedIn Feed", linkedinFeed],
      ["Copy Portal Link", sc.copyLink ?? 0],
      ["Apple & Google Wallets", walletCount],
      ["X", xCount],
      ["Email", emailCount],
      ["HTML Embed", embedCount],
      ["Other", residualOther],
    ] as const;
  }, [kpis?.sharesByChannel]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Engagement Analytics</h1>
          <p className="mt-1 text-sm text-muted">
            Privacy-respecting, cookieless credential views, claims, downloads, shares, email
            delivery, and verifications for {activeWorkspace?.name ?? "this workspace"}.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2.5">
          <div className="inline-flex rounded-lg border border-border bg-surface p-1">
            {(["7d", "30d", "90d", "custom"] as const).map((p) => (
              <button
                key={p}
                type="button"
                data-testid={`analytics-preset-${p}`}
                onClick={() => {
                  setPreset(p);
                  if (p !== "custom") {
                    const next = computeUtcDateRange(p);
                    setCustomFrom(next.from);
                    setCustomTo(next.to);
                  }
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  preset === p
                    ? "bg-brand text-white"
                    : "text-muted hover:bg-surface-elevated hover:text-fg"
                }`}
              >
                {p === "custom" ? "Custom" : `Last ${p}`}
              </button>
            ))}
          </div>

          <div className="w-48">
            <Select
              aria-label="Filter by credential"
              value={achievementId}
              onChange={(e) => setAchievementId(e.target.value)}
              options={achievementOptions}
            />
          </div>

          <Button
            variant="secondary"
            loading={exportingCsv}
            onClick={handleExportCsv}
            disabled={!canFetchOverview}
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            Export CSV
          </Button>
        </div>
      </div>

      {/* Custom Date Range Picker */}
      {preset === "custom" ? (
        <div
          data-testid="analytics-custom-date-range"
          className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-surface p-4"
        >
          <div className="space-y-1">
            <label htmlFor="analytics-from-date" className="block text-xs font-medium text-muted">
              From (UTC)
            </label>
            <input
              id="analytics-from-date"
              type="date"
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              className="h-9 rounded-lg border border-border bg-bg px-3 text-xs text-fg focus:border-brand focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="analytics-to-date" className="block text-xs font-medium text-muted">
              To (UTC)
            </label>
            <input
              id="analytics-to-date"
              type="date"
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
              className="h-9 rounded-lg border border-border bg-bg px-3 text-xs text-fg focus:border-brand focus:outline-none"
            />
          </div>
          {customRangeError ? (
            <p role="alert" className="text-xs font-medium text-danger">
              {customRangeError}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* KPI Cards (including dedicated CTA Clicks + Period-over-Period Delta Pills) */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Issued (Cohort)</span>
            <BarChart3 className="h-4 w-4 text-brand" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <p className="text-2xl font-bold text-fg">{kpis?.totalIssued ?? 0}</p>
            <DeltaPill current={kpis?.totalIssued ?? 0} previous={prev?.totalIssued} />
          </div>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Claim Rate</span>
            <TrendingUp className="h-4 w-4 text-success" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <p className="text-2xl font-bold text-fg">{kpis?.claimRatePct ?? 0}%</p>
            <DeltaPill current={kpis?.claimRatePct ?? 0} previous={prev?.claimRatePct} />
          </div>
          <p className="text-[11px] text-muted">{kpis?.totalClaimed ?? 0} claimed</p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Views</span>
            <Eye className="h-4 w-4 text-brand" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <p className="text-2xl font-bold text-fg">{kpis?.totalViews ?? 0}</p>
            <DeltaPill current={kpis?.totalViews ?? 0} previous={prev?.totalViews} />
          </div>
          <p className="text-[11px] text-muted">{kpis?.totalUniqueViews ?? 0} unique (24h)</p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Downloads</span>
            <Download className="h-4 w-4 text-warning" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <p className="text-2xl font-bold text-fg">{kpis?.totalDownloads ?? 0}</p>
            <DeltaPill current={kpis?.totalDownloads ?? 0} previous={prev?.totalDownloads} />
          </div>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Shares</span>
            <Share2 className="h-4 w-4 text-sky-500" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <p className="text-2xl font-bold text-fg">{kpis?.totalShares ?? 0}</p>
            <DeltaPill current={kpis?.totalShares ?? 0} previous={prev?.totalShares} />
          </div>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Verifications</span>
            <ShieldCheck className="h-4 w-4 text-success" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <p className="text-2xl font-bold text-fg">{kpis?.totalVerifies ?? 0}</p>
            <DeltaPill current={kpis?.totalVerifies ?? 0} previous={prev?.totalVerifies} />
          </div>
        </div>

        <div
          data-testid="analytics-kpi-cta-clicks"
          className="rounded-xl border border-border bg-surface p-4 shadow-sm"
        >
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>CTA Clicks</span>
            <MousePointerClick className="h-4 w-4 text-brand" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <p className="text-2xl font-bold text-fg">{kpis?.totalCtaClicks ?? 0}</p>
            <DeltaPill current={kpis?.totalCtaClicks ?? 0} previous={prev?.totalCtaClicks} />
          </div>
        </div>
      </div>

      {/* Native Interactive SVG Trend Chart */}
      <section className="rounded-2xl border border-border bg-surface p-5 shadow-sm">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-fg">Daily Engagement Trend (UTC)</h2>
            <p className="text-xs text-muted">
              {dateRange.from} to {dateRange.to} · Zero cookies · Zero third-party scripts
            </p>
          </div>
        </div>
        <NativeEngagementSvgChart series={overview?.series ?? []} />
      </section>

      {/* Email Delivery Funnel Card (F045 AC-3) */}
      {funnel ? (
        <section
          data-testid="analytics-email-funnel"
          className="rounded-2xl border border-border bg-surface p-5 shadow-sm space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-brand" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-fg">Email Delivery Funnel</h2>
                <p className="text-xs text-muted">
                  Live recipient claim emails in this period (excludes test &amp; deleted
                  credentials).
                </p>
              </div>
            </div>
            <Badge variant="neutral">{funnel.total} total attempts</Badge>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            {(
              [
                { label: "Sent", value: funnel.sent, base: Math.max(1, funnel.total) },
                { label: "Delivered", value: funnel.delivered, base: Math.max(1, funnel.sent) },
                { label: "Opened", value: funnel.opened, base: Math.max(1, funnel.delivered) },
                { label: "Clicked", value: funnel.clicked, base: Math.max(1, funnel.delivered) },
              ] as const
            ).map((step) => {
              const pct =
                funnel.total > 0 ? Math.min(100, Math.round((step.value / step.base) * 100)) : 0;
              return (
                <div
                  key={step.label}
                  className="rounded-xl border border-border bg-bg p-3 space-y-2"
                >
                  <div className="flex items-baseline justify-between">
                    <span className="text-xs font-medium text-muted">{step.label}</span>
                    <span className="font-mono text-xs text-muted">{pct}%</span>
                  </div>
                  <p className="text-xl font-bold text-fg">{step.value}</p>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
                    <div className="h-full rounded-full bg-brand" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant={funnel.softBounced > 0 ? "warning" : "neutral"}>
              Soft Bounced: {funnel.softBounced}
            </Badge>
            <Badge variant={funnel.hardBounced > 0 ? "danger" : "neutral"}>
              Hard Bounced: {funnel.hardBounced}
            </Badge>
            <Badge variant={funnel.complained > 0 ? "danger" : "neutral"}>
              Complained: {funnel.complained}
            </Badge>
            <Badge variant={funnel.suppressed > 0 ? "warning" : "neutral"}>
              Suppressed: {funnel.suppressed}
            </Badge>
            <Badge variant={funnel.failed > 0 ? "danger" : "neutral"}>
              Failed: {funnel.failed}
            </Badge>
          </div>
        </section>
      ) : null}

      {/* Format & Granular Channel Breakdowns */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-border bg-surface p-5 shadow-sm space-y-3">
          <h2 className="text-sm font-semibold text-fg">Downloads by Format</h2>
          {(
            [
              ["PDF Certificate", kpis?.downloadsByFormat.pdf ?? 0],
              ["Baked PNG", kpis?.downloadsByFormat.png ?? 0],
              ["Baked SVG", kpis?.downloadsByFormat.svg ?? 0],
              ["Raw OBv3 JSON-LD", kpis?.downloadsByFormat.jsonld ?? 0],
            ] as const
          ).map(([label, count]) => (
            <div key={label} className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-muted">{label}</span>
                <span className="font-mono font-medium text-fg">{count}</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-surface-elevated">
                <div
                  className="h-full rounded-full bg-brand"
                  style={{ width: `${Math.min(100, Math.round((count / downloadTotal) * 100))}%` }}
                />
              </div>
            </div>
          ))}
        </section>

        <section
          data-testid="analytics-shares-by-channel"
          className="rounded-2xl border border-border bg-surface p-5 shadow-sm space-y-3"
        >
          <h2 className="text-sm font-semibold text-fg">Shares by Channel</h2>
          {shareChannels.map(([label, count]) => (
            <div key={label} className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-muted">{label}</span>
                <span className="font-mono font-medium text-fg">{count}</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-surface-elevated">
                <div
                  className="h-full rounded-full bg-success"
                  style={{ width: `${Math.min(100, Math.round((count / shareTotal) * 100))}%` }}
                />
              </div>
            </div>
          ))}
        </section>
      </div>

      {/* Top Credentials Table */}
      <section className="rounded-2xl border border-border bg-surface p-5 shadow-sm space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-fg">Top Performing Credentials</h2>
          <span className="text-xs text-muted">Click any credential to open its detail drawer</span>
        </div>
        {overview && overview.topCredentials.length > 0 ? (
          <DataTable
            columns={columns}
            data={overview.topCredentials}
            rowKey={(row) => row.credentialId}
          />
        ) : (
          <EmptyState
            icon={<BarChart3 className="h-7 w-7 text-muted" aria-hidden="true" />}
            title="No engagement events in this range"
            description="Views, claims, downloads, shares, and verifications on live credentials will appear here automatically."
          />
        )}
      </section>
    </div>
  );
}
