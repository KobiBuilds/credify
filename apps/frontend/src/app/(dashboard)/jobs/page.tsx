"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Download, Eye, RefreshCw, RotateCcw, StopCircle } from "lucide-react";
import {
  ALL_ASYNC_JOB_STATUSES,
  ALL_ASYNC_JOB_TYPES,
  ApiError,
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  ErrorReferenceBadge,
  Input,
  Select,
  cancelAsyncJob,
  downloadJobErrorsCsv,
  retryAsyncJob,
  useAsyncJobDetail,
  useAsyncJobs,
  useAsyncJobsStream,
  useToast,
  useVariables,
  type AsyncJobDto,
  type AsyncJobStatusValue,
  type AsyncJobTypeValue,
  type BadgeVariant,
  type DataTableColumn,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";

const JOB_TYPE_LABELS: Record<AsyncJobTypeValue, string> = {
  BATCH_ISSUANCE: "Batch Issuance",
  CREDENTIAL_RENDER: "Credential Render",
  CREDENTIAL_RERENDER: "Credential Re-render",
  RECIPIENT_EMAIL: "Recipient Email",
  WEBHOOK_DELIVERY: "Webhook Delivery",
  LMS_ISSUANCE: "LMS Issuance",
  DATA_EXPORT: "GDPR Data Export",
};

function jobStatusVariant(status: AsyncJobStatusValue): BadgeVariant {
  switch (status) {
    case "SUCCEEDED":
      return "success";
    case "FAILED":
      return "danger";
    case "PARTIAL_FAILURE":
    case "CANCELLED":
      return "warning";
    case "RUNNING":
      return "brand";
    default:
      return "neutral";
  }
}

function eventStatusVariant(status: string): BadgeVariant {
  if (status === "ok") return "success";
  if (status === "error") return "danger";
  if (status === "warning") return "warning";
  return "neutral";
}

function isRetryableJob(job: AsyncJobDto): boolean {
  if (job.status !== "FAILED" && job.status !== "PARTIAL_FAILURE") return false;
  return (
    job.type === "BATCH_ISSUANCE" ||
    job.type === "CREDENTIAL_RENDER" ||
    job.type === "CREDENTIAL_RERENDER" ||
    job.type === "WEBHOOK_DELIVERY" ||
    job.type === "RECIPIENT_EMAIL"
  );
}

function isCancellableJob(job: AsyncJobDto): boolean {
  return job.type === "BATCH_ISSUANCE" && (job.status === "QUEUED" || job.status === "RUNNING");
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export default function JobsPage() {
  const { activeOrg, activeWorkspace } = useTenant();
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const effectiveRole = activeWorkspace?.role ?? activeOrg?.role ?? "VIEWER";
  const canManage =
    effectiveRole === "OWNER" || effectiveRole === "ADMIN" || effectiveRole === "MEMBER";

  const [page, setPage] = useState(1);
  const [typeFilter, setTypeFilter] = useState<AsyncJobTypeValue | "">("");
  const [statusFilter, setStatusFilter] = useState<AsyncJobStatusValue | "">("");
  const [modeFilter, setModeFilter] = useState<"" | "false" | "true">("");
  const [search, setSearch] = useState("");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [busyJobId, setBusyJobId] = useState<string | null>(null);

  const [streamMutateTick, setStreamMutateTick] = useState(0);

  const handleStreamEvent = useCallback(() => {
    setStreamMutateTick((n) => n + 1);
  }, []);

  const { streamState } = useAsyncJobsStream({
    orgId: activeOrg?.id,
    workspaceId: activeWorkspace?.id,
    enabled: Boolean(activeOrg?.id && activeWorkspace?.id),
    onJobUpdated: handleStreamEvent,
  });

  const jobsQuery = useAsyncJobs(
    activeOrg?.id,
    activeWorkspace?.id,
    {
      page,
      limit: 20,
      type: typeFilter,
      status: statusFilter,
      isTest: modeFilter,
      search,
      // Automatically poll via SWR whenever SSE falls back
      refreshInterval: streamState === "live" ? 0 : 4000,
    },
    Boolean(activeOrg?.id && activeWorkspace?.id),
  );

  const detailQuery = useAsyncJobDetail(
    activeOrg?.id,
    activeWorkspace?.id,
    selectedJobId,
    Boolean(activeOrg?.id && activeWorkspace?.id && selectedJobId),
  );

  // Revalidate active queries whenever a live SSE event arrives (StrictMode-safe effect)
  const mutateJobsRef = useRef(jobsQuery.mutate);
  const mutateDetailRef = useRef(detailQuery.mutate);
  mutateJobsRef.current = jobsQuery.mutate;
  mutateDetailRef.current = detailQuery.mutate;

  useEffect(() => {
    if (streamMutateTick === 0) return;
    void mutateJobsRef.current();
    if (selectedJobId) {
      void mutateDetailRef.current();
    }
  }, [streamMutateTick, selectedJobId]);

  const jobs = jobsQuery.data?.items ?? [];
  const total = jobsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / 20));

  async function handleRetry(job: AsyncJobDto) {
    if (!activeOrg || !activeWorkspace) return;
    setBusyJobId(job.id);
    try {
      const retried = await retryAsyncJob(activeOrg.id, activeWorkspace.id, job.id, apiBaseUrl);
      await jobsQuery.mutate();
      if (selectedJobId === job.id) {
        setSelectedJobId(retried.id);
      }
      toast({
        variant: "success",
        title: "Retry job queued",
        description: `Attempt #${retried.attemptCount} scheduled.`,
      });
    } catch (err) {
      toast({
        variant: "error",
        title: "Unable to retry job",
        description: err instanceof ApiError ? err.message : "Unexpected error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setBusyJobId(null);
    }
  }

  async function handleCancel(job: AsyncJobDto) {
    if (!activeOrg || !activeWorkspace) return;
    setBusyJobId(job.id);
    try {
      await cancelAsyncJob(activeOrg.id, activeWorkspace.id, job.id, apiBaseUrl);
      await Promise.all([jobsQuery.mutate(), detailQuery.mutate()]);
      toast({
        variant: "success",
        title: "Cancellation requested",
        description: "Remaining chunks will stop cleanly while preserving issued credentials.",
      });
    } catch (err) {
      toast({
        variant: "error",
        title: "Unable to cancel job",
        description: err instanceof ApiError ? err.message : "Unexpected error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setBusyJobId(null);
    }
  }

  async function handleDownloadErrorsCsv(job: AsyncJobDto) {
    if (!activeOrg || !activeWorkspace) return;
    setBusyJobId(job.id);
    try {
      const csv = await downloadJobErrorsCsv(activeOrg.id, activeWorkspace.id, job.id, apiBaseUrl);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = blobUrl;
      anchor.download = `job-${job.id}-errors.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(blobUrl);
      toast({ variant: "success", title: "Failed rows CSV downloaded" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to download errors CSV",
        description: err instanceof ApiError ? err.message : "Unexpected error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setBusyJobId(null);
    }
  }

  const columns: DataTableColumn<AsyncJobDto>[] = [
    {
      key: "title",
      header: "Job",
      cell: (job) => (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-fg">{job.title}</span>
            <Badge variant={job.isTest ? "warning" : "neutral"}>
              {job.isTest ? "TEST" : "LIVE"}
            </Badge>
            {job.workspaceId === null && <Badge variant="brand">Org Admin</Badge>}
          </div>
          <div className="text-xs text-muted">
            {JOB_TYPE_LABELS[job.type] ?? job.type} · Attempt #{job.attemptCount}
          </div>
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (job) => (
        <div className="space-y-1">
          <Badge variant={jobStatusVariant(job.status)}>{job.status}</Badge>
          {job.errorSummary && (
            <p className="max-w-xs truncate text-xs text-danger" title={job.errorSummary}>
              {job.errorSummary}
            </p>
          )}
        </div>
      ),
    },
    {
      key: "progress",
      header: "Progress",
      cell: (job) => {
        const pct = Math.min(
          100,
          Math.round((job.progressCurrent / Math.max(1, job.progressTotal)) * 100),
        );
        return (
          <div className="w-36 space-y-1">
            <div className="flex items-center justify-between text-xs text-muted">
              <span>
                {job.progressCurrent} / {job.progressTotal}
              </span>
              {job.failedCount > 0 && (
                <span className="font-medium text-danger">{job.failedCount} failed</span>
              )}
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
              <div
                className="h-full rounded-full bg-brand transition-all"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        );
      },
    },
    {
      key: "createdAt",
      header: "Created",
      cell: (job) => <span className="text-xs text-muted">{formatDateTime(job.createdAt)}</span>,
    },
    {
      key: "actions",
      header: "Actions",
      cell: (job) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setSelectedJobId(job.id)}
            aria-label={`Timeline for ${job.title}`}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            Timeline
          </Button>
          {canManage && isCancellableJob(job) && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busyJobId === job.id}
              onClick={() => void handleCancel(job)}
            >
              <StopCircle className="h-3.5 w-3.5" aria-hidden="true" />
              Cancel
            </Button>
          )}
          {canManage && isRetryableJob(job) && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busyJobId === job.id}
              onClick={() => void handleRetry(job)}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </Button>
          )}
          {job.type === "BATCH_ISSUANCE" && job.failedCount > 0 && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busyJobId === job.id}
              onClick={() => void handleDownloadErrorsCsv(job)}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Errors CSV
            </Button>
          )}
        </div>
      ),
    },
  ];

  const selectedDetail = detailQuery.data;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Async Jobs Center</h1>
          <p className="mt-1 text-sm text-muted">
            Monitor live credential rendering, batch issuances, emails, webhooks, and LMS runs.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Badge
            variant={
              streamState === "live"
                ? "success"
                : streamState === "fallback"
                  ? "warning"
                  : "neutral"
            }
          >
            {streamState === "live"
              ? "Live Stream Connected"
              : streamState === "fallback"
                ? "Auto-Polling Fallback"
                : "Connecting Stream..."}
          </Badge>
          <Button variant="secondary" size="sm" onClick={() => void jobsQuery.mutate()}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="grid gap-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Select
          label="Job Type"
          aria-label="Filter by job type"
          value={typeFilter}
          onChange={(e) => {
            setTypeFilter(e.target.value as AsyncJobTypeValue | "");
            setPage(1);
          }}
          options={[
            { value: "", label: "All Job Types" },
            ...ALL_ASYNC_JOB_TYPES.map((type) => ({
              value: type,
              label: JOB_TYPE_LABELS[type],
            })),
          ]}
        />

        <Select
          label="Status"
          aria-label="Filter by job status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as AsyncJobStatusValue | "");
            setPage(1);
          }}
          options={[
            { value: "", label: "All Statuses" },
            ...ALL_ASYNC_JOB_STATUSES.map((status) => ({ value: status, label: status })),
          ]}
        />

        <Select
          label="Environment Mode"
          aria-label="Filter by environment mode"
          value={modeFilter}
          onChange={(e) => {
            setModeFilter(e.target.value as "" | "false" | "true");
            setPage(1);
          }}
          options={[
            { value: "", label: "All Modes (LIVE + TEST)" },
            { value: "false", label: "LIVE only" },
            { value: "true", label: "TEST only" },
          ]}
        />

        <Input
          label="Search"
          aria-label="Search async jobs"
          placeholder="Search title or resource ID..."
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
      </div>

      {/* Table */}
      {jobsQuery.error ? (
        <EmptyState
          icon={<Activity className="h-6 w-6" aria-hidden="true" />}
          title="Could not load async jobs"
          description={jobsQuery.error.message}
          action={
            <Button variant="secondary" onClick={() => void jobsQuery.mutate()}>
              Try again
            </Button>
          }
        />
      ) : !jobsQuery.isLoading && jobs.length === 0 ? (
        <EmptyState
          icon={<Activity className="h-6 w-6" aria-hidden="true" />}
          title="No async jobs yet"
          description="Issue a credential, launch a batch roster, or trigger a webhook to watch live background progress here."
        />
      ) : (
        <div className="space-y-4">
          <DataTable
            columns={columns}
            data={jobs}
            rowKey={(row) => row.id}
            loading={jobsQuery.isLoading}
          />

          <div className="flex items-center justify-between text-sm text-muted">
            <span>
              Showing page {page} of {totalPages} ({total} total jobs)
            </span>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Job Detail & Execution Timeline Dialog */}
      <Dialog
        open={selectedJobId !== null}
        onClose={() => setSelectedJobId(null)}
        title={selectedDetail ? selectedDetail.title : "Job Execution Timeline"}
        description={
          selectedDetail
            ? `${JOB_TYPE_LABELS[selectedDetail.type] ?? selectedDetail.type} · ${selectedDetail.resourceType}:${selectedDetail.resourceId}`
            : "Loading execution details..."
        }
      >
        {detailQuery.isLoading || !selectedDetail ? (
          <p className="text-sm text-muted">Loading timeline events...</p>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={jobStatusVariant(selectedDetail.status)}>
                {selectedDetail.status}
              </Badge>
              <Badge variant={selectedDetail.isTest ? "warning" : "neutral"}>
                {selectedDetail.isTest ? "TEST" : "LIVE"}
              </Badge>
              <span className="text-xs text-muted">
                Progress: {selectedDetail.progressCurrent} / {selectedDetail.progressTotal}
                {selectedDetail.failedCount > 0 ? ` (${selectedDetail.failedCount} failed)` : ""}
              </span>
            </div>

            {selectedDetail.errorSummary && (
              <div className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-xs text-danger">
                {selectedDetail.errorSummary}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-surface-elevated/50 p-3 text-xs">
              <div>
                <span className="text-muted">Started:</span>{" "}
                <span className="font-medium text-fg">
                  {formatDateTime(selectedDetail.startedAt)}
                </span>
              </div>
              <div>
                <span className="text-muted">Finished:</span>{" "}
                <span className="font-medium text-fg">
                  {formatDateTime(selectedDetail.finishedAt)}
                </span>
              </div>
              <div className="col-span-2 flex flex-wrap items-center gap-2 pt-1">
                <ErrorReferenceBadge label="Job ID" referenceId={selectedDetail.id} />
                {selectedDetail.temporalWorkflowId && (
                  <ErrorReferenceBadge
                    label="Workflow ID"
                    referenceId={selectedDetail.temporalWorkflowId}
                  />
                )}
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Execution Timeline ({selectedDetail.events.length})
              </h3>
              {selectedDetail.events.length === 0 ? (
                <p className="text-xs text-muted">No timeline steps recorded yet.</p>
              ) : (
                <ol className="max-h-64 space-y-2 overflow-y-auto pr-1">
                  {selectedDetail.events.map((ev) => (
                    <li
                      key={ev.id}
                      className="rounded-lg border border-border bg-surface p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge variant={eventStatusVariant(ev.status)}>{ev.step}</Badge>
                        </div>
                        <span className="text-[11px] text-muted">
                          {formatDateTime(ev.createdAt)}
                        </span>
                      </div>
                      <p className="mt-1 text-fg">{ev.message}</p>
                    </li>
                  ))}
                </ol>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
              {selectedDetail.type === "BATCH_ISSUANCE" && selectedDetail.failedCount > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busyJobId === selectedDetail.id}
                  onClick={() => void handleDownloadErrorsCsv(selectedDetail)}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download Errors CSV
                </Button>
              )}
              {canManage && isCancellableJob(selectedDetail) && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busyJobId === selectedDetail.id}
                  onClick={() => void handleCancel(selectedDetail)}
                >
                  <StopCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  Cancel Batch
                </Button>
              )}
              {canManage && isRetryableJob(selectedDetail) && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busyJobId === selectedDetail.id}
                  onClick={() => void handleRetry(selectedDetail)}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Retry Job
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setSelectedJobId(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
