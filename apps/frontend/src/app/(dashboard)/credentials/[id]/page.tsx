"use client";

import { type FormEvent, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  Award,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Mail,
  Palette,
  PauseCircle,
  PlayCircle,
  Save,
  Send,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  ApiError,
  BRAND_HEX_COLOR_REGEX,
  Badge,
  Button,
  DataTable,
  Dialog,
  Input,
  Select,
  createCredential,
  deleteAchievement,
  getContrastingTextColor,
  reinstateCredential,
  revokeCredential,
  suspendCredential,
  updateAchievement,
  useAchievement,
  useCredentials,
  useDesigns,
  useOrgBranding,
  useToast,
  useVariables,
  type AchievementMetadataDto,
  type CredentialCryptosuiteKey,
  type CredentialStatusMode,
  type IssuedCredentialDto,
} from "@credify/react-shared";
import { AchievementObv3Panel } from "../../../../components/achievement-obv3-panel";
import { StarterPreviewImage } from "../../../../components/starter-preview-image";
import { useTenant } from "../../../../context/tenant-context";
import { isLoopbackOriginUrl, sanitizeExternalUrl } from "../../../../lib/navigation";

type HubTab = "overview" | "issued" | "obv3" | "delivery";

export default function CredentialHubPage() {
  const params = useParams<{ id: string }>();
  const achievementId = params?.id;
  const router = useRouter();
  const { apiBaseUrl, mainUrl } = useVariables();
  const { toast } = useToast();
  const { activeOrg, activeWorkspace } = useTenant();

  const orgId = activeOrg?.id;
  const workspaceId = activeWorkspace?.id;
  const canManage =
    activeOrg?.role === "OWNER" ||
    activeOrg?.role === "ADMIN" ||
    activeWorkspace?.role === "OWNER" ||
    activeWorkspace?.role === "ADMIN" ||
    activeWorkspace?.role === "MEMBER";

  const achievementQuery = useAchievement(orgId, workspaceId, achievementId);
  const designsQuery = useDesigns(orgId, workspaceId);
  const brandingQuery = useOrgBranding(orgId, Boolean(orgId));
  const [issuedPage, setIssuedPage] = useState(1);
  const [issuedSearch, setIssuedSearch] = useState("");
  const issuedQuery = useCredentials(
    orgId,
    workspaceId,
    { page: issuedPage, limit: 20, achievementId, q: issuedSearch },
    Boolean(achievementId),
  );

  const achievement = achievementQuery.data;
  const allDesigns = useMemo(() => designsQuery.data?.items ?? [], [designsQuery.data?.items]);
  const certDesigns = useMemo(
    () => allDesigns.filter((d) => d.kind === "CERTIFICATE"),
    [allDesigns],
  );
  const badgeDesigns = useMemo(() => allDesigns.filter((d) => d.kind === "BADGE"), [allDesigns]);

  const [activeTab, setActiveTab] = useState<HubTab>("overview");

  // Editable Achievement fields
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [criteriaNarrative, setCriteriaNarrative] = useState("");
  const [certificateDesignId, setCertificateDesignId] = useState<string>("");
  const [badgeDesignId, setBadgeDesignId] = useState<string>("");
  const [achievementType, setAchievementType] = useState("");
  const [achievementMetadata, setAchievementMetadata] = useState<AchievementMetadataDto>({});
  const [defaultCryptosuite, setDefaultCryptosuite] =
    useState<CredentialCryptosuiteKey>("eddsa-rdfc-2022");
  const [defaultMandatoryPointersText, setDefaultMandatoryPointersText] = useState("");
  const [defaultStatusMode, setDefaultStatusMode] =
    useState<CredentialStatusMode>("REVOCATION_ONLY");
  const [defaultExpiresInDays, setDefaultExpiresInDays] = useState("");
  const [emailSubjectTemplate, setEmailSubjectTemplate] = useState("");
  const [emailIntroText, setEmailIntroText] = useState("");
  const [saving, setSaving] = useState(false);

  // Issue modal
  const [issueOpen, setIssueOpen] = useState(false);
  const [recipientName, setRecipientName] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [issueValidFrom, setIssueValidFrom] = useState("");
  const [issuing, setIssuing] = useState(false);

  // Delete / Revoke / Suspend modals
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<IssuedCredentialDto | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revoking, setRevoking] = useState(false);
  const [suspendTarget, setSuspendTarget] = useState<IssuedCredentialDto | null>(null);
  const [suspendReason, setSuspendReason] = useState("");
  const [suspending, setSuspending] = useState(false);
  const [reinstatingId, setReinstatingId] = useState<string | null>(null);

  useEffect(() => {
    if (!achievement) return;
    setName(achievement.name);
    setDescription(achievement.description);
    setCriteriaNarrative(achievement.criteriaNarrative ?? "");
    setCertificateDesignId(achievement.certificateDesignId ?? "");
    setBadgeDesignId(achievement.badgeDesignId ?? "");
    setAchievementType(achievement.achievementType ?? "");
    setAchievementMetadata(achievement.achievementMetadata ?? {});
    setDefaultCryptosuite(
      achievement.defaultCryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : "eddsa-rdfc-2022",
    );
    setDefaultMandatoryPointersText((achievement.defaultMandatoryPointers ?? []).join("\n"));
    setDefaultStatusMode(achievement.defaultStatusMode ?? "REVOCATION_ONLY");
    setDefaultExpiresInDays(
      achievement.defaultExpiresInDays !== null ? String(achievement.defaultExpiresInDays) : "",
    );
    setEmailSubjectTemplate(achievement.emailSubjectTemplate ?? "");
    setEmailIntroText(achievement.emailIntroText ?? "");
  }, [achievement]);

  const allowLoopbackHttp = isLoopbackOriginUrl(mainUrl) || isLoopbackOriginUrl(apiBaseUrl);
  const urlOptions = {
    allowRelativePaths: ["/api/public/", "/api/storage/public/"],
    allowLoopbackHttp,
  } as const;

  async function handleSave() {
    if (!orgId || !workspaceId || !achievement) return;
    const pointers = defaultMandatoryPointersText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const trimmedDays = defaultExpiresInDays.trim();
    const parsedDays = trimmedDays ? Number(trimmedDays) : null;
    if (trimmedDays && (!Number.isInteger(parsedDays) || parsedDays! < 1 || parsedDays! > 36500)) {
      toast({
        variant: "error",
        title: "Invalid expiration days",
        description: "Enter an integer between 1 and 36500, or leave blank for non-expiring.",
      });
      return;
    }

    setSaving(true);
    try {
      await updateAchievement(
        orgId,
        workspaceId,
        achievement.id,
        {
          name: name.trim() || achievement.name,
          description: description.trim() || achievement.description,
          criteriaNarrative: criteriaNarrative.trim() ? criteriaNarrative.trim() : null,
          certificateDesignId: certificateDesignId || null,
          badgeDesignId: badgeDesignId || null,
          achievementType: achievementType.trim() ? achievementType.trim() : null,
          achievementMetadata:
            Object.keys(achievementMetadata).length > 0 ? achievementMetadata : null,
          defaultCryptosuite,
          defaultMandatoryPointers:
            defaultCryptosuite === "ecdsa-sd-2023" && pointers.length > 0 ? pointers : null,
          defaultStatusMode,
          defaultExpiresInDays: parsedDays,
          emailSubjectTemplate: emailSubjectTemplate.trim() ? emailSubjectTemplate.trim() : null,
          emailIntroText: emailIntroText.trim() ? emailIntroText.trim() : null,
        },
        apiBaseUrl,
      );
      await achievementQuery.mutate();
      toast({ variant: "success", title: "Credential settings saved" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to save credential",
        description: err instanceof ApiError ? err.message : "Could not save changes.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleIssue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!orgId || !workspaceId || !achievement) return;
    const trimmedValidFrom = issueValidFrom.trim();
    const parsedValidFrom = trimmedValidFrom
      ? new Date(trimmedValidFrom.endsWith("Z") ? trimmedValidFrom : `${trimmedValidFrom}Z`)
      : null;
    if (parsedValidFrom && Number.isNaN(parsedValidFrom.getTime())) {
      toast({
        variant: "error",
        title: "Invalid Valid From date",
        description: "Enter a valid UTC date and time.",
      });
      return;
    }

    setIssuing(true);
    try {
      const issued = await createCredential(
        orgId,
        workspaceId,
        {
          achievementId: achievement.id,
          recipientName: recipientName.trim(),
          recipientEmail: recipientEmail.trim(),
          ...(parsedValidFrom ? { validFrom: parsedValidFrom.toISOString() } : {}),
        },
        apiBaseUrl,
      );
      await Promise.all([achievementQuery.mutate(), issuedQuery.mutate()]);
      setIssueOpen(false);
      setRecipientName("");
      setRecipientEmail("");
      setIssueValidFrom("");
      setActiveTab("issued");
      toast({
        variant: "success",
        title: `Issued to ${issued.recipientName}`,
      });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to issue credential",
        description: err instanceof ApiError ? err.message : "Issuance failed.",
      });
    } finally {
      setIssuing(false);
    }
  }

  async function handleDelete() {
    if (!orgId || !workspaceId || !achievement) return;
    setDeleting(true);
    try {
      await deleteAchievement(orgId, workspaceId, achievement.id, apiBaseUrl);
      toast({ variant: "success", title: `Deleted "${achievement.name}"` });
      router.push("/credentials");
    } catch (err) {
      toast({
        variant: "error",
        title: "Cannot delete credential",
        description: err instanceof ApiError ? err.message : "Delete failed.",
      });
    } finally {
      setDeleting(false);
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
      await issuedQuery.mutate();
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
      await issuedQuery.mutate();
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
      await issuedQuery.mutate();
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

  if (achievementQuery.isLoading) {
    return <p className="text-sm text-muted">Loading credential hub…</p>;
  }
  if (achievementQuery.error || !achievement) {
    return (
      <div className="space-y-4">
        <Link href="/credentials" className="inline-flex items-center gap-1.5 text-sm text-brand">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Credentials
        </Link>
        <div
          role="alert"
          className="rounded-xl border border-danger/30 bg-danger/10 p-4 text-sm text-danger"
        >
          {achievementQuery.error?.message ?? "Credential not found."}
        </div>
      </div>
    );
  }

  const selectedCertDesign = certDesigns.find((d) => d.id === certificateDesignId) ?? null;
  const selectedBadgeDesign = badgeDesigns.find((d) => d.id === badgeDesignId) ?? null;
  const emailPreviewSubject = (
    emailSubjectTemplate.trim() || "You earned {{achievement_name}} from {{issuer_name}}"
  )
    .replace(/\{\{\s*achievement_name\s*\}\}/g, name || achievement.name)
    .replace(/\{\{\s*issuer_name\s*\}\}/g, activeOrg?.name ?? "Your Organization")
    .replace(/\{\{\s*recipient_name\s*\}\}/g, "Ada Lovelace");

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <Link
            href="/credentials"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-fg"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            All Credentials
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-fg">{achievement.name}</h1>
            {certificateDesignId && badgeDesignId ? (
              <Badge variant="brand">Certificate + Badge</Badge>
            ) : badgeDesignId ? (
              <Badge variant="brand">Badge only</Badge>
            ) : (
              <Badge variant="neutral">Certificate</Badge>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/batch?achievementId=${encodeURIComponent(achievement.id)}`}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-border bg-surface px-3.5 text-sm font-medium text-fg hover:border-brand hover:text-brand"
          >
            <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
            Batch Issue
          </Link>
          {canManage && (
            <>
              <Button variant="secondary" onClick={() => setIssueOpen(true)}>
                <Send className="h-4 w-4" aria-hidden="true" />
                Issue to Recipient
              </Button>
              <Button loading={saving} onClick={handleSave} data-testid="save-achievement-button">
                <Save className="h-4 w-4" aria-hidden="true" />
                Save Changes
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Credential sections"
        className="flex flex-wrap items-center gap-2 border-b border-border pb-3"
      >
        {(
          [
            { id: "overview", label: "Overview & Visuals", icon: Palette },
            {
              id: "issued",
              label: `Issued (${issuedQuery.data?.total ?? achievement.issuedCount ?? 0})`,
              icon: Award,
            },
            { id: "obv3", label: "OB 3.0 & Skills", icon: ShieldCheck },
            { id: "delivery", label: "Delivery & Email", icon: Mail },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`credential-hub-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors cursor-pointer ${
                active
                  ? "bg-brand text-white shadow-xs"
                  : "border border-border bg-surface text-muted hover:text-fg"
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab 1: Overview & Visuals */}
      {activeTab === "overview" && (
        <div className="space-y-6">
          <section className="rounded-2xl border border-border bg-surface p-6 space-y-4">
            <h2 className="text-base font-semibold text-fg">Credential Details</h2>
            <Input
              label="Credential name"
              disabled={!canManage}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <div className="space-y-1.5">
              <label htmlFor="ach-description" className="block text-sm font-medium text-fg">
                Description
              </label>
              <textarea
                id="ach-description"
                rows={3}
                disabled={!canManage}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-fg focus:border-brand focus:outline-none"
              />
            </div>
            <Input
              label="Criteria narrative (optional)"
              disabled={!canManage}
              value={criteriaNarrative}
              onChange={(e) => setCriteriaNarrative(e.target.value)}
            />
          </section>

          {/* Linked Visual Designs */}
          <section className="grid grid-cols-1 gap-5 md:grid-cols-2">
            {/* Certificate Design Card */}
            <div className="rounded-2xl border border-border bg-surface p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 text-brand" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-fg">Certificate Deliverable</h3>
                </div>
                {selectedCertDesign && (
                  <Link
                    href={`/designs/${selectedCertDesign.id}`}
                    className="text-xs font-medium text-brand hover:underline"
                  >
                    Open in Studio
                  </Link>
                )}
              </div>

              <Select
                label="Linked Certificate Design"
                disabled={!canManage}
                value={certificateDesignId}
                onChange={(e) => setCertificateDesignId(e.target.value)}
                options={[
                  { value: "", label: "None (do not issue a PDF certificate)" },
                  ...certDesigns.map((d) => ({ value: d.id, label: d.name })),
                ]}
              />

              <div className="flex aspect-[16/10] w-full items-center justify-center rounded-xl border border-border bg-surface-elevated/40 p-3">
                {selectedCertDesign?.starterKey ? (
                  <StarterPreviewImage
                    orgId={orgId}
                    workspaceId={workspaceId}
                    starterKey={selectedCertDesign.starterKey}
                    tintMode={selectedCertDesign.tintMode}
                    accentColorHex={selectedCertDesign.accentColorHex}
                    alt={selectedCertDesign.name}
                    className="h-full w-full rounded"
                  />
                ) : selectedCertDesign?.backgroundUrl ? (
                  <img
                    src={
                      sanitizeExternalUrl(selectedCertDesign.backgroundUrl, urlOptions) ?? undefined
                    }
                    alt={selectedCertDesign.name}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <span className="text-xs text-muted">
                    {certificateDesignId ? "Blank Certificate canvas" : "No Certificate linked"}
                  </span>
                )}
              </div>
            </div>

            {/* Badge Design Card */}
            <div className="rounded-2xl border border-border bg-surface p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Award className="h-4 w-4 text-brand" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-fg">Digital Badge Deliverable</h3>
                </div>
                {selectedBadgeDesign && (
                  <Link
                    href={`/designs/${selectedBadgeDesign.id}`}
                    className="text-xs font-medium text-brand hover:underline"
                  >
                    Open in Studio
                  </Link>
                )}
              </div>

              <Select
                label="Linked Digital Badge Design"
                disabled={!canManage}
                value={badgeDesignId}
                onChange={(e) => setBadgeDesignId(e.target.value)}
                options={[
                  { value: "", label: "None (do not issue a transparent badge)" },
                  ...badgeDesigns.map((d) => ({ value: d.id, label: d.name })),
                ]}
              />

              <div className="flex aspect-[16/10] w-full items-center justify-center rounded-xl border border-border bg-surface-elevated/40 p-3">
                {selectedBadgeDesign?.starterKey ? (
                  <StarterPreviewImage
                    orgId={orgId}
                    workspaceId={workspaceId}
                    starterKey={selectedBadgeDesign.starterKey}
                    tintMode={selectedBadgeDesign.tintMode}
                    accentColorHex={selectedBadgeDesign.accentColorHex}
                    transparentBg={true}
                    alt={selectedBadgeDesign.name}
                    className="h-40 w-40 rounded-lg"
                  />
                ) : selectedBadgeDesign?.backgroundUrl ? (
                  <img
                    src={
                      sanitizeExternalUrl(selectedBadgeDesign.backgroundUrl, urlOptions) ??
                      undefined
                    }
                    alt={selectedBadgeDesign.name}
                    className="h-40 w-40 object-contain"
                  />
                ) : (
                  <span className="text-xs text-muted">
                    {badgeDesignId ? "Blank Badge canvas" : "No Digital Badge linked"}
                  </span>
                )}
              </div>
            </div>
          </section>

          {canManage && (
            <div className="flex justify-end">
              <Button variant="danger" size="sm" onClick={() => setDeleteOpen(true)}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Delete Credential
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Issued Credentials for this Achievement */}
      {activeTab === "issued" && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="w-full max-w-sm">
              <Input
                label="Search recipients"
                value={issuedSearch}
                onChange={(e) => {
                  setIssuedSearch(e.target.value);
                  setIssuedPage(1);
                }}
                placeholder="Name or email…"
              />
            </div>
            {canManage && (
              <Button onClick={() => setIssueOpen(true)}>
                <Send className="h-4 w-4" aria-hidden="true" />
                Issue to Recipient
              </Button>
            )}
          </div>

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
                key: "deliverables",
                header: "Deliverables",
                cell: (row) => {
                  const hasC = Boolean(row.certificateDesignId || row.certificatePdfKey);
                  const hasB = Boolean(row.badgeDesignId || row.badgePngKey);
                  return (
                    <Badge variant={hasB ? "brand" : "neutral"}>
                      {hasC && hasB ? "Cert + Badge" : hasB ? "Badge" : "Certificate"}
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
                    {row.effectiveStatus === "NOT_YET_VALID"
                      ? "NOT YET VALID"
                      : row.effectiveStatus}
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
                  <div className="flex items-center gap-2">
                    <Link
                      href={`/c/${row.publicCode ?? row.id}`}
                      target="_blank"
                      className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
                    >
                      Portal
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </Link>
                    {canManage &&
                      row.status === "ACTIVE" &&
                      row.effectiveStatus !== "EXPIRED" &&
                      row.statusMode !== "REVOCATION_ONLY" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setSuspendTarget(row);
                            setSuspendReason("");
                          }}
                        >
                          <PauseCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          Suspend
                        </Button>
                      )}
                    {canManage && row.status === "SUSPENDED" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={reinstatingId === row.id}
                        onClick={() => void handleReinstate(row)}
                      >
                        <PlayCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        Reinstate
                      </Button>
                    )}
                    {canManage &&
                      row.status !== "REVOKED" &&
                      row.statusMode !== "SUSPENSION_ONLY" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setRevokeTarget(row);
                            setRevokeReason("");
                          }}
                        >
                          Revoke
                        </Button>
                      )}
                  </div>
                ),
              },
            ]}
            data={issuedQuery.data?.items ?? []}
            rowKey={(r) => r.id}
            emptyState={
              <p className="py-6 text-center text-sm text-muted">
                No credentials issued under this definition yet.
              </p>
            }
          />
        </section>
      )}

      {/* Tab 3: OB 3.0 & Skills */}
      {activeTab === "obv3" && (
        <AchievementObv3Panel
          orgId={orgId}
          workspaceId={workspaceId}
          achievement={achievement}
          defaultExpanded={true}
          canManage={canManage}
          achievementType={achievementType}
          onAchievementTypeChange={setAchievementType}
          metadata={achievementMetadata}
          onMetadataChange={setAchievementMetadata}
          defaultCryptosuite={defaultCryptosuite}
          onDefaultCryptosuiteChange={setDefaultCryptosuite}
          defaultMandatoryPointersText={defaultMandatoryPointersText}
          onDefaultMandatoryPointersTextChange={setDefaultMandatoryPointersText}
          onEndorsementsMutated={() => achievementQuery.mutate()}
        />
      )}

      {/* Tab 4: Delivery & Email */}
      {activeTab === "delivery" && (
        <section className="rounded-2xl border border-border bg-surface p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-fg">
              Status Lists, Expiration &amp; Claim Email
            </h2>
            <p className="text-xs text-muted">
              Defaults applied automatically whenever this Credential is issued via Dashboard, B2B
              API, Batch Studio, or LTI 1.3.
            </p>
          </div>

          <div className="space-y-1.5">
            <Select
              label="Status List Mode"
              disabled={!canManage}
              value={defaultStatusMode}
              onChange={(e) => setDefaultStatusMode(e.target.value as CredentialStatusMode)}
              options={[
                {
                  value: "REVOCATION_ONLY",
                  label: "Revocation only (Strict OB 3.0 Certified)",
                },
                {
                  value: "SUSPENSION_ONLY",
                  label: "Suspension only (Strict OB 3.0 Certified — reversible)",
                },
                {
                  value: "REVOCATION_AND_SUSPENSION",
                  label: "Revocation + Suspension (W3C VC 2.0 Extended)",
                },
              ]}
            />
            <p className="text-xs text-muted">
              <strong>Revocation only</strong> (default) and <strong>Suspension only</strong> emit a
              single-object <code>credentialStatus</code> passing strict 1EdTech OB 3.0 JSON Schema.{" "}
              <strong>Revocation + Suspension</strong> emits a 2-entry W3C VC 2.0 array supporting
              both reversible suspension and permanent revocation outside strict single-object OB
              3.0 schema validation.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input
              label="Default expiration (days)"
              type="number"
              min={1}
              max={36500}
              disabled={!canManage}
              value={defaultExpiresInDays}
              onChange={(e) => setDefaultExpiresInDays(e.target.value)}
              placeholder="Never expires"
              hint="Computed relative to validFrom. Leave blank for credentials that do not expire."
            />
            <Input
              label="Email subject template"
              disabled={!canManage}
              value={emailSubjectTemplate}
              onChange={(e) => setEmailSubjectTemplate(e.target.value)}
              placeholder="You earned {{achievement_name}} from {{issuer_name}}"
              hint="Supports {{achievement_name}}, {{issuer_name}}, {{recipient_name}}."
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="email-intro-text" className="block text-sm font-medium text-fg">
              Custom email intro paragraph (optional)
            </label>
            <textarea
              id="email-intro-text"
              rows={3}
              disabled={!canManage}
              value={emailIntroText}
              onChange={(e) => setEmailIntroText(e.target.value)}
              placeholder="Congratulations {{recipient_name}} on completing {{achievement_name}}! Verify code: {{public_code}}."
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-fg focus:border-brand focus:outline-none"
            />
            <p className="text-xs text-muted">
              Supports <code>{"{{recipient_name}}"}</code>, <code>{"{{achievement_name}}"}</code>,{" "}
              <code>{"{{issuer_name}}"}</code>, and <code>{"{{public_code}}"}</code>.
            </p>
          </div>

          {(() => {
            const previewIssuerName = activeOrg?.name ?? "Your Organization";
            const previewAchievementName = name.trim() || achievement.name;
            const previewCtaColor =
              brandingQuery.data?.branding?.brandPrimaryColor &&
              BRAND_HEX_COLOR_REGEX.test(brandingQuery.data.branding.brandPrimaryColor.trim())
                ? brandingQuery.data.branding.brandPrimaryColor.trim()
                : "#4f46e5";
            const previewCtaTextColor = getContrastingTextColor(previewCtaColor);
            const interpolatedIntro = emailIntroText.trim()
              ? emailIntroText
                  .trim()
                  .replace(/\{\{\s*recipient_name\s*\}\}/g, "Ada Lovelace")
                  .replace(/\{\{\s*achievement_name\s*\}\}/g, previewAchievementName)
                  .replace(/\{\{\s*issuer_name\s*\}\}/g, previewIssuerName)
                  .replace(/\{\{\s*public_code\s*\}\}/g, "CRED2027DEMO")
              : "";

            return (
              <div
                data-testid="claim-email-preview"
                className="rounded-xl border border-border bg-bg p-4 space-y-2.5 text-xs"
              >
                <p className="font-semibold text-muted uppercase tracking-wider text-[11px]">
                  Claim Email Preview
                </p>
                <p className="text-sm font-semibold text-fg">Subject: {emailPreviewSubject}</p>
                <div className="rounded-lg border border-border bg-surface p-4 space-y-2 text-sm text-fg">
                  <p>Hello Ada Lovelace,</p>
                  <p>
                    <strong>{previewIssuerName}</strong> has issued you the digital credential{" "}
                    <strong>{previewAchievementName}</strong>.
                  </p>
                  {interpolatedIntro ? (
                    <p className="text-muted whitespace-pre-line">{interpolatedIntro}</p>
                  ) : null}
                  <div className="pt-2">
                    <span
                      style={{ backgroundColor: previewCtaColor, color: previewCtaTextColor }}
                      className="inline-block rounded-lg px-4 py-2 text-xs font-semibold"
                    >
                      View &amp; Share Your Credential
                    </span>
                  </div>
                </div>
              </div>
            );
          })()}
        </section>
      )}

      {/* Issue Modal */}
      <Dialog
        open={issueOpen}
        onClose={() => setIssueOpen(false)}
        title={`Issue "${achievement.name}"`}
      >
        <form onSubmit={handleIssue} className="space-y-4">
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
          <Input
            label="Valid From (Scheduled Start, UTC — optional)"
            type="datetime-local"
            value={issueValidFrom}
            onChange={(e) => setIssueValidFrom(e.target.value)}
            hint="Leave blank to activate immediately. Interpreted in UTC."
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setIssueOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={issuing}>
              Issue Credential
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Delete Credential Dialog */}
      <Dialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={`Delete "${achievement.name}"?`}
        description="Already-issued credentials remain verifiable and intact."
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={deleting} onClick={handleDelete}>
              Delete Credential
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          Soft-delete Credential definition <strong>{achievement.name}</strong>?
        </p>
      </Dialog>

      {/* Suspend Issued Credential Dialog */}
      <Dialog
        open={Boolean(suspendTarget)}
        onClose={() => setSuspendTarget(null)}
        title="Suspend Issued Credential"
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

      {/* Revoke Issued Credential Dialog */}
      <Dialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        title="Revoke Issued Credential"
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
