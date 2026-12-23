"use client";

import { useMemo, useState } from "react";
import { BarChart3, Download, Eye, Share2, ShieldCheck, TrendingUp } from "lucide-react";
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

type RangePreset = "7d" | "30d" | "90d";

function computeUtcDateRange(preset: RangePreset): { from: string; to: string } {
  const now = new Date();
  const toUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const daysBack = preset === "7d" ? 6 : preset === "90d" ? 89 : 29;
  const fromUtc = new Date(toUtc.getTime() - daysBack * 86_400_000);
  return {
    from: fromUtc.toISOString().slice(0, 10),
    to: toUtc.toISOString().slice(0, 10),
  };
}

/**
 * Owned native SVG engagement trend chart (zero third-party charting libraries per Law #10 & ADR-006).
 */
function NativeEngagementSvgChart({ series }: { series: AnalyticsDailyPointDto[] }) {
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

  const toPoints = (selector: (pt: AnalyticsDailyPointDto) => number): string => {
    if (series.length === 0) return "";
    return series
      .map((pt, idx) => {
        const x =
          series.length === 1 ? padLeft + plotW / 2 : padLeft + (idx / (series.length - 1)) * plotW;
        const y = padTop + plotH - (selector(pt) / maxVal) * plotH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  };

  const gridLines = [0, 0.25, 0.5, 0.75, 1];
  const labelIndices =
    series.length <= 5
      ? series.map((_, idx) => idx)
      : [0, Math.floor(series.length / 2), series.length - 1];

  return (
    <div className="w-full overflow-x-auto">
      <svg
        role="img"
        aria-label="Daily engagement trend chart showing views, claims, downloads, and shares"
        viewBox={`0 0 ${width} ${height}`}
        className="h-60 w-full min-w-[520px]"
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

        {labelIndices.map((idx) => {
          const pt = series[idx];
          if (!pt) return null;
          const x =
            series.length === 1
              ? padLeft + plotW / 2
              : padLeft + (idx / (series.length - 1)) * plotW;
          return (
            <text
              key={`${pt.date}-${idx}`}
              x={x}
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
  );
}

export default function AnalyticsPage() {
  const { activeOrg, activeWorkspace } = useTenant();
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const orgId = activeOrg?.id;
  const workspaceId = activeWorkspace?.id;

  const [preset, setPreset] = useState<RangePreset>("30d");
  const [achievementId, setAchievementId] = useState<string>("");
  const [exportingCsv, setExportingCsv] = useState(false);

  const dateRange = useMemo(() => computeUtcDateRange(preset), [preset]);

  const achievementsQuery = useAchievements(orgId, workspaceId, Boolean(orgId && workspaceId));
  const overviewQuery = useAnalyticsOverview(
    orgId,
    workspaceId,
    {
      from: dateRange.from,
      to: dateRange.to,
      achievementId: achievementId || undefined,
    },
    Boolean(orgId && workspaceId),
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
            <p className="font-medium text-fg">{row.achievementName}</p>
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
    if (!orgId || !workspaceId) return;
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

  const downloadTotal = Math.max(1, kpis?.totalDownloads ?? 0);
  const shareTotal = Math.max(1, kpis?.totalShares ?? 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Engagement Analytics</h1>
          <p className="mt-1 text-sm text-muted">
            Privacy-respecting, cookieless credential views, claims, downloads, shares, and
            verifications for {activeWorkspace?.name ?? "this workspace"}.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2.5">
          <div className="inline-flex rounded-lg border border-border bg-surface p-1">
            {(["7d", "30d", "90d"] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPreset(p)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  preset === p
                    ? "bg-brand text-white"
                    : "text-muted hover:bg-surface-elevated hover:text-fg"
                }`}
              >
                Last {p}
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
            disabled={!orgId || !workspaceId}
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            Export CSV
          </Button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Issued (Cohort)</span>
            <BarChart3 className="h-4 w-4 text-brand" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-fg">{kpis?.totalIssued ?? 0}</p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Claim Rate</span>
            <TrendingUp className="h-4 w-4 text-success" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-fg">{kpis?.claimRatePct ?? 0}%</p>
          <p className="text-[11px] text-muted">{kpis?.totalClaimed ?? 0} claimed</p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Views</span>
            <Eye className="h-4 w-4 text-brand" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-fg">{kpis?.totalViews ?? 0}</p>
          <p className="text-[11px] text-muted">{kpis?.totalUniqueViews ?? 0} unique (24h)</p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Downloads</span>
            <Download className="h-4 w-4 text-warning" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-fg">{kpis?.totalDownloads ?? 0}</p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Shares</span>
            <Share2 className="h-4 w-4 text-sky-500" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-fg">{kpis?.totalShares ?? 0}</p>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Verifications</span>
            <ShieldCheck className="h-4 w-4 text-success" aria-hidden="true" />
          </div>
          <p className="mt-2 text-2xl font-bold text-fg">{kpis?.totalVerifies ?? 0}</p>
        </div>
      </div>

      {/* Native SVG Trend Chart */}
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

      {/* Format & Channel Breakdowns */}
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

        <section className="rounded-2xl border border-border bg-surface p-5 shadow-sm space-y-3">
          <h2 className="text-sm font-semibold text-fg">Shares by Channel</h2>
          {(
            [
              ["LinkedIn Add-to-Profile", kpis?.sharesByChannel.linkedin ?? 0],
              ["Copy Portal Link", kpis?.sharesByChannel.copyLink ?? 0],
              ["Other (X / Email)", kpis?.sharesByChannel.other ?? 0],
            ] as const
          ).map(([label, count]) => (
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
        <h2 className="text-base font-semibold text-fg">Top Performing Credentials</h2>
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
