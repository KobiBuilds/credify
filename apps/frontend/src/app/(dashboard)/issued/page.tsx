"use client";

import { Suspense, type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ExternalLink,
  Eye,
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
  reinstateCredential,
  useAchievements,
  useCredential,
  useCredentials,
  useDesigns,
  useToast,
  useVariables,
  type CredentialStatusFilter,
  type CredentialStatusMode,
  type DryRunCredentialResponseDto,
  type IssuedCredentialDto,
} from "@credify/react-shared";
import {
  IssuedDetailDrawer,
  type IssuedQuickAction,
} from "../../../components/issued-detail-drawer";
import {
  INITIAL_SINGLE_ISSUE_EXTRA_STATE,
  SingleIssueExtraFields,
  parseSingleIssueExtraPayload,
  type SingleIssueExtraState,
} from "../../../components/single-issue-extra-fields";
import { useTenant } from "../../../context/tenant-context";

function IssuedCredentialsPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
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
  const [statusFilter, setStatusFilter] = useState<CredentialStatusFilter | "">("");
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

  const achievements = useMemo(
    () => achievementsQuery.data?.items ?? [],
    [achievementsQuery.data?.items],
  );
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
  const [issueExtra, setIssueExtra] = useState<SingleIssueExtraState>(
    INITIAL_SINGLE_ISSUE_EXTRA_STATE,
  );
  const [isTest, setIsTest] = useState(false);
  const [dryRunning, setDryRunning] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<DryRunCredentialResponseDto | null>(null);
  const [issuing, setIssuing] = useState(false);

  // Detail Drawer & row quick-action state
  const [detailTargetId, setDetailTargetId] = useState<string | null>(null);
  const [detailFallback, setDetailFallback] = useState<IssuedCredentialDto | null>(null);
  const [quickAction, setQuickAction] = useState<IssuedQuickAction | null>(null);
  const [reinstatingId, setReinstatingId] = useState<string | null>(null);
  const [issueModeManuallyChosen, setIssueModeManuallyChosen] = useState(false);

  const items = useMemo(() => credsQuery.data?.items ?? [], [credsQuery.data?.items]);
  const total = credsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / 20));

  // Deep-link ?credentialId=crd_... support (e.g. from /analytics Top Credentials)
  const deepLinkId = searchParams?.get("credentialId")?.trim() || null;
  const deepLinkInCurrentPage = useMemo(
    () => (deepLinkId ? (items.find((item) => item.id === deepLinkId) ?? null) : null),
    [deepLinkId, items],
  );
  const deepLinkQuery = useCredential(
    orgId,
    workspaceId,
    deepLinkId,
    Boolean(deepLinkId && !deepLinkInCurrentPage),
  );

  useEffect(() => {
    if (!deepLinkId) return;
    if (deepLinkInCurrentPage) {
      setDetailTargetId(deepLinkInCurrentPage.id);
      setDetailFallback(deepLinkInCurrentPage);
    } else if (deepLinkQuery.data) {
      setDetailTargetId(deepLinkQuery.data.id);
      setDetailFallback(deepLinkQuery.data);
    }
  }, [deepLinkId, deepLinkInCurrentPage, deepLinkQuery.data]);

  useEffect(() => {
    if (!deepLinkId || !deepLinkQuery.error) return;
    toast({
      variant: "error",
      title: "Credential not found",
      description: deepLinkQuery.error.message || "The requested credential could not be loaded.",
    });
    router.replace("/issued");
  }, [deepLinkId, deepLinkQuery.error, router, toast]);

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
    setIssueExtra(INITIAL_SINGLE_ISSUE_EXTRA_STATE);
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

  function buildIssuePayload(
    validFromIso: string | undefined,
    extraPayload: {
      sendRecipientEmail?: boolean;
      expiresAt?: string;
      visibility?: IssuedCredentialDto["visibility"];
      externalId?: string;
      customFields?: Record<string, string>;
    },
  ) {
    const lifecycleFields = {
      ...(validFromIso ? { validFrom: validFromIso } : {}),
      ...(issueStatusMode ? { statusMode: issueStatusMode } : {}),
      ...extraPayload,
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
    const parsedExtra = parseSingleIssueExtraPayload(issueExtra, { isTest });
    if (!parsedExtra.valid) {
      toast({ variant: "error", title: "Invalid field", description: parsedExtra.error });
      return;
    }

    setDryRunning(true);
    setDryRunResult(null);
    try {
      const result = await dryRunV1Credential(
        orgId,
        workspaceId,
        buildIssuePayload(parsedValidFrom.iso, parsedExtra.payload),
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
    const parsedExtra = parseSingleIssueExtraPayload(issueExtra, { isTest });
    if (!parsedExtra.valid) {
      toast({ variant: "error", title: "Invalid field", description: parsedExtra.error });
      return;
    }

    setIssuing(true);
    try {
      const created = await issueV1Credential(
        orgId,
        workspaceId,
        buildIssuePayload(parsedValidFrom.iso, parsedExtra.payload),
        { baseUrl: apiBaseUrl },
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
        action:
          err instanceof ApiError && err.statusCode === 402
            ? { label: "View Billing", href: "/billing?tab=plans" }
            : undefined,
      });
    } finally {
      setIssuing(false);
    }
  }

  function openDetailDrawer(row: IssuedCredentialDto) {
    setDetailTargetId(row.id);
    setDetailFallback(row);
  }

  const closeDetailDrawer = useCallback(() => {
    setDetailTargetId(null);
    setDetailFallback(null);
    if (deepLinkId) {
      router.replace("/issued");
    }
  }, [deepLinkId, router]);

  const handleClearQuickAction = useCallback(() => {
    setQuickAction(null);
  }, []);

  async function handleReinstateRow(target: IssuedCredentialDto) {
    if (!orgId || !workspaceId) return;
    setReinstatingId(target.id);
    try {
      const updated = await reinstateCredential(orgId, workspaceId, target.id, apiBaseUrl);
      if (detailTargetId === updated.id) {
        setDetailFallback(updated);
      }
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

  const detailTarget = detailTargetId
    ? (items.find((item) => item.id === detailTargetId) ?? detailFallback)
    : null;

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
            setStatusFilter(e.target.value as CredentialStatusFilter | "");
            setPage(1);
          }}
          options={[
            { value: "", label: "All Statuses" },
            { value: "ACTIVE", label: "Active" },
            { value: "NOT_YET_VALID", label: "Not Yet Valid" },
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
                <button
                  type="button"
                  data-testid={`open-credential-detail-${row.id}`}
                  onClick={() => openDetailDrawer(row)}
                  className="text-left font-medium text-fg hover:text-brand hover:underline cursor-pointer"
                >
                  {row.recipientName}
                </button>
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
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`View details for ${row.recipientName}`}
                  data-testid={`credential-details-button-${row.id}`}
                  onClick={() => openDetailDrawer(row)}
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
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
                        onClick={() => setQuickAction({ credential: row, kind: "patch" })}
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
                          onClick={() => setQuickAction({ credential: row, kind: "suspend" })}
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
                        onClick={() => void handleReinstateRow(row)}
                      >
                        <PlayCircle className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                      </Button>
                    )}
                    {row.statusMode !== "SUSPENSION_ONLY" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Revoke credential for ${row.recipientName}`}
                        onClick={() => setQuickAction({ credential: row, kind: "revoke" })}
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
        description="Issue from a saved Credential or create a one-time custom credential."
        maxWidthClass="max-w-lg"
        footer={
          <>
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
            <Button
              type="submit"
              form="issue-ledger-form"
              loading={issuing}
              data-testid="submit-issued-ledger-button"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              Issue Credential
            </Button>
          </>
        }
      >
        <form id="issue-ledger-form" onSubmit={handleIssue} className="space-y-4">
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
              One-Time Custom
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

          <SingleIssueExtraFields
            value={issueExtra}
            onChange={setIssueExtra}
            isTest={isTest}
            resetSignal={issueOpen}
            advancedSlotCount={(issueValidFrom.trim() ? 1 : 0) + (issueStatusMode ? 1 : 0)}
            advancedSlot={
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
                    { value: "REVOCATION_ONLY", label: "Revocation only (standard)" },
                    { value: "SUSPENSION_ONLY", label: "Suspension only (temporary pause)" },
                    {
                      value: "REVOCATION_AND_SUSPENSION",
                      label: "Revocation & suspension",
                    },
                  ]}
                />
              </div>
            }
          />
        </form>
      </Dialog>

      {/* Shared 3-Tab Issued Detail Drawer & Lifecycle Modals */}
      <IssuedDetailDrawer
        orgId={orgId}
        workspaceId={workspaceId}
        credential={detailTarget}
        quickAction={quickAction}
        canWrite={canWrite}
        onClose={closeDetailDrawer}
        onClearQuickAction={handleClearQuickAction}
        onCredentialMutated={async (updated) => {
          if (detailTargetId === updated.id) {
            setDetailFallback(updated);
          }
          await credsQuery.mutate();
        }}
      />
    </div>
  );
}

export default function IssuedCredentialsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading issued credentials…</p>}>
      <IssuedCredentialsPageContent />
    </Suspense>
  );
}
