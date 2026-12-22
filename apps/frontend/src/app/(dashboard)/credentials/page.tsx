"use client";

import { type FormEvent, useState } from "react";
import Link from "next/link";
import { Award, Ban, ExternalLink, Eye, Pencil, Plus } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Input,
  Select,
  dryRunV1Credential,
  issueV1Credential,
  patchCredential,
  revokeCredential,
  useCredentials,
  useTemplates,
  useToast,
  useVariables,
  type CredentialStatusKey,
  type DataTableColumn,
  type DryRunCredentialResponseDto,
  type IssuedCredentialDto,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";
import { sanitizeExternalUrl } from "../../../lib/navigation";

function statusVariant(status: CredentialStatusKey): "success" | "danger" | "warning" | "neutral" {
  if (status === "ACTIVE") return "success";
  if (status === "REVOKED" || status === "FAILED") return "danger";
  if (status === "EXPIRED") return "warning";
  return "neutral";
}

export default function CredentialsPage() {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();
  const { activeOrg, activeWorkspace } = useTenant();

  const canWrite =
    activeOrg.role === "OWNER" ||
    activeOrg.role === "ADMIN" ||
    activeWorkspace.role === "OWNER" ||
    activeWorkspace.role === "ADMIN" ||
    activeWorkspace.role === "MEMBER";

  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<CredentialStatusKey | "">("");
  const [modeFilter, setModeFilter] = useState<"all" | "live" | "test">("all");
  const [searchQuery, setSearchQuery] = useState("");

  const { data, isLoading, error, mutate } = useCredentials(activeOrg.id, activeWorkspace.id, {
    page,
    limit: 20,
    status: statusFilter,
    isTest: modeFilter,
    q: searchQuery,
  });

  const templatesQuery = useTemplates(activeOrg.id, activeWorkspace.id, canWrite);
  const templates = templatesQuery.data?.items ?? [];

  // Issue dialog
  const [issueOpen, setIssueOpen] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [achievementName, setAchievementName] = useState("");
  const [achievementDescription, setAchievementDescription] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [isTestMode, setIsTestMode] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [dryRunning, setDryRunning] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<DryRunCredentialResponseDto | null>(null);

  // Inspect dialog
  const [inspectTarget, setInspectTarget] = useState<IssuedCredentialDto | null>(null);

  // Edit (PATCH) dialog
  const [editTarget, setEditTarget] = useState<IssuedCredentialDto | null>(null);
  const [editRecipientName, setEditRecipientName] = useState("");
  const [editRecipientEmail, setEditRecipientEmail] = useState("");
  const [editAchievementName, setEditAchievementName] = useState("");
  const [editAchievementDescription, setEditAchievementDescription] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // Revoke dialog
  const [revokeTarget, setRevokeTarget] = useState<IssuedCredentialDto | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revoking, setRevoking] = useState(false);

  function openEditDialog(row: IssuedCredentialDto) {
    setEditTarget(row);
    setEditRecipientName(row.recipientName);
    setEditRecipientEmail(row.recipientEmail);
    setEditAchievementName(row.achievementName);
    setEditAchievementDescription(row.achievementDescription);
  }

  function handleTemplateChange(templateId: string) {
    setSelectedTemplateId(templateId);
    const tpl = templates.find((t) => t.id === templateId);
    if (tpl) {
      if (!achievementName.trim()) setAchievementName(tpl.defaultAchievementName);
      if (!achievementDescription.trim())
        setAchievementDescription(tpl.defaultAchievementDescription);
    }
  }

  async function handleDryRun() {
    setDryRunning(true);
    setDryRunResult(null);
    try {
      const res = await dryRunV1Credential(
        activeOrg.id,
        activeWorkspace.id,
        {
          ...(selectedTemplateId ? { templateId: selectedTemplateId } : {}),
          recipientName: recipientName.trim(),
          recipientEmail: recipientEmail.trim(),
          ...(achievementName.trim() ? { achievementName: achievementName.trim() } : {}),
          ...(achievementDescription.trim()
            ? { achievementDescription: achievementDescription.trim() }
            : {}),
          ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
          isTest: isTestMode,
        },
        apiBaseUrl,
      );
      setDryRunResult(res);
      toast({
        title: "Dry run passed",
        description:
          res.warnings.length > 0
            ? `${res.warnings.length} layout warning(s) detected.`
            : "Zero layout warnings.",
        variant: "info",
      });
    } catch (err) {
      toast({
        title: "Dry run failed",
        description: err instanceof ApiError ? err.message : "Validation failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setDryRunning(false);
    }
  }

  async function handleIssue(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIssuing(true);
    try {
      await issueV1Credential(
        activeOrg.id,
        activeWorkspace.id,
        {
          ...(selectedTemplateId ? { templateId: selectedTemplateId } : {}),
          recipientName: recipientName.trim(),
          recipientEmail: recipientEmail.trim(),
          ...(achievementName.trim() ? { achievementName: achievementName.trim() } : {}),
          ...(achievementDescription.trim()
            ? { achievementDescription: achievementDescription.trim() }
            : {}),
          ...(expiresAt ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
          isTest: isTestMode,
        },
        { baseUrl: apiBaseUrl },
      );
      setIssueOpen(false);
      setSelectedTemplateId("");
      setRecipientName("");
      setRecipientEmail("");
      setAchievementName("");
      setAchievementDescription("");
      setExpiresAt("");
      setIsTestMode(false);
      setDryRunResult(null);
      await mutate();
      toast({
        title: isTestMode
          ? "Sandbox TEST credential issued"
          : "Credential issued and signed with OBv3",
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Failed to issue credential",
        description: err instanceof ApiError ? err.message : "Issuance failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setIssuing(false);
    }
  }

  async function handlePatch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editTarget) return;
    setSavingEdit(true);
    try {
      const updated = await patchCredential(
        activeOrg.id,
        activeWorkspace.id,
        editTarget.id,
        {
          recipientName: editRecipientName.trim(),
          recipientEmail: editRecipientEmail.trim(),
          achievementName: editAchievementName.trim(),
          achievementDescription: editAchievementDescription.trim(),
        },
        apiBaseUrl,
      );
      setEditTarget(null);
      await mutate();
      toast({
        title: `Updated credential to revision v${updated.revision}`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Failed to update credential",
        description: err instanceof ApiError ? err.message : "Update failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleRevoke() {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await revokeCredential(
        activeOrg.id,
        activeWorkspace.id,
        revokeTarget.id,
        { reason: revokeReason.trim() },
        apiBaseUrl,
      );
      setRevokeTarget(null);
      setRevokeReason("");
      await mutate();
      toast({ title: "Credential revoked on Bitstring Status List", variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to revoke credential",
        description: err instanceof ApiError ? err.message : "Revocation failed.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setRevoking(false);
    }
  }

  const columns: DataTableColumn<IssuedCredentialDto>[] = [
    {
      key: "recipient",
      header: "Recipient",
      cell: (row) => (
        <div className="space-y-0.5">
          <div className="font-medium text-fg">{row.recipientName}</div>
          <div className="text-xs text-muted">{row.recipientEmail}</div>
        </div>
      ),
    },
    {
      key: "achievement",
      header: "Achievement",
      cell: (row) => (
        <div className="space-y-0.5">
          <div className="font-medium text-fg">{row.achievementName}</div>
          <div className="text-xs text-muted">Rev v{row.revision}</div>
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={statusVariant(row.effectiveStatus)}>{row.effectiveStatus}</Badge>
            {row.isTest && <Badge variant="warning">TEST</Badge>}
          </div>
          {row.revocationReason && <p className="text-xs text-danger">{row.revocationReason}</p>}
        </div>
      ),
    },
    {
      key: "issuedAt",
      header: "Issued",
      cell: (row) => (
        <span className="text-xs text-muted">{new Date(row.issuedAt).toLocaleDateString()}</span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      cell: (row) => {
        const safePortalUrl = sanitizeExternalUrl(row.portalUrl);
        return (
          <div className="flex items-center justify-end gap-1.5">
            {safePortalUrl ? (
              <a
                href={safePortalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-fg hover:bg-surface-elevated"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                Portal
              </a>
            ) : null}
            <Button variant="secondary" size="sm" onClick={() => setInspectTarget(row)}>
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              Inspect
            </Button>
            {canWrite && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={row.status === "REVOKED"}
                  onClick={() => openEditDialog(row)}
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  Edit
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={row.status === "REVOKED"}
                  onClick={() => {
                    setRevokeTarget(row);
                    setRevokeReason("");
                  }}
                >
                  <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                  Revoke
                </Button>
              </>
            )}
          </div>
        );
      },
    },
  ];

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Issued Credentials</h1>
          <p className="mt-1 text-sm text-muted">
            Issue, live-patch, and revoke W3C Open Badges 3.0 credentials with Bitstring Status List
            proofs.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/verify"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-2 text-sm font-medium text-fg hover:bg-surface-elevated"
          >
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
            Public Verifier
          </Link>
          {canWrite && (
            <Button onClick={() => setIssueOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Issue Credential
            </Button>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Input
          label="Search"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setPage(1);
          }}
          placeholder="Recipient name, email, or achievement…"
        />
        <Select
          label="Status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as CredentialStatusKey | "");
            setPage(1);
          }}
          options={[
            { value: "", label: "All statuses" },
            { value: "ACTIVE", label: "Active" },
            { value: "REVOKED", label: "Revoked" },
            { value: "EXPIRED", label: "Expired" },
            { value: "PENDING", label: "Pending" },
          ]}
        />
        <Select
          label="Mode"
          value={modeFilter}
          onChange={(e) => {
            setModeFilter(e.target.value as "all" | "live" | "test");
            setPage(1);
          }}
          options={[
            { value: "all", label: "All credentials" },
            { value: "live", label: "Live production" },
            { value: "test", label: "Sandbox Test" },
          ]}
        />
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger"
        >
          Failed to load credentials: {error.message}
        </div>
      )}

      <DataTable
        columns={columns}
        data={data?.items ?? []}
        rowKey={(row) => row.id}
        loading={isLoading}
        emptyState={
          <EmptyState
            icon={<Award className="h-6 w-6" aria-hidden="true" />}
            title="No credentials issued yet"
            description="Issue your first Open Badges 3.0 credential signed with your organization's did:web key."
          />
        }
      />

      {data && data.total > data.limit && (
        <div className="flex items-center justify-between text-xs text-muted">
          <span>
            Showing page {data.page} of {totalPages} ({data.total} total)
          </span>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {/* Issue Credential Dialog */}
      <Dialog
        open={issueOpen}
        onClose={() => {
          setIssueOpen(false);
          setDryRunResult(null);
        }}
        title="Issue Open Badges 3.0 Credential"
        description="Allocates a W3C Bitstring Status List index, signs immediately with your organization's active did:web Ed25519 key, and dispatches async rendering & webhooks."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setIssueOpen(false);
                setDryRunResult(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="secondary"
              loading={dryRunning}
              disabled={!recipientName.trim() || !recipientEmail.trim()}
              onClick={handleDryRun}
            >
              Dry Run
            </Button>
            <Button type="submit" form="issue-credential-form" loading={issuing}>
              Issue &amp; Sign
            </Button>
          </>
        }
      >
        <form id="issue-credential-form" onSubmit={handleIssue} className="space-y-3">
          <Select
            label="Template (optional)"
            value={selectedTemplateId}
            onChange={(e) => handleTemplateChange(e.target.value)}
            options={[
              { value: "", label: "Default certificate layout" },
              ...templates.map((tpl) => ({ value: tpl.id, label: tpl.name })),
            ]}
          />
          <Input
            label="Recipient name"
            required
            value={recipientName}
            onChange={(e) => setRecipientName(e.target.value)}
            placeholder="Ada Lovelace"
          />
          <Input
            label="Recipient email"
            type="email"
            required
            value={recipientEmail}
            onChange={(e) => setRecipientEmail(e.target.value)}
            placeholder="ada@example.org"
          />
          <Input
            label="Achievement name"
            required={!selectedTemplateId}
            value={achievementName}
            onChange={(e) => setAchievementName(e.target.value)}
            placeholder="Cloud Security Architect"
          />
          <div className="space-y-1.5">
            <label htmlFor="issue-achievement-desc" className="block text-sm font-medium text-fg">
              Achievement description
            </label>
            <textarea
              id="issue-achievement-desc"
              required={!selectedTemplateId}
              rows={3}
              value={achievementDescription}
              onChange={(e) => setAchievementDescription(e.target.value)}
              placeholder="Demonstrated mastery of zero-trust cloud architecture."
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg focus:border-brand focus:outline-none"
            />
          </div>
          <Input
            label="Expires at (optional)"
            type="datetime-local"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
          />
          <label className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs text-fg">
            <input
              type="checkbox"
              checked={isTestMode}
              onChange={(e) => setIsTestMode(e.target.checked)}
            />
            <span>
              Sandbox TEST mode (watermarked, zero Cloud quota, suppresses recipient email)
            </span>
          </label>
          {dryRunResult && (
            <div
              role="status"
              data-testid="dry-run-result"
              className="rounded-xl border border-success/40 bg-success/10 p-3 text-xs text-fg space-y-1"
            >
              <p className="font-semibold">Dry Run Valid · Issuer {dryRunResult.issuerDid}</p>
              <p className="text-muted">
                {dryRunResult.warnings.length === 0
                  ? "No AutoShrinkText layout warnings."
                  : `${dryRunResult.warnings.length} layout warning(s): ${dryRunResult.warnings.map((w) => `${w.binding} (${w.reason})`).join(", ")}`}
              </p>
            </div>
          )}
        </form>
      </Dialog>

      {/* Inspect Dialog */}
      <Dialog
        open={Boolean(inspectTarget)}
        onClose={() => setInspectTarget(null)}
        title={inspectTarget?.achievementName ?? "Credential Details"}
        description={
          inspectTarget
            ? `ID: ${inspectTarget.id} · Revision v${inspectTarget.revision} · Status: ${inspectTarget.effectiveStatus}`
            : undefined
        }
        footer={
          <>
            {(() => {
              const safeInspectPortalUrl = sanitizeExternalUrl(inspectTarget?.portalUrl);
              return safeInspectPortalUrl ? (
                <a
                  href={safeInspectPortalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-2 text-sm font-medium text-fg hover:bg-surface-elevated"
                >
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  Open Portal
                </a>
              ) : null;
            })()}
            {inspectTarget && (
              <Link
                href={`/verify?id=${encodeURIComponent(inspectTarget.id)}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-2 text-sm font-medium text-fg hover:bg-surface-elevated"
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                Open in Verifier
              </Link>
            )}
            <Button onClick={() => setInspectTarget(null)}>Close</Button>
          </>
        }
      >
        {inspectTarget && (
          <div className="space-y-3">
            {(() => {
              const safeInspectPortalUrl = sanitizeExternalUrl(inspectTarget.portalUrl);
              return safeInspectPortalUrl ? (
                <div className="text-xs text-muted">
                  Portal URL:{" "}
                  <a
                    href={safeInspectPortalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="break-all font-mono text-brand hover:underline"
                  >
                    {inspectTarget.portalUrl}
                  </a>
                </div>
              ) : null;
            })()}
            <div className="text-xs text-muted">
              Public OBv3 URL:{" "}
              <code className="break-all font-mono text-fg">
                {inspectTarget.publicCredentialUrl}
              </code>
            </div>
            <pre className="max-h-72 overflow-auto rounded-xl border border-border bg-bg p-3 font-mono text-[11px] text-fg">
              {JSON.stringify(inspectTarget.signedPayloadJson, null, 2)}
            </pre>
          </div>
        )}
      </Dialog>

      {/* Edit (Live PATCH) Dialog */}
      <Dialog
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title="Edit Credential (Live PATCH)"
        description="Updates recipient or achievement fields without revoking or breaking the credential's public URL or Bitstring index. Increments revision and re-signs immediately."
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" form="edit-credential-form" loading={savingEdit}>
              Save &amp; Re-Sign
            </Button>
          </>
        }
      >
        <form id="edit-credential-form" onSubmit={handlePatch} className="space-y-3">
          <Input
            label="Recipient name"
            required
            value={editRecipientName}
            onChange={(e) => setEditRecipientName(e.target.value)}
          />
          <Input
            label="Recipient email"
            type="email"
            required
            value={editRecipientEmail}
            onChange={(e) => setEditRecipientEmail(e.target.value)}
          />
          <Input
            label="Achievement name"
            required
            value={editAchievementName}
            onChange={(e) => setEditAchievementName(e.target.value)}
          />
          <div className="space-y-1.5">
            <label htmlFor="edit-achievement-desc" className="block text-sm font-medium text-fg">
              Achievement description
            </label>
            <textarea
              id="edit-achievement-desc"
              required
              rows={3}
              value={editAchievementDescription}
              onChange={(e) => setEditAchievementDescription(e.target.value)}
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg focus:border-brand focus:outline-none"
            />
          </div>
        </form>
      </Dialog>

      {/* Revoke Dialog */}
      <Dialog
        open={Boolean(revokeTarget)}
        onClose={() => {
          setRevokeTarget(null);
          setRevokeReason("");
        }}
        title={`Revoke credential for ${revokeTarget?.recipientName ?? ""}?`}
        description="Flips the credential's bit to 1 on the W3C Bitstring Status List. The public verification endpoint will continue returning HTTP 200 with explicit REVOKED status."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setRevokeTarget(null);
                setRevokeReason("");
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={revoking}
              disabled={revokeReason.trim().length === 0}
              onClick={handleRevoke}
            >
              Confirm Revocation
            </Button>
          </>
        }
      >
        <Input
          label="Revocation reason"
          required
          value={revokeReason}
          onChange={(e) => setRevokeReason(e.target.value)}
          placeholder="Issued in error"
        />
      </Dialog>
    </div>
  );
}
