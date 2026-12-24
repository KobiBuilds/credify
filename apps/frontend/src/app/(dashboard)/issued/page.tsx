"use client";

import { type FormEvent, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ExternalLink,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  Send,
  ShieldAlert,
} from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  DataTable,
  Dialog,
  Input,
  Select,
  dryRunV1Credential,
  issueV1Credential,
  patchCredential,
  reinstateCredential,
  revokeCredential,
  suspendCredential,
  useAchievements,
  useCredentials,
  useDesigns,
  useToast,
  useVariables,
  type CredentialStatusKey,
  type CredentialStatusMode,
  type DryRunCredentialResponseDto,
  type IssuedCredentialDto,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";

export default function IssuedCredentialsPage() {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();
  const { activeOrg, activeWorkspace } = useTenant();

  const orgId = activeOrg?.id;
  const workspaceId = activeWorkspace?.id;
  const canWrite =
    activeOrg?.role === "OWNER" ||
    activeOrg?.role === "ADMIN" ||
    activeWorkspace?.role === "OWNER" ||
    activeWorkspace?.role === "ADMIN" ||
    activeWorkspace?.role === "MEMBER";

  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<CredentialStatusKey | "">("");
  const [modeFilter, setModeFilter] = useState<"all" | "live" | "test">("all");
  const [achievementFilter, setAchievementFilter] = useState("");
  const [search, setSearch] = useState("");

  const achievementsQuery = useAchievements(orgId, workspaceId);
  const designsQuery = useDesigns(orgId, workspaceId);
  const credsQuery = useCredentials(orgId, workspaceId, {
    page,
    limit: 20,
    status: statusFilter,
    isTest: modeFilter,
    achievementId: achievementFilter || undefined,
    q: search,
  });

  const achievements = achievementsQuery.data?.items ?? [];
  const designs = useMemo(() => designsQuery.data?.items ?? [], [designsQuery.data?.items]);
  const certDesigns = useMemo(() => designs.filter((d) => d.kind === "CERTIFICATE"), [designs]);
  const badgeDesigns = useMemo(() => designs.filter((d) => d.kind === "BADGE"), [designs]);

  // Issue Modal state (Definition OR Headless Ad-Hoc)
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueMode, setIssueMode] = useState<"DEFINITION" | "ADHOC">("DEFINITION");
  const [selectedAchId, setSelectedAchId] = useState("");
  const [adhocCertDesignId, setAdhocCertDesignId] = useState("");
  const [adhocBadgeDesignId, setAdhocBadgeDesignId] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [achievementName, setAchievementName] = useState("");
  const [achievementDescription, setAchievementDescription] = useState("");
  const [issueValidFrom, setIssueValidFrom] = useState("");
  const [issueStatusMode, setIssueStatusMode] = useState<CredentialStatusMode | "">("");
  const [isTest, setIsTest] = useState(false);
  const [dryRunning, setDryRunning] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<DryRunCredentialResponseDto | null>(null);
  const [issuing, setIssuing] = useState(false);

  // Patch modal state
  const [patchTarget, setPatchTarget] = useState<IssuedCredentialDto | null>(null);
  const [patchRecipientName, setPatchRecipientName] = useState("");
  const [patchAchievementName, setPatchAchievementName] = useState("");
  const [patching, setPatching] = useState(false);

  // Revoke modal state
  const [revokeTarget, setRevokeTarget] = useState<IssuedCredentialDto | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revoking, setRevoking] = useState(false);

  // Suspend / Reinstate state
  const [suspendTarget, setSuspendTarget] = useState<IssuedCredentialDto | null>(null);
  const [suspendReason, setSuspendReason] = useState("");
  const [suspending, setSuspending] = useState(false);
  const [reinstatingId, setReinstatingId] = useState<string | null>(null);

  const [issueModeManuallyChosen, setIssueModeManuallyChosen] = useState(false);

  useEffect(() => {
    if (issueOpen && !issueModeManuallyChosen && achievements.length > 0) {
      setIssueMode("DEFINITION");
      setSelectedAchId((prev) => prev || achievements[0]!.id);
    }
  }, [achievements, issueModeManuallyChosen, issueOpen]);

  function openIssueModal() {
    setIssueModeManuallyChosen(false);
    setIssueMode(achievements.length > 0 ? "DEFINITION" : "ADHOC");
    setSelectedAchId(achievements[0]?.id ?? "");
    setAdhocCertDesignId("");
    setAdhocBadgeDesignId("");
    setRecipientName("");
    setRecipientEmail("");
    setAchievementName("");
    setAchievementDescription("");
    setIssueValidFrom("");
    setIssueStatusMode("");
    setIsTest(false);
    setDryRunResult(null);
    setIssueOpen(true);
  }

  function parseIssueValidFromIso(): { valid: true; iso?: string } | { valid: false } {
    const trimmedValidFrom = issueValidFrom.trim();
    if (!trimmedValidFrom) {
      return { valid: true };
    }
    const parsed = new Date(
      trimmedValidFrom.endsWith("Z") ? trimmedValidFrom : `${trimmedValidFrom}Z`,
    );
    if (Number.isNaN(parsed.getTime())) {
      return { valid: false };
    }
    return { valid: true, iso: parsed.toISOString() };
  }

  function buildIssuePayload(validFromIso?: string) {
    const lifecycleFields = {
      ...(validFromIso ? { validFrom: validFromIso } : {}),
      ...(issueStatusMode ? { statusMode: issueStatusMode } : {}),
    };

    return issueMode === "DEFINITION" && selectedAchId
      ? {
          achievementId: selectedAchId,
          recipientName: recipientName.trim(),
          recipientEmail: recipientEmail.trim(),
          isTest,
          ...lifecycleFields,
        }
      : {
          recipientName: recipientName.trim(),
          recipientEmail: recipientEmail.trim(),
          achievementName: achievementName.trim(),
          achievementDescription: achievementDescription.trim(),
          isTest,
          ...(adhocCertDesignId ? { certificateDesignId: adhocCertDesignId } : {}),
          ...(adhocBadgeDesignId ? { badgeDesignId: adhocBadgeDesignId } : {}),
          ...lifecycleFields,
        };
  }

  async function handleDryRun() {
    if (!orgId || !workspaceId) return;
    const parsedValidFrom = parseIssueValidFromIso();
    if (!parsedValidFrom.valid) {
      toast({
        variant: "error",
        title: "Invalid Valid From date",
        description: "Enter a valid UTC date and time.",
      });
      return;
    }
    setDryRunning(true);
    setDryRunResult(null);
    try {
      const result = await dryRunV1Credential(
        orgId,
        workspaceId,
        buildIssuePayload(parsedValidFrom.iso),
        apiBaseUrl,
      );
      setDryRunResult(result);
    } catch (err) {
      toast({
        variant: "error",
        title: "Dry run failed",
        description: err instanceof ApiError ? err.message : "Could not validate payload.",
      });
    } finally {
      setDryRunning(false);
    }
  }

  async function handleIssue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!orgId || !workspaceId) return;
    const parsedValidFrom = parseIssueValidFromIso();
    if (!parsedValidFrom.valid) {
      toast({
        variant: "error",
        title: "Invalid Valid From date",
        description: "Enter a valid UTC date and time.",
      });
      return;
    }

    setIssuing(true);
    try {
      const created = await issueV1Credential(
        orgId,
        workspaceId,
        buildIssuePayload(parsedValidFrom.iso),
        {
          baseUrl: apiBaseUrl,
        },
      );
      await credsQuery.mutate();
      setIssueOpen(false);
      toast({
        variant: "success",
        title: `Issued credential to ${created.recipientName}`,
      });
    } catch (err) {
      toast({
        variant: "error",
        title: "Issuance failed",
        description: err instanceof ApiError ? err.message : "Could not issue credential.",
      });
    } finally {
      setIssuing(false);
    }
  }

  async function handlePatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!orgId || !workspaceId || !patchTarget) return;
    setPatching(true);
    try {
      await patchCredential(
        orgId,
        workspaceId,
        patchTarget.id,
        {
          recipientName: patchRecipientName.trim(),
          achievementName: patchAchievementName.trim(),
        },
        apiBaseUrl,
      );
      await credsQuery.mutate();
      setPatchTarget(null);
      toast({ variant: "success", title: "Credential updated & re-rendering" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Update failed",
        description: err instanceof ApiError ? err.message : "Could not update credential.",
      });
    } finally {
      setPatching(false);
    }
  }

  async function handleRevoke(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!orgId || !workspaceId || !revokeTarget) return;
    setRevoking(true);
    try {
      await revokeCredential(
        orgId,
        workspaceId,
        revokeTarget.id,
        { reason: revokeReason.trim() || "Revoked by issuer" },
        apiBaseUrl,
      );
      await credsQuery.mutate();
      setRevokeTarget(null);
      toast({ variant: "success", title: "Credential revoked" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Revocation failed",
        description: err instanceof ApiError ? err.message : "Could not revoke credential.",
      });
    } finally {
      setRevoking(false);
    }
  }

  async function handleSuspend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!orgId || !workspaceId || !suspendTarget) return;
    setSuspending(true);
    try {
      await suspendCredential(
        orgId,
        workspaceId,
        suspendTarget.id,
        suspendReason.trim() ? { reason: suspendReason.trim() } : {},
        apiBaseUrl,
      );
      await credsQuery.mutate();
      setSuspendTarget(null);
      setSuspendReason("");
      toast({ variant: "success", title: "Credential suspended" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Suspension failed",
        description: err instanceof ApiError ? err.message : "Could not suspend credential.",
      });
    } finally {
      setSuspending(false);
    }
  }

  async function handleReinstate(target: IssuedCredentialDto) {
    if (!orgId || !workspaceId) return;
    setReinstatingId(target.id);
    try {
      await reinstateCredential(orgId, workspaceId, target.id, apiBaseUrl);
      await credsQuery.mutate();
      toast({ variant: "success", title: "Credential reinstated" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Reinstatement failed",
        description: err instanceof ApiError ? err.message : "Could not reinstate credential.",
      });
    } finally {
      setReinstatingId(null);
    }
  }

  const items = credsQuery.data?.items ?? [];
  const total = credsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / 20));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Issued Credentials</h1>
          <p className="mt-1 text-sm text-muted">
            Global recipient ledger across all Credentials and ad-hoc API issuances in{" "}
            {activeWorkspace.name}.
          </p>
        </div>
        {canWrite && (
          <Button onClick={openIssueModal} data-testid="issue-credential-button">
            <Plus className="h-4 w-4" aria-hidden="true" />
            Issue Credential
          </Button>
        )}
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 gap-3 rounded-2xl border border-border bg-surface p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Input
          label="Search"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder="Recipient, email, achievement…"
        />
        <Select
          label="Credential"
          value={achievementFilter}
          onChange={(e) => {
            setAchievementFilter(e.target.value);
            setPage(1);
          }}
          options={[
            { value: "", label: "All Credentials" },
            ...achievements.map((a) => ({ value: a.id, label: a.name })),
          ]}
        />
        <Select
          label="Status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as CredentialStatusKey | "");
            setPage(1);
          }}
          options={[
            { value: "", label: "All Statuses" },
            { value: "ACTIVE", label: "Active" },
            { value: "SUSPENDED", label: "Suspended" },
            { value: "REVOKED", label: "Revoked" },
            { value: "EXPIRED", label: "Expired" },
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
            { value: "all", label: "All Modes" },
            { value: "live", label: "Live Only" },
            { value: "test", label: "Test / Sandbox Only" },
          ]}
        />
      </div>

      {/* Table */}
      <DataTable<IssuedCredentialDto>
        columns={[
          {
            key: "recipient",
            header: "Recipient",
            cell: (row) => (
              <div>
                <p className="font-medium text-fg">{row.recipientName}</p>
                <p className="text-xs text-muted">{row.recipientEmail}</p>
              </div>
            ),
          },
          {
            key: "achievement",
            header: "Credential",
            cell: (row) => (
              <div className="space-y-0.5">
                {row.achievementId ? (
                  <Link
                    href={`/credentials/${row.achievementId}`}
                    className="font-medium text-fg hover:text-brand"
                  >
                    {row.achievementName}
                  </Link>
                ) : (
                  <span className="font-medium text-fg">{row.achievementName}</span>
                )}
                {row.isTest && (
                  <div>
                    <Badge variant="warning">Sandbox</Badge>
                  </div>
                )}
              </div>
            ),
          },
          {
            key: "deliverables",
            header: "Deliverables",
            cell: (row) => {
              const hasCert = Boolean(row.certificateDesignId || row.certificatePdfKey);
              const hasBadge = Boolean(row.badgeDesignId || row.badgePngKey);
              return (
                <Badge variant={hasBadge ? "brand" : "neutral"}>
                  {hasCert && hasBadge ? "Cert + Badge" : hasBadge ? "Badge" : "Certificate"}
                </Badge>
              );
            },
          },
          {
            key: "status",
            header: "Status",
            cell: (row) => (
              <Badge
                variant={
                  row.effectiveStatus === "ACTIVE"
                    ? "success"
                    : row.effectiveStatus === "REVOKED"
                      ? "danger"
                      : "warning"
                }
              >
                {row.effectiveStatus === "NOT_YET_VALID" ? "NOT YET VALID" : row.effectiveStatus}
              </Badge>
            ),
          },
          {
            key: "issuedAt",
            header: "Issued",
            cell: (row) => (
              <span className="text-xs text-muted">
                {new Date(row.issuedAt).toLocaleDateString()}
              </span>
            ),
          },
          {
            key: "actions",
            header: "Actions",
            cell: (row) => (
              <div className="flex items-center gap-1.5">
                <Link
                  href={`/c/${row.publicCode ?? row.id}`}
                  target="_blank"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-brand hover:bg-brand/10"
                >
                  Portal
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </Link>
                {canWrite && row.status !== "REVOKED" && (
                  <>
                    {row.status !== "SUSPENDED" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Edit credential for ${row.recipientName}`}
                        onClick={() => {
                          setPatchTarget(row);
                          setPatchRecipientName(row.recipientName);
                          setPatchAchievementName(row.achievementName);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    )}
                    {row.status === "ACTIVE" &&
                      row.effectiveStatus !== "EXPIRED" &&
                      row.statusMode !== "REVOCATION_ONLY" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Suspend credential for ${row.recipientName}`}
                          onClick={() => {
                            setSuspendTarget(row);
                            setSuspendReason("");
                          }}
                        >
                          <PauseCircle className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
                        </Button>
                      )}
                    {row.status === "SUSPENDED" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Reinstate credential for ${row.recipientName}`}
                        loading={reinstatingId === row.id}
                        onClick={() => void handleReinstate(row)}
                      >
                        <PlayCircle className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                      </Button>
                    )}
                    {row.statusMode !== "SUSPENSION_ONLY" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Revoke credential for ${row.recipientName}`}
                        onClick={() => {
                          setRevokeTarget(row);
                          setRevokeReason("");
                        }}
                      >
                        <ShieldAlert className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                      </Button>
                    )}
                  </>
                )}
              </div>
            ),
          },
        ]}
        data={items}
        rowKey={(r) => r.id}
        emptyState={
          <p className="py-6 text-center text-sm text-muted">
            No issued credentials match your current filters.
          </p>
        }
      />

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-muted">
          <span>
            Showing page {page} of {totalPages} ({total} total)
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
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {/* Issue Credential Modal */}
      <Dialog
        open={issueOpen}
        onClose={() => setIssueOpen(false)}
        title="Issue Credential"
        description="Issue from a saved Credential definition or create an ad-hoc credential on the fly."
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleIssue} className="space-y-4">
          <div className="flex gap-2">
            <button
              type="button"
              disabled={achievements.length === 0}
              onClick={() => {
                setIssueModeManuallyChosen(true);
                setIssueMode("DEFINITION");
                setSelectedAchId((prev) => prev || achievements[0]?.id || "");
              }}
              className={`flex-1 rounded-lg border px-3 py-2 text-xs font-medium cursor-pointer disabled:opacity-40 ${
                issueMode === "DEFINITION"
                  ? "border-brand bg-brand/10 text-brand"
                  : "border-border bg-surface text-muted"
              }`}
            >
              From Saved Credential ({achievements.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setIssueModeManuallyChosen(true);
                setIssueMode("ADHOC");
              }}
              className={`flex-1 rounded-lg border px-3 py-2 text-xs font-medium cursor-pointer ${
                issueMode === "ADHOC"
                  ? "border-brand bg-brand/10 text-brand"
                  : "border-border bg-surface text-muted"
              }`}
            >
              Headless Ad-Hoc
            </button>
          </div>

          <Input
            label="Recipient full name"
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

          {issueMode === "DEFINITION" ? (
            <Select
              label="Credential definition"
              value={selectedAchId}
              onChange={(e) => setSelectedAchId(e.target.value)}
              options={achievements.map((a) => ({ value: a.id, label: a.name }))}
            />
          ) : (
            <>
              <Input
                label="Achievement name"
                required
                value={achievementName}
                onChange={(e) => setAchievementName(e.target.value)}
                placeholder="Open Source Contributor"
              />
              <Input
                label="Achievement description"
                required
                value={achievementDescription}
                onChange={(e) => setAchievementDescription(e.target.value)}
                placeholder="Contributed verified improvements to the codebase."
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Select
                  label="Certificate Design (optional)"
                  value={adhocCertDesignId}
                  onChange={(e) => setAdhocCertDesignId(e.target.value)}
                  options={[
                    { value: "", label: "Default Certificate" },
                    ...certDesigns.map((d) => ({ value: d.id, label: d.name })),
                  ]}
                />
                <Select
                  label="Badge Design (optional)"
                  value={adhocBadgeDesignId}
                  onChange={(e) => setAdhocBadgeDesignId(e.target.value)}
                  options={[
                    { value: "", label: "None" },
                    ...badgeDesigns.map((d) => ({ value: d.id, label: d.name })),
                  ]}
                />
              </div>
            </>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Valid From (Scheduled Start, UTC)"
              type="datetime-local"
              value={issueValidFrom}
              onChange={(e) => setIssueValidFrom(e.target.value)}
              hint="Optional. Leave blank to activate immediately."
            />
            <Select
              label="Status List Mode"
              value={issueStatusMode}
              onChange={(e) => setIssueStatusMode(e.target.value as CredentialStatusMode | "")}
              options={[
                { value: "", label: "Use Credential default" },
                { value: "REVOCATION_ONLY", label: "Revocation only (Strict OB 3.0)" },
                { value: "SUSPENSION_ONLY", label: "Suspension only (Strict OB 3.0)" },
                {
                  value: "REVOCATION_AND_SUSPENSION",
                  label: "Revocation + Suspension (W3C VC 2.0)",
                },
              ]}
            />
          </div>

          <label className="flex items-center gap-2 rounded-lg border border-border bg-surface-elevated/40 px-3 py-2 text-xs text-fg cursor-pointer">
            <input
              type="checkbox"
              checked={isTest}
              onChange={(e) => setIsTest(e.target.checked)}
              className="h-4 w-4 rounded border-border accent-brand"
            />
            <span>Sandbox TEST mode (watermarked preview, excluded from live analytics)</span>
          </label>

          {dryRunResult ? (
            <div
              data-testid="dry-run-result"
              className="rounded-lg border border-success/40 bg-success/10 p-3 text-xs text-fg space-y-1"
            >
              <p className="font-semibold text-success">
                Dry Run {dryRunResult.valid ? "Valid" : "Invalid"}
              </p>
              <p className="text-muted">
                Issuer DID: {dryRunResult.issuerDid} · Warnings: {dryRunResult.warnings.length}
              </p>
            </div>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setIssueOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="secondary"
              loading={dryRunning}
              onClick={() => void handleDryRun()}
            >
              Dry Run
            </Button>
            <Button type="submit" loading={issuing} data-testid="submit-issued-ledger-button">
              <Send className="h-4 w-4" aria-hidden="true" />
              Issue Credential
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Patch Modal */}
      <Dialog
        open={Boolean(patchTarget)}
        onClose={() => setPatchTarget(null)}
        title="Live-Patch Credential"
        description="Updates recipient or achievement text, re-signs the OB 3.0 credential, and triggers async re-rendering."
      >
        <form onSubmit={handlePatch} className="space-y-4">
          <Input
            label="Recipient name"
            required
            value={patchRecipientName}
            onChange={(e) => setPatchRecipientName(e.target.value)}
          />
          <Input
            label="Achievement name"
            required
            value={patchAchievementName}
            onChange={(e) => setPatchAchievementName(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setPatchTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={patching}>
              Save &amp; Re-Render
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Suspend Modal */}
      <Dialog
        open={Boolean(suspendTarget)}
        onClose={() => setSuspendTarget(null)}
        title="Suspend Credential"
        description={`Temporarily suspend credential for ${suspendTarget?.recipientName ?? ""}? You can reinstate it later.`}
      >
        <form onSubmit={handleSuspend} className="space-y-4">
          <Input
            label="Suspension reason (optional)"
            value={suspendReason}
            onChange={(e) => setSuspendReason(e.target.value)}
            placeholder="Pending continuing education renewal"
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setSuspendTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={suspending}>
              Suspend Credential
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Revoke Modal */}
      <Dialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        title="Revoke Credential"
        description={`Revoke credential for ${revokeTarget?.recipientName ?? ""}?`}
      >
        <form onSubmit={handleRevoke} className="space-y-4">
          <Input
            label="Revocation reason"
            required
            value={revokeReason}
            onChange={(e) => setRevokeReason(e.target.value)}
            placeholder="Issued in error"
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setRevokeTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={revoking}>
              Revoke Credential
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
