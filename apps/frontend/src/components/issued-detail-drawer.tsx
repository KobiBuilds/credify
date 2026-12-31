"use client";

import { type FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import {
  BarChart3,
  ExternalLink,
  Mail,
  PauseCircle,
  Pencil,
  PlayCircle,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import {
  ALL_CREDENTIAL_VISIBILITIES,
  ApiError,
  Badge,
  Button,
  Dialog,
  Input,
  Select,
  patchCredential,
  reRenderCredential,
  reinstateCredential,
  resendCredentialEmail,
  revokeCredential,
  suspendCredential,
  useCredentialAnalytics,
  useCredentialEmailDeliveries,
  useToast,
  useVariables,
  type CredentialVisibility,
  type EmailDeliveryStatusKey,
  type IssuedCredentialDto,
} from "@credify/react-shared";

type DrawerTab = "overview" | "email" | "engagement";

export type IssuedQuickAction = {
  credential: IssuedCredentialDto;
  kind: "patch" | "suspend" | "revoke";
};

function formatUtcTimestamp(iso: string | null | undefined, emptyLabel = "—"): string {
  if (!iso) return emptyLabel;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return `${parsed.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function isCredentialEligibleForEmail(row: IssuedCredentialDto): boolean {
  return (
    !row.isTest && row.status === "ACTIVE" && row.effectiveStatus === "ACTIVE" && !row.erasedAt
  );
}

function emailStatusVariant(
  status: EmailDeliveryStatusKey,
): "success" | "brand" | "warning" | "danger" | "neutral" {
  switch (status) {
    case "CLICKED":
    case "OPENED":
    case "DELIVERED":
      return "success";
    case "SENT":
      return "brand";
    case "SOFT_BOUNCED":
    case "SUPPRESSED":
      return "warning";
    case "HARD_BOUNCED":
    case "COMPLAINED":
    case "FAILED":
      return "danger";
    default:
      return "neutral";
  }
}

export interface IssuedDetailDrawerProps {
  orgId: string | null | undefined;
  workspaceId: string | null | undefined;
  credential: IssuedCredentialDto | null;
  quickAction?: IssuedQuickAction | null;
  canWrite: boolean;
  onClose: () => void;
  onClearQuickAction?: () => void;
  onCredentialMutated?: (updated: IssuedCredentialDto) => Promise<void> | void;
}

export function IssuedDetailDrawer({
  orgId,
  workspaceId,
  credential,
  quickAction = null,
  canWrite,
  onClose,
  onClearQuickAction,
  onCredentialMutated,
}: IssuedDetailDrawerProps) {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<DrawerTab>("overview");
  const [resending, setResending] = useState(false);
  const [reRendering, setReRendering] = useState(false);
  const [reinstating, setReinstating] = useState(false);

  // Sub-dialog targets (can be opened either from inside the drawer or via quickAction from table rows)
  const [patchTarget, setPatchTarget] = useState<IssuedCredentialDto | null>(null);
  const [patchRecipientName, setPatchRecipientName] = useState("");
  const [patchRecipientEmail, setPatchRecipientEmail] = useState("");
  const [patchAchievementName, setPatchAchievementName] = useState("");
  const [patchAchievementDescription, setPatchAchievementDescription] = useState("");
  const [patchExpiresAt, setPatchExpiresAt] = useState("");
  const [patchClearExpiresAt, setPatchClearExpiresAt] = useState(false);
  const [patchVisibility, setPatchVisibility] = useState<CredentialVisibility>("PUBLIC");
  const [patching, setPatching] = useState(false);

  const [suspendTarget, setSuspendTarget] = useState<IssuedCredentialDto | null>(null);
  const [suspendReason, setSuspendReason] = useState("");
  const [suspending, setSuspending] = useState(false);

  const [revokeTarget, setRevokeTarget] = useState<IssuedCredentialDto | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revoking, setRevoking] = useState(false);

  const credentialId = credential?.id ?? null;

  useEffect(() => {
    setActiveTab("overview");
  }, [credentialId]);

  useEffect(() => {
    if (!quickAction) return;
    if (quickAction.kind === "patch") {
      openPatchModal(quickAction.credential);
    } else if (quickAction.kind === "suspend") {
      setSuspendTarget(quickAction.credential);
      setSuspendReason("");
    } else if (quickAction.kind === "revoke") {
      setRevokeTarget(quickAction.credential);
      setRevokeReason("");
    }
    onClearQuickAction?.();
  }, [quickAction, onClearQuickAction]);

  const emailDeliveriesQuery = useCredentialEmailDeliveries(
    orgId,
    workspaceId,
    credentialId,
    Boolean(credentialId && activeTab === "email"),
  );

  const engagementQuery = useCredentialAnalytics(
    orgId,
    workspaceId,
    credentialId,
    undefined,
    Boolean(credentialId && activeTab === "engagement"),
  );

  function openPatchModal(row: IssuedCredentialDto) {
    setPatchTarget(row);
    setPatchRecipientName(row.recipientName);
    setPatchRecipientEmail(row.recipientEmail);
    setPatchAchievementName(row.achievementName);
    setPatchAchievementDescription(row.achievementDescription);
    setPatchExpiresAt(row.expiresAt ? row.expiresAt.slice(0, 16) : "");
    setPatchClearExpiresAt(false);
    setPatchVisibility(row.visibility ?? "PUBLIC");
  }

  async function handleResendEmail() {
    if (!orgId || !workspaceId || !credential) return;
    setResending(true);
    try {
      await resendCredentialEmail(orgId, workspaceId, credential.id, apiBaseUrl);
      void emailDeliveriesQuery.mutate();
      toast({
        variant: "success",
        title: "Claim email queued",
        description: `Queued claim email delivery to ${credential.recipientEmail}.`,
      });
    } catch (err) {
      toast({
        variant: "error",
        title: "Could not resend claim email",
        description: err instanceof ApiError ? err.message : "Resend request failed.",
      });
    } finally {
      setResending(false);
    }
  }

  async function handleReRender() {
    if (!orgId || !workspaceId || !credential) return;
    setReRendering(true);
    try {
      await reRenderCredential(
        orgId,
        workspaceId,
        credential.id,
        { designSource: "live" },
        apiBaseUrl,
      );
      toast({
        variant: "success",
        title: "Artifact re-render queued",
        description: "Updated PDF, PNG, and SVG artifacts are rendering in the background.",
      });
    } catch (err) {
      toast({
        variant: "error",
        title: "Re-render failed",
        description: err instanceof ApiError ? err.message : "Could not queue re-render.",
      });
    } finally {
      setReRendering(false);
    }
  }

  async function handlePatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!orgId || !workspaceId || !patchTarget) return;

    let expiresAtPayload: string | null | undefined;
    if (patchClearExpiresAt) {
      expiresAtPayload = null;
    } else if (patchExpiresAt.trim()) {
      const trimmed = patchExpiresAt.trim();
      const parsed = new Date(trimmed.endsWith("Z") ? trimmed : `${trimmed}Z`);
      if (Number.isNaN(parsed.getTime())) {
        toast({
          variant: "error",
          title: "Invalid expiration date",
          description: "Enter a valid UTC expiration date and time.",
        });
        return;
      }
      expiresAtPayload = parsed.toISOString();
    }

    setPatching(true);
    try {
      const updated = await patchCredential(
        orgId,
        workspaceId,
        patchTarget.id,
        {
          recipientName: patchRecipientName.trim(),
          recipientEmail: patchRecipientEmail.trim(),
          achievementName: patchAchievementName.trim(),
          achievementDescription: patchAchievementDescription.trim(),
          visibility: patchVisibility,
          ...(expiresAtPayload !== undefined ? { expiresAt: expiresAtPayload } : {}),
        },
        apiBaseUrl,
      );
      await onCredentialMutated?.(updated);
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

  async function handleSuspend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!orgId || !workspaceId || !suspendTarget) return;
    setSuspending(true);
    try {
      const updated = await suspendCredential(
        orgId,
        workspaceId,
        suspendTarget.id,
        suspendReason.trim() ? { reason: suspendReason.trim() } : {},
        apiBaseUrl,
      );
      await onCredentialMutated?.(updated);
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

  async function handleReinstate() {
    if (!orgId || !workspaceId || !credential) return;
    setReinstating(true);
    try {
      const updated = await reinstateCredential(orgId, workspaceId, credential.id, apiBaseUrl);
      await onCredentialMutated?.(updated);
      toast({ variant: "success", title: "Credential reinstated" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Reinstatement failed",
        description: err instanceof ApiError ? err.message : "Could not reinstate credential.",
      });
    } finally {
      setReinstating(false);
    }
  }

  async function handleRevoke(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!orgId || !workspaceId || !revokeTarget) return;
    setRevoking(true);
    try {
      const updated = await revokeCredential(
        orgId,
        workspaceId,
        revokeTarget.id,
        { reason: revokeReason.trim() || "Revoked by issuer" },
        apiBaseUrl,
      );
      await onCredentialMutated?.(updated);
      setRevokeTarget(null);
      setRevokeReason("");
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

  const deliveries = emailDeliveriesQuery.data?.items ?? [];
  const engagement = engagementQuery.data;

  return (
    <>
      <Dialog
        open={Boolean(credential)}
        onClose={onClose}
        title={credential?.recipientName ?? "Credential Details"}
        description={credential?.achievementName}
        maxWidthClass="max-w-2xl"
      >
        {credential ? (
          <div data-testid="issued-detail-drawer" className="space-y-4">
            {/* Drawer 3-Tab Header */}
            <div
              role="tablist"
              aria-label="Issued credential detail tabs"
              className="flex flex-wrap items-center gap-1.5 border-b border-border pb-3"
            >
              {(
                [
                  { id: "overview", label: "Overview & Actions" },
                  { id: "email", label: "Email Delivery" },
                  { id: "engagement", label: "Engagement" },
                ] as const
              ).map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`drawer-tab-${tab.id}`}
                    onClick={() => setActiveTab(tab.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                      active
                        ? "bg-brand text-brand-fg"
                        : "border border-border bg-surface text-muted hover:text-fg"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Tab 1: Overview & Actions */}
            {activeTab === "overview" ? (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant={
                      credential.effectiveStatus === "ACTIVE"
                        ? "success"
                        : credential.effectiveStatus === "REVOKED"
                          ? "danger"
                          : "warning"
                    }
                  >
                    {credential.effectiveStatus === "NOT_YET_VALID"
                      ? "NOT YET VALID"
                      : credential.effectiveStatus}
                  </Badge>
                  {credential.isTest ? <Badge variant="warning">Sandbox TEST</Badge> : null}
                  <Badge variant="neutral">Revision {credential.revision}</Badge>
                  <Badge variant="neutral">
                    {credential.statusMode === "REVOCATION_ONLY"
                      ? "Revocation Only"
                      : credential.statusMode === "SUSPENSION_ONLY"
                        ? "Suspension Only"
                        : credential.statusMode === "REVOCATION_AND_SUSPENSION"
                          ? "Revocation & Suspension"
                          : credential.statusMode}
                  </Badge>
                  <Badge variant="neutral" data-testid="drawer-visibility-badge">
                    {credential.visibility === "UNLISTED_NOINDEX"
                      ? "Unlisted"
                      : credential.visibility === "OWNER_OTP_ONLY"
                        ? "Owner OTP Only"
                        : "Public"}
                  </Badge>
                </div>

                {credential.revocationReason ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-danger/30 bg-danger/10 p-3 text-xs text-danger"
                  >
                    <strong>Revoked:</strong> {credential.revocationReason} (
                    {formatUtcTimestamp(credential.revokedAt)})
                  </div>
                ) : null}

                {credential.suspensionReason ? (
                  <div
                    role="status"
                    className="rounded-xl border border-warning/30 bg-warning/10 p-3 text-xs text-warning"
                  >
                    <strong>Suspended:</strong> {credential.suspensionReason} (
                    {formatUtcTimestamp(credential.suspendedAt)})
                  </div>
                ) : null}

                <dl className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-bg p-4 text-xs sm:grid-cols-2">
                  <div>
                    <dt className="font-semibold text-muted">Public Code</dt>
                    <dd className="mt-0.5 font-mono text-fg" data-testid="drawer-public-code">
                      {credential.publicCode}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-muted">Recipient Email</dt>
                    <dd className="mt-0.5 text-fg break-all" data-testid="drawer-recipient-email">
                      {credential.recipientEmail}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-muted">Issued At</dt>
                    <dd className="mt-0.5 text-fg">{formatUtcTimestamp(credential.issuedAt)}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-muted">Valid From</dt>
                    <dd className="mt-0.5 text-fg">{formatUtcTimestamp(credential.validFrom)}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-muted">Expires At</dt>
                    <dd className="mt-0.5 text-fg" data-testid="drawer-expires-at">
                      {formatUtcTimestamp(credential.expiresAt, "No expiration")}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-muted">External ID</dt>
                    <dd className="mt-0.5 font-mono text-fg">{credential.externalId ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-muted">First Viewed</dt>
                    <dd className="mt-0.5 text-fg">
                      {formatUtcTimestamp(credential.firstViewedAt, "Not yet viewed")}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-muted">Claimed At</dt>
                    <dd className="mt-0.5 text-fg">
                      {formatUtcTimestamp(credential.claimedAt, "Not yet claimed")}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="font-semibold text-muted">Issuer DID</dt>
                    <dd className="mt-0.5 font-mono text-fg break-all">{credential.issuerDid}</dd>
                  </div>
                </dl>

                <div
                  data-testid="issued-detail-actions"
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4"
                >
                  <Link
                    href={`/c/${credential.publicCode ?? credential.id}`}
                    target="_blank"
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                  >
                    Open Portal
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>

                  {canWrite ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="drawer-resend-email-button"
                        disabled={!isCredentialEligibleForEmail(credential)}
                        loading={resending}
                        title={
                          isCredentialEligibleForEmail(credential)
                            ? "Queue a fresh claim email to the recipient"
                            : "Claim email resend is only available for live ACTIVE credentials"
                        }
                        onClick={() => void handleResendEmail()}
                      >
                        <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                        Resend Claim Email
                      </Button>

                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid="drawer-rerender-button"
                        disabled={credential.status === "REVOKED" || Boolean(credential.erasedAt)}
                        loading={reRendering}
                        onClick={() => void handleReRender()}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        Re-render Artifacts
                      </Button>

                      {credential.status !== "REVOKED" &&
                      credential.status !== "SUSPENDED" &&
                      !credential.erasedAt ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          data-testid="drawer-edit-button"
                          onClick={() => openPatchModal(credential)}
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          Edit Details
                        </Button>
                      ) : null}

                      {credential.status === "ACTIVE" &&
                      credential.effectiveStatus !== "EXPIRED" &&
                      credential.statusMode !== "REVOCATION_ONLY" ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setSuspendTarget(credential);
                            setSuspendReason("");
                          }}
                        >
                          <PauseCircle className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
                          Suspend
                        </Button>
                      ) : null}

                      {credential.status === "SUSPENDED" ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={reinstating}
                          onClick={() => void handleReinstate()}
                        >
                          <PlayCircle className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                          Reinstate
                        </Button>
                      ) : null}

                      {credential.status !== "REVOKED" &&
                      credential.statusMode !== "SUSPENSION_ONLY" ? (
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => {
                            setRevokeTarget(credential);
                            setRevokeReason("");
                          }}
                        >
                          <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                          Revoke
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* Tab 2: Email Delivery Timeline */}
            {activeTab === "email" ? (
              <div data-testid="drawer-email-timeline" className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-fg">Email Delivery History</h3>
                    <p className="text-xs text-muted">
                      Chronological delivery, open, click, and bounce telemetry for{" "}
                      {credential.recipientEmail}.
                    </p>
                  </div>
                  {canWrite ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!isCredentialEligibleForEmail(credential)}
                      loading={resending}
                      onClick={() => void handleResendEmail()}
                    >
                      <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                      Resend Email
                    </Button>
                  ) : null}
                </div>

                {emailDeliveriesQuery.isLoading ? (
                  <p className="text-xs text-muted">Loading email delivery history…</p>
                ) : emailDeliveriesQuery.error ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-xs text-danger"
                  >
                    {emailDeliveriesQuery.error.message}
                  </div>
                ) : deliveries.length === 0 ? (
                  <div className="rounded-xl border border-border bg-bg p-6 text-center text-xs text-muted">
                    No email delivery attempts have been recorded for this credential yet.
                  </div>
                ) : (
                  <ol className="space-y-2.5">
                    {deliveries.map((item) => (
                      <li
                        key={item.id}
                        className="rounded-xl border border-border bg-bg p-3.5 text-xs space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={emailStatusVariant(item.status)}>
                              {item.status.replace(/_/g, " ")}
                            </Badge>
                            <span className="font-semibold text-fg">
                              {item.kind.replace(/_/g, " ")}
                            </span>
                            <span className="font-mono text-[11px] text-muted">
                              via {item.provider}
                            </span>
                          </div>
                          <span className="text-[11px] text-muted">
                            {formatUtcTimestamp(item.createdAt)}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-[11px] text-muted sm:grid-cols-4">
                          {item.sentAt ? (
                            <span>Sent: {formatUtcTimestamp(item.sentAt)}</span>
                          ) : null}
                          {item.deliveredAt ? (
                            <span>Delivered: {formatUtcTimestamp(item.deliveredAt)}</span>
                          ) : null}
                          {item.openedAt ? (
                            <span>Opened: {formatUtcTimestamp(item.openedAt)}</span>
                          ) : null}
                          {item.clickedAt ? (
                            <span>Clicked: {formatUtcTimestamp(item.clickedAt)}</span>
                          ) : null}
                          {item.bouncedAt ? (
                            <span className="text-danger">
                              Bounced: {formatUtcTimestamp(item.bouncedAt)}
                            </span>
                          ) : null}
                          {item.complainedAt ? (
                            <span className="text-danger">
                              Complained: {formatUtcTimestamp(item.complainedAt)}
                            </span>
                          ) : null}
                        </div>

                        {item.bounceReason || item.errorSummary ? (
                          <div className="rounded-lg border border-danger/30 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger">
                            {item.bounceType ? `[${item.bounceType}] ` : ""}
                            {item.bounceReason || item.errorSummary}
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            ) : null}

            {/* Tab 3: Engagement Analytics */}
            {activeTab === "engagement" ? (
              <div data-testid="drawer-engagement-panel" className="space-y-4">
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-brand" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-fg">Per-Credential Engagement</h3>
                </div>

                {engagementQuery.isLoading ? (
                  <p className="text-xs text-muted">Loading engagement telemetry…</p>
                ) : engagementQuery.error ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-xs text-danger"
                  >
                    {engagementQuery.error.message}
                  </div>
                ) : engagement ? (
                  <>
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                      <div className="rounded-xl border border-border bg-bg p-3">
                        <p className="text-[11px] text-muted">Views (Unique)</p>
                        <p className="mt-1 text-lg font-bold text-fg">
                          {engagement.totals.totalViews}{" "}
                          <span className="text-xs font-normal text-muted">
                            ({engagement.totals.totalUniqueViews})
                          </span>
                        </p>
                      </div>
                      <div className="rounded-xl border border-border bg-bg p-3">
                        <p className="text-[11px] text-muted">Downloads</p>
                        <p className="mt-1 text-lg font-bold text-fg">
                          {engagement.totals.totalDownloads}
                        </p>
                      </div>
                      <div className="rounded-xl border border-border bg-bg p-3">
                        <p className="text-[11px] text-muted">Shares</p>
                        <p className="mt-1 text-lg font-bold text-fg">
                          {engagement.totals.totalShares}
                        </p>
                      </div>
                      <div className="rounded-xl border border-border bg-bg p-3">
                        <p className="text-[11px] text-muted">Verifications</p>
                        <p className="mt-1 text-lg font-bold text-fg">
                          {engagement.totals.totalVerifies}
                        </p>
                      </div>
                      <div className="rounded-xl border border-border bg-bg p-3">
                        <p className="text-[11px] text-muted">CTA Clicks</p>
                        <p className="mt-1 text-lg font-bold text-fg">
                          {engagement.totals.totalCtaClicks ?? 0}
                        </p>
                      </div>
                      <div className="rounded-xl border border-border bg-bg p-3">
                        <p className="text-[11px] text-muted">Claimed</p>
                        <p className="mt-1 text-xs font-semibold text-fg">
                          {formatUtcTimestamp(engagement.claimedAt, "Unclaimed")}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="rounded-xl border border-border bg-bg p-3.5 text-xs space-y-1.5">
                        <p className="font-semibold text-fg">Downloads by Format</p>
                        <div className="flex justify-between text-muted">
                          <span>PDF</span>
                          <span className="font-mono text-fg">
                            {engagement.totals.downloadsByFormat.pdf}
                          </span>
                        </div>
                        <div className="flex justify-between text-muted">
                          <span>PNG</span>
                          <span className="font-mono text-fg">
                            {engagement.totals.downloadsByFormat.png}
                          </span>
                        </div>
                        <div className="flex justify-between text-muted">
                          <span>SVG</span>
                          <span className="font-mono text-fg">
                            {engagement.totals.downloadsByFormat.svg}
                          </span>
                        </div>
                        <div className="flex justify-between text-muted">
                          <span>JSON-LD</span>
                          <span className="font-mono text-fg">
                            {engagement.totals.downloadsByFormat.jsonld}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-xl border border-border bg-bg p-3.5 text-xs space-y-1.5">
                        <p className="font-semibold text-fg">Shares by Channel</p>
                        <div className="flex justify-between text-muted">
                          <span>LinkedIn Profile</span>
                          <span className="font-mono text-fg">
                            {(engagement.totals.sharesByChannel.linkedinProfile ?? 0) === 0 &&
                            (engagement.totals.sharesByChannel.linkedinFeed ?? 0) === 0
                              ? engagement.totals.sharesByChannel.linkedin
                              : (engagement.totals.sharesByChannel.linkedinProfile ?? 0)}
                          </span>
                        </div>
                        <div className="flex justify-between text-muted">
                          <span>LinkedIn Feed</span>
                          <span className="font-mono text-fg">
                            {engagement.totals.sharesByChannel.linkedinFeed ?? 0}
                          </span>
                        </div>
                        <div className="flex justify-between text-muted">
                          <span>Copy Link</span>
                          <span className="font-mono text-fg">
                            {engagement.totals.sharesByChannel.copyLink}
                          </span>
                        </div>
                        <div className="flex justify-between text-muted">
                          <span>Wallets / X / Email / Embed</span>
                          <span className="font-mono text-fg">
                            {(engagement.totals.sharesByChannel.wallet ?? 0) +
                              (engagement.totals.sharesByChannel.x ?? 0) +
                              (engagement.totals.sharesByChannel.email ?? 0) +
                              (engagement.totals.sharesByChannel.embed ?? 0)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <p className="text-[11px] text-muted">
                      First viewed: {formatUtcTimestamp(engagement.firstViewedAt, "Not yet viewed")}
                    </p>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      {/* Live-Patch Modal */}
      <Dialog
        open={Boolean(patchTarget)}
        onClose={() => setPatchTarget(null)}
        title="Live-Patch Credential"
        description="Updates recipient or achievement details, re-signs the OB 3.0 credential, and triggers async re-rendering."
      >
        {patchTarget ? (
          <form onSubmit={handlePatch} className="space-y-4">
            <Input
              label="Recipient name"
              required
              value={patchRecipientName}
              onChange={(e) => setPatchRecipientName(e.target.value)}
            />
            <Input
              label="Recipient email"
              type="email"
              required
              value={patchRecipientEmail}
              onChange={(e) => setPatchRecipientEmail(e.target.value)}
            />
            <Input
              label="Achievement name"
              required
              value={patchAchievementName}
              onChange={(e) => setPatchAchievementName(e.target.value)}
            />
            <div className="space-y-1.5">
              <label htmlFor="patch-achievement-desc" className="block text-sm font-medium text-fg">
                Achievement description
              </label>
              <textarea
                id="patch-achievement-desc"
                rows={2}
                required
                value={patchAchievementDescription}
                onChange={(e) => setPatchAchievementDescription(e.target.value)}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-fg focus:border-brand focus:outline-none"
              />
            </div>
            <Select
              label="Visibility"
              data-testid="patch-visibility-select"
              value={patchVisibility}
              onChange={(e) => setPatchVisibility(e.target.value as CredentialVisibility)}
              options={ALL_CREDENTIAL_VISIBILITIES.map((vis) => ({
                value: vis,
                label:
                  vis === "PUBLIC"
                    ? "Public (anyone with link)"
                    : vis === "UNLISTED_NOINDEX"
                      ? "Unlisted (noindex)"
                      : "Owner OTP Only (private)",
              }))}
            />
            <div className="space-y-2">
              <Input
                label="Expires At (UTC)"
                type="datetime-local"
                disabled={patchClearExpiresAt}
                value={patchExpiresAt}
                onChange={(e) => setPatchExpiresAt(e.target.value)}
                hint="Optional. Leave unchanged or set a new UTC expiration timestamp."
              />
              <label className="flex items-center gap-2 text-xs text-fg cursor-pointer">
                <input
                  type="checkbox"
                  checked={patchClearExpiresAt}
                  onChange={(e) => {
                    setPatchClearExpiresAt(e.target.checked);
                    if (e.target.checked) {
                      setPatchExpiresAt("");
                    }
                  }}
                  className="h-4 w-4 rounded border-border accent-brand"
                />
                <span>Clear expiration (credential never expires)</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setPatchTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" loading={patching} data-testid="save-patch-credential-button">
                Save &amp; Re-Render
              </Button>
            </div>
          </form>
        ) : null}
      </Dialog>

      {/* Suspend Modal */}
      <Dialog
        open={Boolean(suspendTarget)}
        onClose={() => setSuspendTarget(null)}
        title="Suspend Credential"
        description={`Temporarily suspend credential for ${suspendTarget?.recipientName ?? ""}? You can reinstate it later.`}
      >
        {suspendTarget ? (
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
        ) : null}
      </Dialog>

      {/* Revoke Modal */}
      <Dialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        title="Revoke Credential"
        description={`Revoke credential for ${revokeTarget?.recipientName ?? ""}?`}
      >
        {revokeTarget ? (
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
        ) : null}
      </Dialog>
    </>
  );
}
