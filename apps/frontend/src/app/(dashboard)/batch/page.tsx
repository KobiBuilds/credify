"use client";

import {
  Suspense,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from "react";
import { useSearchParams } from "next/navigation";
import {
  ApiError,
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Input,
  Select,
  dispatchRosterPreflight,
  downloadRosterErrorsCsv,
  fetchRosterRowPreview,
  patchRosterRow,
  updateRosterMapping,
  uploadRosterPreflight,
  useAchievements,
  useBatches,
  useBatchStatus,
  useDesigns,
  useRosterPreflight,
  useRosterRows,
  useToast,
  useVariables,
  type BatchStatusValue,
  type DataTableColumn,
  type DesignPreviewResponseDto,
  type IssuanceBatchDto,
  type RosterColumnMappingDto,
  type RosterNormalizedRowDto,
  type RosterTargetField,
} from "@credify/react-shared";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  FileSpreadsheet,
  Pencil,
  Send,
  Upload,
} from "lucide-react";
import { useTenant } from "../../../context/tenant-context";

const STATIC_TARGET_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "Ignore (Unmapped)" },
  { value: "recipientName", label: "Recipient Name (required)" },
  { value: "recipientEmail", label: "Recipient Email (required)" },
  { value: "achievementName", label: "Achievement / Course Name" },
  { value: "achievementDescription", label: "Achievement Description" },
  { value: "achievementCriteriaNarrative", label: "Criteria Narrative" },
  { value: "achievementImageUrl", label: "Achievement Image URL" },
  { value: "expiresAt", label: "Expiration Date" },
  { value: "sendRecipientEmail", label: "Send Recipient Email (true/false)" },
];

function matchBadge(source: RosterColumnMappingDto["matchSource"], confidence: number) {
  switch (source) {
    case "exact":
      return <Badge variant="success">Exact (100%)</Badge>;
    case "synonym":
      return <Badge variant="brand">Synonym ({Math.round(confidence * 100)}%)</Badge>;
    case "fuzzy":
      return <Badge variant="warning">Fuzzy ({Math.round(confidence * 100)}%)</Badge>;
    case "manual":
      return <Badge variant="brand">Manual</Badge>;
    default:
      return <Badge variant="neutral">Unmapped</Badge>;
  }
}

function severityBadge(severity: RosterNormalizedRowDto["severity"]) {
  if (severity === "error") return <Badge variant="danger">Error</Badge>;
  if (severity === "warning") return <Badge variant="warning">Warning</Badge>;
  return <Badge variant="success">Valid</Badge>;
}

function batchStatusBadge(status: BatchStatusValue) {
  if (status === "COMPLETED") return <Badge variant="success">COMPLETED</Badge>;
  if (status === "PARTIAL_FAILURE") return <Badge variant="warning">PARTIAL FAILURE</Badge>;
  if (status === "FAILED") return <Badge variant="danger">FAILED</Badge>;
  if (status === "PROCESSING") return <Badge variant="brand">PROCESSING</Badge>;
  return <Badge variant="neutral">QUEUED</Badge>;
}

function BatchStudioPageContent() {
  const searchParams = useSearchParams();
  const initialAchievementId = searchParams.get("achievementId") ?? "";

  const { activeOrg, activeWorkspace } = useTenant();
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const orgId = activeOrg?.id ?? null;
  const workspaceId = activeWorkspace?.id ?? null;
  const canWrite =
    activeOrg?.role === "OWNER" ||
    activeOrg?.role === "ADMIN" ||
    activeWorkspace?.role === "OWNER" ||
    activeWorkspace?.role === "ADMIN" ||
    activeWorkspace?.role === "MEMBER";

  const achievementsQuery = useAchievements(orgId, workspaceId, Boolean(orgId && workspaceId));
  const designsQuery = useDesigns(orgId, workspaceId, undefined, Boolean(orgId && workspaceId));
  const batchesQuery = useBatches(
    orgId,
    workspaceId,
    { page: 1, limit: 10 },
    Boolean(orgId && workspaceId),
  );

  // Step 1: Upload
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDraggingDropzone, setIsDraggingDropzone] = useState(false);
  const [selectedAchievementId, setSelectedAchievementId] = useState(initialAchievementId);
  const [isTestMode, setIsTestMode] = useState(false);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (initialAchievementId && !selectedAchievementId) {
      setSelectedAchievementId(initialAchievementId);
    }
  }, [initialAchievementId, selectedAchievementId]);

  // Active preflight & steps
  const [activeStep, setActiveStep] = useState<1 | 2 | 3 | 4>(1);
  const [preflightId, setPreflightId] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState<"all" | "error" | "warning" | "valid">(
    "all",
  );
  const [searchTerm, setSearchTerm] = useState("");
  const [rowsPage, setRowsPage] = useState(1);

  const preflightQuery = useRosterPreflight(
    orgId,
    workspaceId,
    preflightId,
    Boolean(orgId && workspaceId && preflightId),
  );
  const rowsQuery = useRosterRows(
    orgId,
    workspaceId,
    preflightId,
    { severity: severityFilter, search: searchTerm, page: rowsPage, limit: 25 },
    Boolean(orgId && workspaceId && preflightId && activeStep >= 3),
  );

  const rowsTotal = rowsQuery.data?.total ?? 0;
  const rowsLimit = rowsQuery.data?.limit ?? 25;
  const rowsTotalPages = Math.max(1, Math.ceil(rowsTotal / rowsLimit));
  const displayRowsPage = Math.max(1, Math.min(rowsPage, rowsTotalPages));

  // Automatically clamp rowsPage whenever inline fixes or filter changes shrink totalPages (F045 AC-1)
  useEffect(() => {
    if (rowsQuery.data && rowsPage > rowsTotalPages) {
      setRowsPage(rowsTotalPages);
    }
  }, [rowsPage, rowsTotalPages, rowsQuery.data]);

  // Step 2: Mapping overrides
  const [updatingMapping, setUpdatingMapping] = useState(false);

  // Step 3: Inline row edit & on-demand preview
  const [editingRow, setEditingRow] = useState<RosterNormalizedRowDto | null>(null);
  const [editName, setEditName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editAchievement, setEditAchievement] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editExpiresAt, setEditExpiresAt] = useState("");
  const [savingRow, setSavingRow] = useState(false);

  const [previewModal, setPreviewModal] = useState<{
    rowIndex: number;
    preview: DesignPreviewResponseDto;
  } | null>(null);
  const [loadingPreviewRow, setLoadingPreviewRow] = useState<number | null>(null);
  const [downloadingErrors, setDownloadingErrors] = useState(false);

  // Step 4: Dispatch & live progress
  const [skipInvalidRows, setSkipInvalidRows] = useState(false);
  const [deduplicateEmails, setDeduplicateEmails] = useState(true);
  const [sendRecipientEmail, setSendRecipientEmail] = useState(true);
  const [scheduledValidFrom, setScheduledValidFrom] = useState("");
  const [dispatching, setDispatching] = useState(false);
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);

  const activeBatchQuery = useBatchStatus(
    orgId,
    workspaceId,
    activeBatchId,
    Boolean(orgId && workspaceId && activeBatchId),
    1500,
  );

  const achievements = useMemo(
    () => achievementsQuery.data?.items ?? [],
    [achievementsQuery.data?.items],
  );
  const designs = useMemo(() => designsQuery.data?.items ?? [], [designsQuery.data?.items]);
  const preflight = preflightQuery.data ?? null;

  const targetFieldOptions = useMemo(() => {
    const selectedAch = achievements.find(
      (a) => a.id === (preflight?.achievementId ?? selectedAchievementId),
    );
    const customKeys = new Set<string>();
    const attachedDesignIds = [selectedAch?.certificateDesignId, selectedAch?.badgeDesignId].filter(
      (id): id is string => Boolean(id),
    );
    const regex = /\{\{\s*custom\.([a-zA-Z0-9_-]+)\s*\}\}/g;
    for (const designId of attachedDesignIds) {
      const design = designs.find((d) => d.id === designId);
      if (design && Array.isArray(design.elements)) {
        for (const el of design.elements) {
          if (el.type === "text" && typeof el.binding === "string") {
            for (const m of el.binding.matchAll(regex)) {
              if (m[1]) customKeys.add(m[1]);
            }
          }
        }
      }
    }
    return [
      ...STATIC_TARGET_OPTIONS,
      ...Array.from(customKeys).map((k) => ({
        value: `customFields.${k}`,
        label: `Custom Field: ${k}`,
      })),
    ];
  }, [achievements, designs, preflight?.achievementId, selectedAchievementId]);

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    setSelectedFile(file);
  }

  async function handleAnalyzeRoster(e: FormEvent) {
    e.preventDefault();
    if (!orgId || !workspaceId || !selectedFile) return;
    setUploading(true);
    try {
      const res = await uploadRosterPreflight(
        orgId,
        workspaceId,
        {
          file: selectedFile,
          achievementId: selectedAchievementId || undefined,
          isTest: isTestMode,
        },
        apiBaseUrl,
      );
      setPreflightId(res.id);
      setActiveStep(2);
      setRowsPage(1);
      await preflightQuery.mutate(res, false);
      toast({
        title: "Roster analyzed",
        description: `Parsed ${res.summary.totalRows} row(s): ${res.summary.validCount} valid, ${res.summary.warningCount} warning(s), ${res.summary.errorCount} error(s).`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Roster analysis failed",
        description: err instanceof Error ? err.message : "Could not parse roster file.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setUploading(false);
    }
  }

  async function handleMappingChange(columnIndex: number, nextTarget: string) {
    if (!orgId || !workspaceId || !preflight) return;
    setUpdatingMapping(true);
    try {
      const updatedMappings = preflight.mappings.map((m) => ({
        columnIndex: m.columnIndex,
        sourceHeader: m.sourceHeader,
        targetField: (m.columnIndex === columnIndex
          ? nextTarget || null
          : m.targetField) as RosterTargetField,
      }));
      const res = await updateRosterMapping(
        orgId,
        workspaceId,
        preflight.id,
        {
          achievementId: preflight.achievementId,
          mappings: updatedMappings,
        },
        apiBaseUrl,
      );
      await preflightQuery.mutate(res, false);
      await rowsQuery.mutate();
      toast({ title: "Column mapping updated", variant: "success" });
    } catch (err) {
      toast({
        title: "Could not update mapping",
        description: err instanceof Error ? err.message : "Mapping conflict.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setUpdatingMapping(false);
    }
  }

  function openEditRowDialog(row: RosterNormalizedRowDto) {
    setEditingRow(row);
    setEditName(row.recipientName);
    setEditEmail(row.recipientEmail);
    setEditAchievement(row.achievementName);
    setEditDescription(row.achievementDescription);
    setEditExpiresAt(row.rawExpiresAt ?? row.expiresAt ?? "");
  }

  async function handleSaveRowFix(e: FormEvent) {
    e.preventDefault();
    if (!orgId || !workspaceId || !preflight || !editingRow) return;
    setSavingRow(true);
    try {
      await patchRosterRow(
        orgId,
        workspaceId,
        preflight.id,
        editingRow.rowIndex,
        {
          recipientName: editName.trim(),
          recipientEmail: editEmail.trim(),
          achievementName: editAchievement.trim(),
          achievementDescription: editDescription.trim(),
          expiresAt: editExpiresAt.trim() ? editExpiresAt.trim() : null,
        },
        apiBaseUrl,
      );
      setEditingRow(null);
      await Promise.all([preflightQuery.mutate(), rowsQuery.mutate()]);
      toast({ title: `Row #${editingRow.rowIndex + 1} updated`, variant: "success" });
    } catch (err) {
      toast({
        title: "Could not update row",
        description: err instanceof Error ? err.message : "Failed to save inline override.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setSavingRow(false);
    }
  }

  async function handlePreviewRow(rowIndex: number) {
    if (!orgId || !workspaceId || !preflight) return;
    setLoadingPreviewRow(rowIndex);
    try {
      const preview = await fetchRosterRowPreview(
        orgId,
        workspaceId,
        preflight.id,
        rowIndex,
        "svg",
        apiBaseUrl,
      );
      setPreviewModal({ rowIndex, preview });
    } catch (err) {
      toast({
        title: "Preview failed",
        description: err instanceof Error ? err.message : "Could not render row preview.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setLoadingPreviewRow(null);
    }
  }

  async function handleDownloadErrorsCsv() {
    if (!orgId || !workspaceId || !preflight) return;
    setDownloadingErrors(true);
    try {
      const { blob, filename } = await downloadRosterErrorsCsv(
        orgId,
        workspaceId,
        preflight.id,
        apiBaseUrl,
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast({ title: `Downloaded ${filename}`, variant: "success" });
    } catch (err) {
      toast({
        title: "Download failed",
        description: err instanceof Error ? err.message : "Could not export errors CSV.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setDownloadingErrors(false);
    }
  }

  async function handleDispatchBatch() {
    if (!orgId || !workspaceId || !preflight) return;
    const trimmedValidFrom = scheduledValidFrom.trim();
    const parsedValidFrom = trimmedValidFrom
      ? new Date(trimmedValidFrom.endsWith("Z") ? trimmedValidFrom : `${trimmedValidFrom}Z`)
      : null;
    if (parsedValidFrom && Number.isNaN(parsedValidFrom.getTime())) {
      toast({
        title: "Invalid Valid From date",
        description: "Enter a valid UTC date and time for scheduled activation.",
        variant: "error",
      });
      return;
    }

    setDispatching(true);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `dispatch-${preflight.id}-${Date.now()}`;
      const res = await dispatchRosterPreflight(
        orgId,
        workspaceId,
        preflight.id,
        {
          skipInvalidRows,
          deduplicateEmails,
          sendRecipientEmail,
          ...(parsedValidFrom ? { validFrom: parsedValidFrom.toISOString() } : {}),
        },
        { idempotencyKey, baseUrl: apiBaseUrl },
      );
      setActiveBatchId(res.batchId);
      setActiveStep(4);
      await Promise.all([preflightQuery.mutate(), batchesQuery.mutate()]);
      toast({
        title: "Batch dispatched",
        description: `Queued ${res.totalCount} credential(s) for issuance.`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Batch dispatch failed",
        description: err instanceof Error ? err.message : "Could not dispatch roster.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
        action:
          err instanceof ApiError && err.statusCode === 402
            ? { label: "View Billing", href: "/billing?tab=plans" }
            : undefined,
      });
    } finally {
      setDispatching(false);
    }
  }

  const rowColumns: DataTableColumn<RosterNormalizedRowDto>[] = [
    {
      key: "rowIndex",
      header: "#",
      cell: (row) => <span className="font-mono text-xs text-muted">{row.rowIndex + 1}</span>,
    },
    {
      key: "severity",
      header: "Status",
      cell: (row) => (
        <div className="flex items-center gap-1.5">
          {severityBadge(row.severity)}
          {row.hasInlineOverride ? <Badge variant="brand">Edited</Badge> : null}
        </div>
      ),
    },
    {
      key: "recipient",
      header: "Recipient",
      cell: (row) => (
        <div>
          <p className="font-medium text-fg">{row.recipientName || "(missing)"}</p>
          <p className="text-xs text-muted">{row.recipientEmail || "(missing email)"}</p>
        </div>
      ),
    },
    {
      key: "achievement",
      header: "Achievement",
      cell: (row) => (
        <div>
          <p className="text-sm text-fg">{row.achievementName || "(missing)"}</p>
          {row.expiresAt ? (
            <p className="text-xs text-muted">Expires {row.expiresAt.slice(0, 10)}</p>
          ) : null}
        </div>
      ),
    },
    {
      key: "issues",
      header: "Issues / Warnings",
      cell: (row) =>
        row.issues.length === 0 ? (
          <span className="text-xs text-muted">None</span>
        ) : (
          <ul className="space-y-0.5 text-xs">
            {row.issues.map((issue, idx) => (
              <li
                key={`${issue.code}-${idx}`}
                className={issue.severity === "error" ? "text-danger" : "text-warning"}
              >
                {issue.message}
              </li>
            ))}
          </ul>
        ),
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      cell: (row) => (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            loading={loadingPreviewRow === row.rowIndex}
            onClick={() => void handlePreviewRow(row.rowIndex)}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            Preview
          </Button>
          {canWrite && preflight?.status === "STAGED" ? (
            <Button size="sm" variant="secondary" onClick={() => openEditRowDialog(row)}>
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              Edit
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  const batchColumns: DataTableColumn<IssuanceBatchDto>[] = [
    {
      key: "file",
      header: "Source / Batch",
      cell: (row) => (
        <div>
          <p className="font-medium text-fg">{row.sourceFileName || "JSON API Batch"}</p>
          <p className="font-mono text-xs text-muted">{row.id.slice(0, 8)}…</p>
        </div>
      ),
    },
    {
      key: "mode",
      header: "Mode",
      cell: (row) =>
        row.isTest ? <Badge variant="warning">TEST</Badge> : <Badge variant="brand">LIVE</Badge>,
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => batchStatusBadge(row.status),
    },
    {
      key: "progress",
      header: "Progress",
      cell: (row) => (
        <span className="font-mono text-xs text-fg">
          {row.processedCount} / {row.totalCount}
          {row.failedCount > 0 ? ` (${row.failedCount} failed)` : ""}
        </span>
      ),
    },
    {
      key: "createdAt",
      header: "Created",
      cell: (row) => (
        <span className="text-xs text-muted">{row.createdAt.slice(0, 19).replace("T", " ")}</span>
      ),
    },
  ];

  const activeBatch = activeBatchQuery.data ?? null;
  const activeBatchStatus = activeBatch?.status ?? null;

  useEffect(() => {
    if (
      activeBatchStatus === "COMPLETED" ||
      activeBatchStatus === "PARTIAL_FAILURE" ||
      activeBatchStatus === "FAILED"
    ) {
      void batchesQuery.mutate();
    }
  }, [activeBatchStatus, batchesQuery]);

  function handleDropzoneDragOver(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    if (canWrite) setIsDraggingDropzone(true);
  }

  function handleDropzoneDragLeave(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDraggingDropzone(false);
    }
  }

  function handleDropzoneDrop(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setIsDraggingDropzone(false);
    if (!canWrite) return;
    const dropped = e.dataTransfer.files?.[0] ?? null;
    if (dropped) {
      setSelectedFile(dropped);
    }
  }

  const progressPct =
    activeBatch && activeBatch.totalCount > 0
      ? Math.min(
          100,
          Math.round(
            ((activeBatch.processedCount + activeBatch.failedCount) / activeBatch.totalCount) * 100,
          ),
        )
      : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-fg">Batch Studio</h1>
          <p className="mt-1 text-sm text-muted">
            Upload CSV or XLSX rosters (up to 5,000 rows), review automatic column mappings and
            instant layout overflow previews, fix rows inline, and dispatch at scale.
          </p>
        </div>
        {preflight ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setPreflightId(null);
              setSelectedFile(null);
              setActiveBatchId(null);
              setActiveStep(1);
            }}
          >
            Start New Roster
          </Button>
        ) : null}
      </div>

      {/* 4-Step Indicator */}
      <nav aria-label="Batch Studio steps" className="grid gap-2 sm:grid-cols-4">
        {[
          { step: 1 as const, label: "1. Upload & Credential" },
          { step: 2 as const, label: "2. Map Columns" },
          { step: 3 as const, label: "3. Review & Fix" },
          { step: 4 as const, label: "4. Dispatch & Progress" },
        ].map((item) => {
          const disabled = item.step > 1 && !preflight;
          return (
            <button
              key={item.step}
              type="button"
              disabled={disabled}
              onClick={() => setActiveStep(item.step)}
              className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition ${
                activeStep === item.step
                  ? "border-brand bg-brand/10 text-brand"
                  : "border-border bg-surface text-muted hover:text-fg disabled:opacity-50"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Step 1: Upload & Credential */}
      {activeStep === 1 ? (
        <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Upload className="h-5 w-5 text-brand" aria-hidden="true" />
              <h2 className="text-lg font-semibold text-fg">Step 1 — Upload CSV or XLSX Roster</h2>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="download-sample-csv-button"
              onClick={() => {
                const sampleCsv = [
                  "recipientName,recipientEmail,achievementName,achievementDescription,expiresAt",
                  "Ada Lovelace,ada@example.edu,Distributed Systems Certificate,Completed the Distributed Systems Engineering curriculum.,2029-12-31",
                  "Grace Hopper,grace@example.edu,Distributed Systems Certificate,Completed the Distributed Systems Engineering curriculum.,2029-12-31",
                ].join("\n");
                const blob = new Blob([`${sampleCsv}\n`], { type: "text/csv;charset=utf-8" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = "credify-sample-roster.csv";
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
              }}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download Sample CSV
            </Button>
          </div>

          <form onSubmit={handleAnalyzeRoster} className="space-y-4">
            <label
              htmlFor="roster-file-input"
              onDragOver={handleDropzoneDragOver}
              onDragLeave={handleDropzoneDragLeave}
              onDrop={handleDropzoneDrop}
              data-testid="roster-dropzone"
              className={`group flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-7 text-center transition-colors focus-within:ring-2 focus-within:ring-brand ${
                !canWrite
                  ? "cursor-not-allowed border-border bg-bg/60 opacity-60"
                  : isDraggingDropzone
                    ? "cursor-pointer border-brand bg-brand/5"
                    : "cursor-pointer border-border bg-bg hover:border-brand/70 hover:bg-surface-elevated/40"
              }`}
            >
              <span
                className={`flex h-11 w-11 items-center justify-center rounded-full border border-border bg-surface text-brand shadow-xs ${
                  canWrite ? "transition-transform group-hover:scale-105" : ""
                }`}
              >
                <FileSpreadsheet className="h-5 w-5" aria-hidden="true" />
              </span>
              <span className="text-sm font-semibold text-fg">
                {selectedFile
                  ? "Click or drop to replace roster file"
                  : "Click to choose a CSV or XLSX file, or drag and drop"}
              </span>
              <span className="text-xs text-muted">
                Supports .csv and .xlsx up to 10 MB / 5,000 rows
              </span>
              <input
                id="roster-file-input"
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={handleFileChange}
                disabled={!canWrite}
                className="sr-only"
              />
              {selectedFile ? (
                <span className="mt-1 inline-flex items-center gap-2 rounded-full border border-brand/30 bg-brand/10 px-3 py-1 text-xs font-medium text-brand">
                  <span className="font-mono">{selectedFile.name}</span>
                  <span className="text-muted">({(selectedFile.size / 1024).toFixed(1)} KB)</span>
                </span>
              ) : (
                <span className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-fg shadow-xs">
                  <Upload className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
                  Browse files
                </span>
              )}
            </label>

            <div className="grid gap-4 md:grid-cols-2">
              <Select
                label="Credential (optional)"
                value={selectedAchievementId}
                onChange={(e) => setSelectedAchievementId(e.target.value)}
                options={[
                  { value: "", label: "Ad-hoc (columns provide achievement details)" },
                  ...achievements.map((a) => ({ value: a.id, label: a.name })),
                ]}
                disabled={!canWrite}
              />
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 text-sm text-fg">
                  <input
                    type="checkbox"
                    checked={isTestMode}
                    onChange={(e) => setIsTestMode(e.target.checked)}
                    disabled={!canWrite}
                    className="h-4 w-4 rounded border-border"
                  />
                  Test Mode (sandbox issuance — zero emails, zero Cloud quota)
                </label>
              </div>
            </div>

            {canWrite ? (
              <Button type="submit" loading={uploading} disabled={!selectedFile}>
                Analyze Roster
              </Button>
            ) : (
              <p className="text-xs text-muted">
                Write permission in this workspace is required to upload and dispatch batches.
              </p>
            )}
          </form>
        </section>
      ) : null}

      {/* Step 2: Fuzzy Column Mapping */}
      {activeStep === 2 && preflight ? (
        <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold text-fg">Step 2 — Fuzzy Column Mapping</h2>
              <p className="text-xs text-muted">
                Review auto-detected header mappings for{" "}
                <span className="font-mono text-fg">{preflight.fileName}</span> and adjust any
                column before validation.
              </p>
            </div>
            <Button onClick={() => setActiveStep(3)}>Continue to Review &amp; Previews</Button>
          </div>

          <div
            tabIndex={0}
            className="overflow-x-auto rounded-lg border border-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          >
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-surface-elevated text-muted">
                <tr>
                  <th className="px-3 py-2">Source Column</th>
                  <th className="px-3 py-2">Sample Values</th>
                  <th className="px-3 py-2">Match Confidence</th>
                  <th className="px-3 py-2">Mapped Credify Field</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {preflight.mappings.map((m) => (
                  <tr key={m.columnIndex}>
                    <td className="px-3 py-2 font-mono font-medium text-fg">{m.sourceHeader}</td>
                    <td className="px-3 py-2 text-muted">
                      {m.sampleValues.length > 0 ? m.sampleValues.join(" · ") : "—"}
                    </td>
                    <td className="px-3 py-2">{matchBadge(m.matchSource, m.confidence)}</td>
                    <td className="px-3 py-2 min-w-[220px]">
                      <Select
                        aria-label={`Map column ${m.sourceHeader}`}
                        value={m.targetField ?? ""}
                        onChange={(e) => void handleMappingChange(m.columnIndex, e.target.value)}
                        options={targetFieldOptions}
                        disabled={!canWrite || updatingMapping || preflight.status !== "STAGED"}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* Step 3: Review, Overflow Previews & Inline Fixes */}
      {activeStep === 3 && preflight ? (
        <section className="space-y-4">
          {/* Summary KPI Strip */}
          <div className="grid gap-3 sm:grid-cols-5">
            <div className="rounded-xl border border-border bg-surface p-3">
              <p className="text-xs text-muted">Valid Rows</p>
              <p className="mt-1 text-xl font-semibold text-success">
                {preflight.summary.validCount}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-surface p-3">
              <p className="text-xs text-muted">Warnings</p>
              <p className="mt-1 text-xl font-semibold text-warning">
                {preflight.summary.warningCount}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-surface p-3">
              <p className="text-xs text-muted">Errors</p>
              <p className="mt-1 text-xl font-semibold text-danger">
                {preflight.summary.errorCount}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-surface p-3">
              <p className="text-xs text-muted">Duplicate Emails</p>
              <p className="mt-1 text-xl font-semibold text-fg">
                {preflight.summary.duplicateEmailCount}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-surface p-3">
              <p className="text-xs text-muted">Layout Overflows</p>
              <p className="mt-1 text-xl font-semibold text-fg">
                {preflight.summary.overflowRowCount}
              </p>
            </div>
          </div>

          {/* Overflow Preview Gallery */}
          {preflight.overflowPreviews.length > 0 ? (
            <div className="rounded-xl border border-border bg-surface p-5 space-y-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-warning" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-fg">
                  Worst-Case Zero-Chromium Overflow Previews
                </h2>
              </div>
              <div className="grid gap-4 md:grid-cols-3">
                {preflight.overflowPreviews.map((prev) => (
                  <div
                    key={prev.rowIndex}
                    className="rounded-lg border border-border bg-bg p-3 space-y-2"
                  >
                    <img
                      src={prev.previewDataUrl}
                      alt={`Overflow preview for ${prev.recipientName}`}
                      className="w-full rounded border border-border bg-white object-contain"
                    />
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-medium text-fg">
                        Row #{prev.rowIndex + 1}: {prev.recipientName}
                      </span>
                      {prev.warnings.length > 0 ? (
                        <Badge variant="warning">{prev.warnings.length} warning(s)</Badge>
                      ) : (
                        <Badge variant="success">Fits cleanly</Badge>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* Filterable Row Table */}
          <div className="rounded-xl border border-border bg-surface p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {(["all", "error", "warning", "valid"] as const).map((sev) => (
                  <Button
                    key={sev}
                    size="sm"
                    variant={severityFilter === sev ? "primary" : "secondary"}
                    onClick={() => {
                      setSeverityFilter(sev);
                      setRowsPage(1);
                    }}
                  >
                    {sev.toUpperCase()}
                  </Button>
                ))}
                <div className="w-56">
                  <Input
                    aria-label="Search roster rows"
                    placeholder="Search name or email..."
                    value={searchTerm}
                    onChange={(e) => {
                      setSearchTerm(e.target.value);
                      setRowsPage(1);
                    }}
                  />
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  loading={downloadingErrors}
                  onClick={() => void handleDownloadErrorsCsv()}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download Issues CSV
                </Button>
                <Button size="sm" onClick={() => setActiveStep(4)}>
                  Continue to Dispatch
                </Button>
              </div>
            </div>

            <DataTable
              columns={rowColumns}
              data={rowsQuery.data?.items ?? []}
              rowKey={(r) => String(r.rowIndex)}
              loading={rowsQuery.isLoading}
              emptyState={
                <EmptyState
                  title="No matching rows"
                  description="Adjust your severity filter or search query to inspect other roster rows."
                />
              }
            />

            {rowsTotal > 0 ? (
              <div
                data-testid="batch-rows-pagination"
                className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-xs text-muted"
              >
                <span>
                  Showing {(displayRowsPage - 1) * rowsLimit + 1}–
                  {Math.min(displayRowsPage * rowsLimit, rowsTotal)} of {rowsTotal} rows
                </span>
                {rowsTotalPages > 1 ? (
                  <div className="flex items-center gap-2">
                    <span data-testid="batch-rows-page-indicator" className="font-medium text-fg">
                      Page {displayRowsPage} of {rowsTotalPages}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="batch-rows-prev-button"
                      disabled={displayRowsPage <= 1 || rowsQuery.isLoading}
                      onClick={() => setRowsPage((p) => Math.max(1, p - 1))}
                    >
                      Previous
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid="batch-rows-next-button"
                      disabled={displayRowsPage >= rowsTotalPages || rowsQuery.isLoading}
                      onClick={() => setRowsPage((p) => Math.min(rowsTotalPages, p + 1))}
                    >
                      Next
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Step 4: Dispatch & Live Progress */}
      {activeStep === 4 && preflight ? (
        <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Send className="h-5 w-5 text-brand" aria-hidden="true" />
            <h2 className="text-lg font-semibold text-fg">Step 4 — Dispatch &amp; Live Progress</h2>
          </div>

          {!activeBatchId && preflight.status === "STAGED" ? (
            <div className="space-y-4">
              <div className="space-y-2 text-sm text-fg">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={skipInvalidRows}
                    onChange={(e) => setSkipInvalidRows(e.target.checked)}
                    className="h-4 w-4 rounded border-border"
                  />
                  Skip invalid rows ({preflight.summary.errorCount} error row(s))
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={deduplicateEmails}
                    onChange={(e) => setDeduplicateEmails(e.target.checked)}
                    className="h-4 w-4 rounded border-border"
                  />
                  Deduplicate duplicate recipient emails ({preflight.summary.duplicateEmailCount}{" "}
                  duplicate(s))
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={sendRecipientEmail}
                    onChange={(e) => setSendRecipientEmail(e.target.checked)}
                    disabled={preflight.isTest}
                    className="h-4 w-4 rounded border-border"
                  />
                  Send credential notification emails to recipients
                </label>
              </div>

              <div className="max-w-sm">
                <Input
                  label="Valid From (Scheduled Start, UTC — optional)"
                  type="datetime-local"
                  value={scheduledValidFrom}
                  onChange={(e) => setScheduledValidFrom(e.target.value)}
                  hint="Leave blank to activate immediately. Interpreted in UTC."
                />
              </div>

              <Button
                loading={dispatching}
                disabled={!canWrite || (preflight.summary.errorCount > 0 && !skipInvalidRows)}
                onClick={() => void handleDispatchBatch()}
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                Dispatch Batch
              </Button>
            </div>
          ) : (
            <div className="space-y-3 rounded-lg border border-border bg-bg p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-brand" aria-hidden="true" />
                  <span className="text-sm font-semibold text-fg">
                    Batch {activeBatchId?.slice(0, 8)}…
                  </span>
                </div>
                {activeBatch ? (
                  batchStatusBadge(activeBatch.status)
                ) : (
                  <Badge variant="neutral">QUEUED</Badge>
                )}
              </div>

              <div className="h-2.5 w-full overflow-hidden rounded-full bg-surface-elevated">
                <div
                  className="h-full bg-brand transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              <p className="text-xs text-muted">
                Processed{" "}
                <span className="font-mono font-medium text-fg">
                  {activeBatch?.processedCount ?? 0} /{" "}
                  {activeBatch?.totalCount ?? preflight.summary.totalRows}
                </span>
                {activeBatch && activeBatch.failedCount > 0
                  ? ` · ${activeBatch.failedCount} failed`
                  : ""}
              </p>

              {activeBatch && activeBatch.errors && activeBatch.errors.length > 0 ? (
                <div className="rounded-lg border border-danger/30 bg-danger/5 p-3 space-y-1.5">
                  <p className="text-xs font-semibold text-danger">
                    Item Errors ({activeBatch.errors.length})
                  </p>
                  <ul className="max-h-40 space-y-1 overflow-y-auto text-xs text-fg">
                    {activeBatch.errors.map((itemErr, idx) => (
                      <li key={`${itemErr.index}-${idx}`} className="font-mono">
                        Row #{itemErr.index + 1}
                        {itemErr.recipientEmail ? ` (${itemErr.recipientEmail})` : ""}:{" "}
                        {itemErr.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </section>
      ) : null}

      {/* Recent Batches History */}
      <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
        <h2 className="text-lg font-semibold text-fg">Recent Batches</h2>
        <DataTable
          columns={batchColumns}
          data={batchesQuery.data?.items ?? []}
          rowKey={(b) => b.id}
          loading={batchesQuery.isLoading}
          emptyState={
            <EmptyState
              icon={<FileSpreadsheet className="h-6 w-6" aria-hidden="true" />}
              title="No batches dispatched yet"
              description="Upload and dispatch a CSV or XLSX roster above to monitor live issuance progress."
            />
          }
        />
      </section>

      {/* Inline Row Edit Dialog */}
      <Dialog
        open={editingRow !== null}
        onClose={() => setEditingRow(null)}
        title={editingRow ? `Edit Row #${editingRow.rowIndex + 1}` : "Edit Row"}
        description="Fix typos or clear invalid optional fields without re-uploading your spreadsheet."
      >
        <form onSubmit={handleSaveRowFix} className="space-y-3">
          <Input
            label="Recipient Name"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            required
          />
          <Input
            label="Recipient Email"
            type="email"
            value={editEmail}
            onChange={(e) => setEditEmail(e.target.value)}
            required
          />
          <Input
            label="Achievement Name"
            value={editAchievement}
            onChange={(e) => setEditAchievement(e.target.value)}
            required
          />
          <Input
            label="Achievement Description"
            value={editDescription}
            onChange={(e) => setEditDescription(e.target.value)}
            required
          />
          <Input
            label="Expiration Date (leave blank to clear)"
            placeholder="YYYY-MM-DD"
            value={editExpiresAt}
            onChange={(e) => setEditExpiresAt(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setEditingRow(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={savingRow}>
              Save Row Fix
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Row Preview Dialog */}
      <Dialog
        open={previewModal !== null}
        onClose={() => setPreviewModal(null)}
        title={previewModal ? `Preview — Row #${previewModal.rowIndex + 1}` : "Preview"}
        maxWidthClass="max-w-3xl"
      >
        {previewModal ? (
          <div className="space-y-3">
            <img
              src={previewModal.preview.dataUrlOrSvg}
              alt={`Credential preview for row ${previewModal.rowIndex + 1}`}
              className="w-full rounded-lg border border-border bg-white object-contain"
            />
            {previewModal.preview.warnings.length > 0 ? (
              <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-xs text-warning">
                {previewModal.preview.warnings.map((w, idx) => (
                  <p key={idx}>
                    {w.reason}: {w.binding} (fitted font {w.fittedFontSize}px)
                  </p>
                ))}
              </div>
            ) : (
              <p className="text-xs text-success">Zero text overflow warnings for this row.</p>
            )}
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}

export default function BatchStudioPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading Batch Studio…</p>}>
      <BatchStudioPageContent />
    </Suspense>
  );
}
