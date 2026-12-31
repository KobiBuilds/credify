"use client";

import { type FormEvent, useState } from "react";
import { Download, FileJson, Lock, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import {
  ALL_AUDIT_ACTOR_TYPES,
  ApiError,
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Input,
  Select,
  downloadAuditLogsExport,
  downloadDsarExport,
  eraseDsarData,
  exportDsarData,
  useAuditLogs,
  useDsarRequests,
  useToast,
  useVariables,
  type AuditActorTypeValue,
  type AuditLogDto,
  type BadgeVariant,
  type DataTableColumn,
  type DsarRequestDto,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";

type GovernanceTab = "audit" | "privacy";

function triggerBrowserDownload(content: string, filename: string, contentType: string): void {
  const blob = new Blob([content], { type: contentType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(objectUrl);
}

function actorBadgeVariant(actorType: AuditActorTypeValue): BadgeVariant {
  switch (actorType) {
    case "USER":
      return "brand";
    case "API_KEY":
      return "warning";
    case "MCP_OAUTH":
      return "neutral";
    case "WEBHOOK":
      return "success";
    default:
      return "neutral";
  }
}

function dsarStatusBadgeVariant(status: DsarRequestDto["status"]): BadgeVariant {
  if (status === "COMPLETED") return "success";
  if (status === "FAILED") return "danger";
  return "brand";
}

export default function AuditLogsPage() {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();
  const { activeOrg } = useTenant();

  const isOrgAdmin = activeOrg.role === "OWNER" || activeOrg.role === "ADMIN";

  const [tab, setTab] = useState<GovernanceTab>("audit");

  // Audit Trail filters & inspector
  const [page, setPage] = useState(1);
  const [actionFilter, setActionFilter] = useState("");
  const [actorTypeFilter, setActorTypeFilter] = useState<AuditActorTypeValue | "">("");
  const [resourceTypeFilter, setResourceTypeFilter] = useState("");
  const [exportingFormat, setExportingFormat] = useState<"csv" | "ndjson" | null>(null);
  const [selectedLog, setSelectedLog] = useState<AuditLogDto | null>(null);

  // GDPR DSAR state
  const [exportEmail, setExportEmail] = useState("");
  const [runningExport, setRunningExport] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const [eraseDialogOpen, setEraseDialogOpen] = useState(false);
  const [eraseEmail, setEraseEmail] = useState("");
  const [eraseConfirmEmail, setEraseConfirmEmail] = useState("");
  const [eraseReason, setEraseReason] = useState("");
  const [runningErase, setRunningErase] = useState(false);

  const {
    data: auditData,
    isLoading: auditLoading,
    error: auditError,
  } = useAuditLogs(
    activeOrg.id,
    {
      page,
      limit: 25,
      action: actionFilter || undefined,
      actorType: actorTypeFilter || undefined,
      resourceType: resourceTypeFilter || undefined,
    },
    isOrgAdmin && tab === "audit",
  );

  const {
    data: dsarData,
    isLoading: dsarLoading,
    mutate: mutateDsar,
  } = useDsarRequests(activeOrg.id, isOrgAdmin && tab === "privacy");

  if (!isOrgAdmin) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">
            Audit Logs &amp; Privacy Governance
          </h1>
          <p className="mt-1 text-sm text-muted">
            Immutable organization audit trail and GDPR Data Subject Access / Erasure workflows.
          </p>
        </div>
        <EmptyState
          icon={<Lock className="h-6 w-6" aria-hidden="true" />}
          title="Administrator access required"
          description="Only organization Owners and Admins can inspect audit trails or execute GDPR data subject requests."
        />
      </div>
    );
  }

  async function handleExportLogs(format: "csv" | "ndjson") {
    setExportingFormat(format);
    try {
      const result = await downloadAuditLogsExport(
        activeOrg.id,
        {
          format,
          action: actionFilter || undefined,
          actorType: actorTypeFilter || undefined,
          resourceType: resourceTypeFilter || undefined,
        },
        apiBaseUrl,
      );
      triggerBrowserDownload(result.text, result.filename, result.contentType);
      toast({
        title: `Audit logs exported (${format.toUpperCase()})`,
        description: `Downloaded ${result.filename}.`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Audit log export failed",
        description: err instanceof ApiError ? err.message : "Unable to export audit logs.",
        variant: "error",
      });
    } finally {
      setExportingFormat(null);
    }
  }

  async function handleDsarExport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = exportEmail.trim();
    if (!trimmed) return;
    setRunningExport(true);
    try {
      const created = await exportDsarData(activeOrg.id, trimmed, apiBaseUrl);
      setExportEmail("");
      await mutateDsar();
      toast({
        title: "GDPR export archive ready",
        description: `Compiled ${created.affectedCredentialsCount} credential(s) and ${created.affectedEventsCount} event/invite record(s).`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "GDPR export failed",
        description: err instanceof ApiError ? err.message : "Unable to generate GDPR export.",
        variant: "error",
      });
    } finally {
      setRunningExport(false);
    }
  }

  async function handleDownloadDsar(requestId: string) {
    setDownloadingId(requestId);
    try {
      const result = await downloadDsarExport(activeOrg.id, requestId, apiBaseUrl);
      triggerBrowserDownload(result.text, result.filename, "application/json; charset=utf-8");
    } catch (err) {
      toast({
        title: "Download unavailable",
        description:
          err instanceof ApiError
            ? err.message
            : "Export archive may have expired after the 7-day retention window.",
        variant: "error",
      });
    } finally {
      setDownloadingId(null);
    }
  }

  async function handleDsarErase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (eraseEmail.trim().toLowerCase() !== eraseConfirmEmail.trim().toLowerCase()) {
      toast({
        title: "Email confirmation mismatch",
        description: "Type the exact recipient email address in both fields to confirm erasure.",
        variant: "error",
      });
      return;
    }

    setRunningErase(true);
    try {
      const result = await eraseDsarData(
        activeOrg.id,
        {
          email: eraseEmail.trim(),
          confirmEmail: eraseConfirmEmail.trim(),
          ...(eraseReason.trim() ? { reason: eraseReason.trim() } : {}),
        },
        apiBaseUrl,
      );
      setEraseDialogOpen(false);
      setEraseEmail("");
      setEraseConfirmEmail("");
      setEraseReason("");
      await mutateDsar();
      toast({
        title: "GDPR erasure completed",
        description: `Anonymized & re-signed ${result.erasedCredentialsCount} credential(s) while preserving cryptographic verification and revocation state.`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "GDPR erasure failed",
        description: err instanceof ApiError ? err.message : "Unable to erase recipient data.",
        variant: "error",
      });
    } finally {
      setRunningErase(false);
    }
  }

  const auditColumns: DataTableColumn<AuditLogDto>[] = [
    {
      key: "createdAt",
      header: "Timestamp",
      cell: (row) => (
        <span className="whitespace-nowrap font-mono text-xs text-muted">
          {new Date(row.createdAt).toLocaleString()}
        </span>
      ),
    },
    {
      key: "action",
      header: "Action",
      cell: (row) => <span className="font-mono text-xs font-medium text-fg">{row.action}</span>,
    },
    {
      key: "actor",
      header: "Actor",
      cell: (row) => (
        <div className="flex flex-col items-start gap-1">
          <Badge variant={actorBadgeVariant(row.actorType)}>{row.actorType}</Badge>
          {row.actorName ? (
            <div className="min-w-0 max-w-[200px]">
              <div className="truncate text-xs font-medium text-fg">{row.actorName}</div>
              {row.actorLabel && row.actorLabel !== row.actorName ? (
                <div className="truncate font-mono text-[11px] text-muted">{row.actorLabel}</div>
              ) : null}
            </div>
          ) : row.actorLabel ? (
            <span className="max-w-[180px] truncate font-mono text-xs text-muted">
              {row.actorLabel}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      key: "resource",
      header: "Resource",
      cell: (row) => (
        <div className="text-xs">
          <div className="font-medium text-fg">{row.resourceType}</div>
          {row.resourceId ? (
            <div className="max-w-[160px] truncate font-mono text-muted">{row.resourceId}</div>
          ) : null}
        </div>
      ),
    },
    {
      key: "inspect",
      header: "Details",
      cell: (row) => (
        <Button size="sm" variant="secondary" onClick={() => setSelectedLog(row)}>
          Inspect
        </Button>
      ),
    },
  ];

  const dsarColumns: DataTableColumn<DsarRequestDto>[] = [
    {
      key: "createdAt",
      header: "Requested",
      cell: (row) => (
        <span className="whitespace-nowrap font-mono text-xs text-muted">
          {new Date(row.createdAt).toLocaleString()}
        </span>
      ),
    },
    {
      key: "type",
      header: "Type",
      cell: (row) => (
        <Badge variant={row.type === "ERASURE" ? "danger" : "brand"}>{row.type}</Badge>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant={dsarStatusBadgeVariant(row.status)}>{row.status}</Badge>,
    },
    {
      key: "subjectEmailHash",
      header: "Subject Hash (SHA-256)",
      cell: (row) => (
        <span className="font-mono text-xs text-muted" title={row.subjectEmailHash}>
          {row.subjectEmailHash.slice(0, 16)}…
        </span>
      ),
    },
    {
      key: "counts",
      header: "Records",
      cell: (row) => (
        <span className="text-xs text-fg">
          {row.affectedCredentialsCount} cred(s), {row.affectedEventsCount} event(s)
        </span>
      ),
    },
    {
      key: "actions",
      header: "Archive",
      cell: (row) =>
        row.hasDownloadableExport ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={downloadingId === row.id}
            onClick={() => void handleDownloadDsar(row.id)}
          >
            <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            {downloadingId === row.id ? "Decrypting…" : "Download JSON"}
          </Button>
        ) : (
          <span className="text-xs text-muted">—</span>
        ),
    },
  ];

  const totalPages = auditData ? Math.max(1, Math.ceil(auditData.total / auditData.limit)) : 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">
            Audit Logs &amp; Privacy Governance
          </h1>
          <p className="mt-1 text-sm text-muted">
            Append-only organization audit trail and GDPR Articles 15 &amp; 17 OBv3-safe workflows.
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-border bg-surface p-1" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "audit"}
            onClick={() => setTab("audit")}
            className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              tab === "audit" ? "bg-brand text-white" : "text-muted hover:text-fg"
            }`}
          >
            Audit Trail
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "privacy"}
            onClick={() => setTab("privacy")}
            className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              tab === "privacy" ? "bg-brand text-white" : "text-muted hover:text-fg"
            }`}
          >
            GDPR / Privacy (DSAR)
          </button>
        </div>
      </div>

      {tab === "audit" ? (
        <div className="space-y-4">
          <div className="grid gap-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-4">
            <Input
              label="Action"
              placeholder="e.g. credential.revoked"
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value);
                setPage(1);
              }}
            />
            <Select
              label="Actor Type"
              value={actorTypeFilter}
              onChange={(e) => {
                setActorTypeFilter(e.target.value as AuditActorTypeValue | "");
                setPage(1);
              }}
              options={[
                { value: "", label: "All actors" },
                ...ALL_AUDIT_ACTOR_TYPES.map((t) => ({ value: t, label: t })),
              ]}
            />
            <Input
              label="Resource Type"
              placeholder="e.g. credential, api_key"
              value={resourceTypeFilter}
              onChange={(e) => {
                setResourceTypeFilter(e.target.value);
                setPage(1);
              }}
            />
            <div className="flex items-end gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={exportingFormat !== null}
                onClick={() => void handleExportLogs("csv")}
              >
                <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                {exportingFormat === "csv" ? "Exporting…" : "CSV"}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={exportingFormat !== null}
                onClick={() => void handleExportLogs("ndjson")}
              >
                <FileJson className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                {exportingFormat === "ndjson" ? "Exporting…" : "NDJSON"}
              </Button>
            </div>
          </div>

          {auditError ? (
            <EmptyState
              icon={<ShieldAlert className="h-6 w-6" aria-hidden="true" />}
              title="Unable to load audit trail"
              description={auditError.message}
            />
          ) : (
            <DataTable
              columns={auditColumns}
              data={auditData?.items ?? []}
              rowKey={(row) => row.id}
              loading={auditLoading}
              emptyState={
                <EmptyState
                  icon={<ShieldCheck className="h-6 w-6" aria-hidden="true" />}
                  title="No audit events matched"
                  description="Organization mutations will appear here automatically."
                />
              }
            />
          )}

          {auditData && auditData.total > auditData.limit ? (
            <div className="flex items-center justify-between text-sm text-muted">
              <span>
                Page {auditData.page} of {totalPages} ({auditData.total} events)
              </span>
              <div className="flex gap-2">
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
          ) : null}
        </div>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 lg:grid-cols-2">
            <form
              onSubmit={(e) => void handleDsarExport(e)}
              className="space-y-4 rounded-xl border border-border bg-surface p-5"
            >
              <div>
                <h2 className="text-base font-semibold text-fg">
                  Article 15 — Recipient Data Export (DSAR)
                </h2>
                <p className="mt-1 text-xs text-muted">
                  Compiles organization-scoped credentials, engagement timestamps, LMS events, and
                  invites into an encrypted private archive downloadable for 7 days.
                </p>
              </div>
              <Input
                label="Recipient Email"
                type="email"
                required
                placeholder="learner@example.edu"
                value={exportEmail}
                onChange={(e) => setExportEmail(e.target.value)}
              />
              <Button type="submit" disabled={runningExport}>
                <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {runningExport ? "Generating Encrypted Archive…" : "Generate GDPR Export"}
              </Button>
            </form>

            <div className="space-y-4 rounded-xl border border-danger/30 bg-surface p-5">
              <div>
                <h2 className="text-base font-semibold text-fg">
                  Article 17 — OBv3-Safe Right to Erasure
                </h2>
                <p className="mt-1 text-xs text-muted">
                  Irreversibly scrubs plaintext recipient PII, deletes rendered artifacts, and
                  cryptographically re-signs OBv3 envelopes as Redacted Recipient while preserving
                  public verification and Bitstring Status List revocation state.
                </p>
              </div>
              <Button variant="danger" onClick={() => setEraseDialogOpen(true)}>
                <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Erase Recipient Personal Data…
              </Button>
            </div>
          </div>

          <div className="space-y-3">
            <h2 className="text-base font-semibold text-fg">DSAR Request History</h2>
            <DataTable
              columns={dsarColumns}
              data={dsarData?.items ?? []}
              rowKey={(row) => row.id}
              loading={dsarLoading}
              emptyState={
                <EmptyState
                  icon={<ShieldCheck className="h-6 w-6" aria-hidden="true" />}
                  title="No DSAR requests yet"
                  description="Export and erasure history is tracked here using SHA-256 subject email hashes only."
                />
              }
            />
          </div>
        </div>
      )}

      <Dialog
        open={selectedLog !== null}
        onClose={() => setSelectedLog(null)}
        title={selectedLog ? `Audit Event: ${selectedLog.action}` : "Audit Event"}
      >
        {selectedLog ? (
          <div className="space-y-3 text-xs">
            <dl className="grid grid-cols-2 gap-2">
              <div>
                <dt className="text-muted">Event ID</dt>
                <dd className="font-mono text-fg">{selectedLog.id}</dd>
              </div>
              <div>
                <dt className="text-muted">Timestamp</dt>
                <dd className="font-mono text-fg">{selectedLog.createdAt}</dd>
              </div>
              <div>
                <dt className="text-muted">Actor</dt>
                <dd className="text-fg">
                  <span className="font-mono">{selectedLog.actorType}</span>{" "}
                  {selectedLog.actorName ? (
                    <>
                      <span className="font-medium">{selectedLog.actorName}</span>
                      {selectedLog.actorLabel &&
                      selectedLog.actorLabel !== selectedLog.actorName ? (
                        <span className="ml-1 font-mono text-muted">
                          ({selectedLog.actorLabel})
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span className="font-mono">
                      {selectedLog.actorLabel ?? selectedLog.actorId ?? ""}
                    </span>
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-muted">Keyed IP Hash</dt>
                <dd className="truncate font-mono text-fg">{selectedLog.ipHash ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-muted">Request ID</dt>
                <dd className="truncate font-mono text-fg">{selectedLog.requestId ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-muted">Trace ID</dt>
                <dd className="truncate font-mono text-fg">{selectedLog.traceId ?? "—"}</dd>
              </div>
            </dl>
            <div>
              <div className="mb-1 text-muted">Redacted Metadata</div>
              <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-bg p-3 font-mono text-xs text-fg">
                {JSON.stringify(selectedLog.metadataJson ?? {}, null, 2)}
              </pre>
            </div>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={eraseDialogOpen}
        onClose={() => setEraseDialogOpen(false)}
        title="Confirm Irreversible GDPR Erasure"
      >
        <form onSubmit={(e) => void handleDsarErase(e)} className="space-y-4">
          <p className="text-xs text-muted">
            This permanently redacts recipient PII across all organization credentials, LMS events,
            batch error previews, and pending invites. Credentials remain cryptographically
            verifiable as Redacted Recipient without altering revocation state.
          </p>
          <Input
            label="Recipient Email"
            type="email"
            required
            placeholder="learner@example.edu"
            value={eraseEmail}
            onChange={(e) => setEraseEmail(e.target.value)}
          />
          <Input
            label="Confirm Recipient Email"
            type="email"
            required
            placeholder="Re-enter exact email address"
            value={eraseConfirmEmail}
            onChange={(e) => setEraseConfirmEmail(e.target.value)}
          />
          <Input
            label="Reason (optional)"
            placeholder="GDPR Article 17 data subject erasure request"
            value={eraseReason}
            onChange={(e) => setEraseReason(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setEraseDialogOpen(false)}
              disabled={runningErase}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="danger"
              disabled={
                runningErase ||
                !eraseEmail.trim() ||
                eraseEmail.trim().toLowerCase() !== eraseConfirmEmail.trim().toLowerCase()
              }
            >
              {runningErase ? "Erasing & Re-Signing…" : "Confirm Erasure"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
