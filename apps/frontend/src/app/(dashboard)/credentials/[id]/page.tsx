"use client";

import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  Award,
  ExternalLink,
  Eye,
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
  ALL_CREDENTIAL_VISIBILITIES,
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
  type CredentialVisibility,
  type IssuedCredentialDto,
} from "@credify/react-shared";
import { AchievementObv3Panel } from "../../../../components/achievement-obv3-panel";
import {
  IssuedDetailDrawer,
  type IssuedQuickAction,
} from "../../../../components/issued-detail-drawer";
import {
  INITIAL_SINGLE_ISSUE_EXTRA_STATE,
  SingleIssueExtraFields,
  parseSingleIssueExtraPayload,
  type SingleIssueExtraState,
} from "../../../../components/single-issue-extra-fields";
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
  const [preventDuplicateRecipientEmail, setPreventDuplicateRecipientEmail] = useState(false);
  const [defaultVisibility, setDefaultVisibility] = useState<CredentialVisibility>("PUBLIC");
  const [searchEngineIndexingValue, setSearchEngineIndexingValue] = useState<"" | "true" | "false">(
    "",
  );
  const [enrollUrl, setEnrollUrl] = useState("");
  const [enrollUrlError, setEnrollUrlError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Issue modal
  const [issueOpen, setIssueOpen] = useState(false);
  const [recipientName, setRecipientName] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [issueValidFrom, setIssueValidFrom] = useState("");
  const [issueExtra, setIssueExtra] = useState<SingleIssueExtraState>(
    INITIAL_SINGLE_ISSUE_EXTRA_STATE,
  );
  const [issuing, setIssuing] = useState(false);

  // Delete modal + Shared 3-tab Issued Detail Drawer
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [detailTargetId, setDetailTargetId] = useState<string | null>(null);
  const [detailFallback, setDetailFallback] = useState<IssuedCredentialDto | null>(null);
  const [quickAction, setQuickAction] = useState<IssuedQuickAction | null>(null);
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
    setPreventDuplicateRecipientEmail(Boolean(achievement.preventDuplicateRecipientEmail));
    setDefaultVisibility(achievement.defaultVisibility ?? "PUBLIC");
    setSearchEngineIndexingValue(
      achievement.searchEngineIndexing === true
        ? "true"
        : achievement.searchEngineIndexing === false
          ? "false"
          : "",
    );
    setEnrollUrl(achievement.enrollUrl ?? "");
    setEnrollUrlError(null);
  }, [achievement]);

  const isDirty = useMemo(() => {
    if (!achievement) return false;
    const initialSearchIndexing =
      achievement.searchEngineIndexing === true
        ? "true"
        : achievement.searchEngineIndexing === false
          ? "false"
          : "";
    return (
      name !== achievement.name ||
      description !== achievement.description ||
      criteriaNarrative !== (achievement.criteriaNarrative ?? "") ||
      certificateDesignId !== (achievement.certificateDesignId ?? "") ||
      badgeDesignId !== (achievement.badgeDesignId ?? "") ||
      achievementType !== (achievement.achievementType ?? "") ||
      JSON.stringify(achievementMetadata) !==
        JSON.stringify(achievement.achievementMetadata ?? {}) ||
      defaultCryptosuite !==
        (achievement.defaultCryptosuite === "ecdsa-sd-2023"
          ? "ecdsa-sd-2023"
          : "eddsa-rdfc-2022") ||
      defaultMandatoryPointersText !== (achievement.defaultMandatoryPointers ?? []).join("\n") ||
      defaultStatusMode !== (achievement.defaultStatusMode ?? "REVOCATION_ONLY") ||
      defaultExpiresInDays !==
        (achievement.defaultExpiresInDays !== null
          ? String(achievement.defaultExpiresInDays)
          : "") ||
      emailSubjectTemplate !== (achievement.emailSubjectTemplate ?? "") ||
      emailIntroText !== (achievement.emailIntroText ?? "") ||
      preventDuplicateRecipientEmail !== Boolean(achievement.preventDuplicateRecipientEmail) ||
      defaultVisibility !== (achievement.defaultVisibility ?? "PUBLIC") ||
      searchEngineIndexingValue !== initialSearchIndexing ||
      enrollUrl !== (achievement.enrollUrl ?? "")
    );
  }, [
    achievement,
    name,
    description,
    criteriaNarrative,
    certificateDesignId,
    badgeDesignId,
    achievementType,
    achievementMetadata,
    defaultCryptosuite,
    defaultMandatoryPointersText,
    defaultStatusMode,
    defaultExpiresInDays,
    emailSubjectTemplate,
    emailIntroText,
    preventDuplicateRecipientEmail,
    defaultVisibility,
    searchEngineIndexingValue,
    enrollUrl,
  ]);

  function validateEnrollUrlClient(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > 512) return "Enrollment URL must be at most 512 characters.";
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:") {
        return "Enrollment URL must start with https://";
      }
      if (parsed.username || parsed.password) {
        return "Enrollment URL must not contain embedded credentials.";
      }
      return null;
    } catch {
      return "Enter a valid https:// URL.";
    }
  }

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

    const urlErr = validateEnrollUrlClient(enrollUrl);
    setEnrollUrlError(urlErr);
    if (urlErr) {
      toast({ variant: "error", title: "Invalid enrollment URL", description: urlErr });
      return;
    }

    const serializedSearchIndexing =
      searchEngineIndexingValue === "true"
        ? true
        : searchEngineIndexingValue === "false"
          ? false
          : null;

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
          preventDuplicateRecipientEmail,
          defaultVisibility,
          searchEngineIndexing: serializedSearchIndexing,
          enrollUrl: enrollUrl.trim() ? enrollUrl.trim() : null,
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

  function openIssueModal() {
    setRecipientName("");
    setRecipientEmail("");
    setIssueValidFrom("");
    setIssueExtra(INITIAL_SINGLE_ISSUE_EXTRA_STATE);
    setIssueOpen(true);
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
    const parsedExtra = parseSingleIssueExtraPayload(issueExtra);
    if (!parsedExtra.valid) {
      toast({ variant: "error", title: "Invalid field", description: parsedExtra.error });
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
          ...parsedExtra.payload,
        },
        apiBaseUrl,
      );
      await Promise.all([achievementQuery.mutate(), issuedQuery.mutate()]);
      setIssueOpen(false);
      setRecipientName("");
      setRecipientEmail("");
      setIssueValidFrom("");
      setIssueExtra(INITIAL_SINGLE_ISSUE_EXTRA_STATE);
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

  const handleClearQuickAction = useCallback(() => {
    setQuickAction(null);
  }, []);

  async function handleReinstate(target: IssuedCredentialDto) {
    if (!orgId || !workspaceId) return;
    setReinstatingId(target.id);
    try {
      const updated = await reinstateCredential(orgId, workspaceId, target.id, apiBaseUrl);
      if (detailTargetId === updated.id) {
        setDetailFallback(updated);
      }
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
            {isDirty ? (
              <Badge variant="warning" data-testid="achievement-dirty-indicator">
                Unsaved changes
              </Badge>
            ) : null}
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
              <Button variant="secondary" onClick={openIssueModal}>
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

              <div className="flex h-52 w-full items-center justify-center overflow-hidden rounded-xl border border-border bg-surface-elevated/40 p-3">
                {selectedCertDesign?.starterKey ? (
                  <StarterPreviewImage
                    orgId={orgId}
                    workspaceId={workspaceId}
                    starterKey={selectedCertDesign.starterKey}
                    tintMode={selectedCertDesign.tintMode}
                    accentColorHex={selectedCertDesign.accentColorHex}
                    thumb
                    lazy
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

              <div className="flex h-52 w-full items-center justify-center overflow-hidden rounded-xl border border-border bg-surface-elevated/40 p-3">
                {selectedBadgeDesign?.starterKey ? (
                  <StarterPreviewImage
                    orgId={orgId}
                    workspaceId={workspaceId}
                    starterKey={selectedBadgeDesign.starterKey}
                    tintMode={selectedBadgeDesign.tintMode}
                    accentColorHex={selectedBadgeDesign.accentColorHex}
                    transparentBg={true}
                    thumb
                    lazy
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
              <Button onClick={openIssueModal}>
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
                    <button
                      type="button"
                      data-testid={`open-credential-detail-${row.id}`}
                      onClick={() => {
                        setDetailTargetId(row.id);
                        setDetailFallback(row);
                      }}
                      className="text-left font-medium text-fg hover:text-brand hover:underline cursor-pointer"
                    >
                      {row.recipientName}
                    </button>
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
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`View details for ${row.recipientName}`}
                      data-testid={`credential-details-button-${row.id}`}
                      onClick={() => {
                        setDetailTargetId(row.id);
                        setDetailFallback(row);
                      }}
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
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
                          onClick={() => setQuickAction({ credential: row, kind: "suspend" })}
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
                          onClick={() => setQuickAction({ credential: row, kind: "revoke" })}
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

          {/* F043 Privacy, Deduplication & Enrollment CTA Controls (F045 §4.4) */}
          <div className="space-y-4 border-t border-border pt-5">
            <div>
              <h3 className="text-sm font-semibold text-fg">
                Privacy, Deduplication &amp; Portal CTA
              </h3>
              <p className="text-xs text-muted">
                Control default credential visibility, search-engine indexing, duplicate recipient
                protection, and your public course enrollment link.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Select
                label="Default Credential Visibility"
                data-testid="achievement-default-visibility"
                disabled={!canManage}
                value={defaultVisibility}
                onChange={(e) => setDefaultVisibility(e.target.value as CredentialVisibility)}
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

              <Select
                label="Search Engine Indexing"
                data-testid="achievement-search-indexing"
                disabled={!canManage}
                value={searchEngineIndexingValue}
                onChange={(e) =>
                  setSearchEngineIndexingValue(e.target.value as "" | "true" | "false")
                }
                options={[
                  { value: "", label: "Inherit Organization/Workspace default" },
                  { value: "true", label: "Allow search indexing" },
                  { value: "false", label: "Hide from search engines (noindex)" },
                ]}
              />
            </div>

            <Input
              label="Program Enrollment / CTA URL (optional)"
              data-testid="achievement-enroll-url"
              disabled={!canManage}
              value={enrollUrl}
              error={enrollUrlError ?? undefined}
              onChange={(e) => {
                setEnrollUrl(e.target.value);
                setEnrollUrlError(validateEnrollUrlClient(e.target.value));
              }}
              placeholder="https://academy.example.org/courses/cloud-architect"
              hint="Must use https://. Shown as a call-to-action link on recipient credential portals."
            />

            <label className="flex items-center gap-2 rounded-lg border border-border bg-bg px-3 py-2.5 text-xs text-fg cursor-pointer">
              <input
                type="checkbox"
                data-testid="achievement-prevent-duplicate-email"
                disabled={!canManage}
                checked={preventDuplicateRecipientEmail}
                onChange={(e) => setPreventDuplicateRecipientEmail(e.target.checked)}
                className="h-4 w-4 rounded border-border accent-brand"
              />
              <span>
                Prevent duplicate recipient emails (blocks issuing the same Credential twice to one
                email address)
              </span>
            </label>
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
        maxWidthClass="max-w-lg"
        footer={
          <>
            <Button type="button" variant="secondary" onClick={() => setIssueOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="credential-hub-issue-form" loading={issuing}>
              Issue Credential
            </Button>
          </>
        }
      >
        <form id="credential-hub-issue-form" onSubmit={handleIssue} className="space-y-4">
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
          <SingleIssueExtraFields
            value={issueExtra}
            onChange={setIssueExtra}
            resetSignal={issueOpen}
            advancedSlotCount={issueValidFrom.trim() ? 1 : 0}
            advancedSlot={
              <Input
                label="Valid From (Scheduled Start, UTC — optional)"
                type="datetime-local"
                value={issueValidFrom}
                onChange={(e) => setIssueValidFrom(e.target.value)}
                hint="Leave blank to activate immediately. Interpreted in UTC."
              />
            }
          />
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

      {/* Shared 3-Tab Issued Detail Drawer & Lifecycle Modals */}
      <IssuedDetailDrawer
        orgId={orgId}
        workspaceId={workspaceId}
        credential={
          detailTargetId
            ? ((issuedQuery.data?.items ?? []).find((item) => item.id === detailTargetId) ??
              detailFallback)
            : null
        }
        quickAction={quickAction}
        canWrite={canManage}
        onClose={() => {
          setDetailTargetId(null);
          setDetailFallback(null);
        }}
        onClearQuickAction={handleClearQuickAction}
        onCredentialMutated={async (updated) => {
          if (detailTargetId === updated.id) {
            setDetailFallback(updated);
          }
          await issuedQuery.mutate();
        }}
      />
    </div>
  );
}
