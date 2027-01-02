"use client";

import { Suspense, type ChangeEvent, type FormEvent, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Award,
  Check,
  Copy,
  FileSpreadsheet,
  FileText,
  Layers,
  Plus,
  Send,
  Settings2,
  Sparkles,
  Upload,
} from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  Dialog,
  EmptyState,
  Input,
  Select,
  cloneAchievement,
  createAchievement,
  createCredential,
  createDesign,
  useAchievements,
  useDesignStarters,
  useDesigns,
  useToast,
  useVariables,
  type AchievementDto,
  type DesignStarterKey,
} from "@credify/react-shared";
import { StarterPreviewImage } from "../../../components/starter-preview-image";
import {
  INITIAL_SINGLE_ISSUE_EXTRA_STATE,
  SingleIssueExtraFields,
  parseSingleIssueExtraPayload,
  type SingleIssueExtraState,
} from "../../../components/single-issue-extra-fields";
import { useTenant } from "../../../context/tenant-context";
import { isLoopbackOriginUrl, sanitizeExternalUrl } from "../../../lib/navigation";

type DeliverableMode = "BOTH" | "CERTIFICATE" | "BADGE";
type DesignSlotSource = "EXISTING" | "STARTER" | "UPLOAD";

function readPngAsBase64(file: File): Promise<string> {
  return file.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]!);
    }
    return btoa(binary);
  });
}

function CredentialsHubContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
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

  const achievementsQuery = useAchievements(orgId, workspaceId);
  const designsQuery = useDesigns(orgId, workspaceId);
  const startersQuery = useDesignStarters(orgId, workspaceId);

  const achievements = achievementsQuery.data?.items ?? [];
  const designs = useMemo(() => designsQuery.data?.items ?? [], [designsQuery.data?.items]);
  const starters = useMemo(() => startersQuery.data?.items ?? [], [startersQuery.data?.items]);

  const certDesigns = useMemo(() => designs.filter((d) => d.kind === "CERTIFICATE"), [designs]);
  const badgeDesigns = useMemo(() => designs.filter((d) => d.kind === "BADGE"), [designs]);
  const certStarters = useMemo(() => starters.filter((s) => s.kind === "CERTIFICATE"), [starters]);
  const badgeStarters = useMemo(() => starters.filter((s) => s.kind === "BADGE"), [starters]);

  // + New Credential Dialog state
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [criteriaNarrative, setCriteriaNarrative] = useState("");
  const [defaultExpiresDays, setDefaultExpiresDays] = useState("");
  const [deliverableMode, setDeliverableMode] = useState<DeliverableMode>("BOTH");

  // Certificate slot inline picker (zero dead ends)
  const [certSource, setCertSource] = useState<DesignSlotSource>("STARTER");
  const [certDesignId, setCertDesignId] = useState("");
  const [certStarterKey, setCertStarterKey] = useState<DesignStarterKey>("cert_classic_academic");
  const [certUploadName, setCertUploadName] = useState<string | null>(null);
  const [certUploadSvg, setCertUploadSvg] = useState<string | undefined>(undefined);
  const [certUploadPng, setCertUploadPng] = useState<string | undefined>(undefined);

  // Badge slot inline picker (zero dead ends)
  const [badgeSource, setBadgeSource] = useState<DesignSlotSource>("STARTER");
  const [badgeDesignId, setBadgeDesignId] = useState("");
  const [badgeStarterKey, setBadgeStarterKey] = useState<DesignStarterKey>("badge_tech_hex");
  const [badgeUploadName, setBadgeUploadName] = useState<string | null>(null);
  const [badgeUploadSvg, setBadgeUploadSvg] = useState<string | undefined>(undefined);
  const [badgeUploadPng, setBadgeUploadPng] = useState<string | undefined>(undefined);

  const [creating, setCreating] = useState(false);

  // Quick Issue & clone state
  const [issueTarget, setIssueTarget] = useState<AchievementDto | null>(null);
  const [recipientName, setRecipientName] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [issueExtra, setIssueExtra] = useState<SingleIssueExtraState>(
    INITIAL_SINGLE_ISSUE_EXTRA_STATE,
  );
  const [issuing, setIssuing] = useState(false);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);

  const allowLoopbackHttp = isLoopbackOriginUrl(mainUrl) || isLoopbackOriginUrl(apiBaseUrl);
  const urlOptions = {
    allowRelativePaths: ["/api/public/", "/api/storage/public/"],
    allowLoopbackHttp,
  } as const;

  // Support deep-linking from Design Studio ("Use in New Credential")
  useEffect(() => {
    if (searchParams?.get("new") !== "1") return;
    const preCert = searchParams.get("certificateDesignId") ?? "";
    const preBadge = searchParams.get("badgeDesignId") ?? "";
    if (preCert && preBadge) {
      setDeliverableMode("BOTH");
      setCertSource("EXISTING");
      setCertDesignId(preCert);
      setBadgeSource("EXISTING");
      setBadgeDesignId(preBadge);
    } else if (preCert) {
      setDeliverableMode("CERTIFICATE");
      setCertSource("EXISTING");
      setCertDesignId(preCert);
    } else if (preBadge) {
      setDeliverableMode("BADGE");
      setBadgeSource("EXISTING");
      setBadgeDesignId(preBadge);
    }
    setCreateOpen(true);
  }, [searchParams]);

  function openNewCredentialModal() {
    setName("");
    setDescription("");
    setCriteriaNarrative("");
    setDefaultExpiresDays("");
    setDeliverableMode("BOTH");
    if (certDesigns.length > 0) {
      setCertSource("EXISTING");
      setCertDesignId(certDesigns[0]!.id);
    } else {
      setCertSource("STARTER");
      setCertStarterKey(certStarters[0]?.key ?? "cert_classic_academic");
    }
    if (badgeDesigns.length > 0) {
      setBadgeSource("EXISTING");
      setBadgeDesignId(badgeDesigns[0]!.id);
    } else {
      setBadgeSource("STARTER");
      setBadgeStarterKey(badgeStarters[0]?.key ?? "badge_tech_hex");
    }
    setCertUploadName(null);
    setCertUploadSvg(undefined);
    setCertUploadPng(undefined);
    setBadgeUploadName(null);
    setBadgeUploadSvg(undefined);
    setBadgeUploadPng(undefined);
    setCreateOpen(true);
  }

  async function handleInlineUpload(
    event: ChangeEvent<HTMLInputElement>,
    kind: "CERTIFICATE" | "BADGE",
  ) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      toast({ variant: "error", title: "File must be 5 MB or smaller." });
      return;
    }
    const isSvg = file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg");
    const isPng = file.type === "image/png" || file.name.toLowerCase().endsWith(".png");
    if (!isSvg && !isPng) {
      toast({ variant: "error", title: "Upload an SVG or PNG artwork file." });
      return;
    }
    if (kind === "CERTIFICATE") {
      setCertUploadName(file.name);
      if (isSvg) {
        setCertUploadSvg(await file.text());
        setCertUploadPng(undefined);
      } else {
        setCertUploadPng(await readPngAsBase64(file));
        setCertUploadSvg(undefined);
      }
    } else {
      setBadgeUploadName(file.name);
      if (isSvg) {
        setBadgeUploadSvg(await file.text());
        setBadgeUploadPng(undefined);
      } else {
        setBadgeUploadPng(await readPngAsBase64(file));
        setBadgeUploadSvg(undefined);
      }
    }
  }

  async function handleCreateCredential(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!orgId || !workspaceId) return;

    const trimmedName = name.trim();
    const trimmedDesc = description.trim();
    if (!trimmedName || !trimmedDesc) {
      toast({ variant: "error", title: "Name and description are required." });
      return;
    }

    setCreating(true);
    try {
      let resolvedCertId: string | null = null;
      let resolvedBadgeId: string | null = null;

      if (deliverableMode === "CERTIFICATE" || deliverableMode === "BOTH") {
        if (certSource === "EXISTING") {
          if (!certDesignId) throw new Error("Select an existing Certificate design.");
          resolvedCertId = certDesignId;
        } else if (certSource === "STARTER") {
          const starter = certStarters.find((s) => s.key === certStarterKey);
          const createdDesign = await createDesign(
            orgId,
            workspaceId,
            {
              name: `${trimmedName} — Certificate`,
              kind: "CERTIFICATE",
              preset: starter?.preset ?? "A4_LANDSCAPE",
              transparentBg: false,
              starterKey: certStarterKey,
              tintMode: "ORG_BRAND",
              elements: starter?.defaultElements,
            },
            apiBaseUrl,
          );
          resolvedCertId = createdDesign.id;
        } else {
          if (!certUploadSvg && !certUploadPng) {
            throw new Error("Upload an SVG or PNG file for the Certificate.");
          }
          const createdDesign = await createDesign(
            orgId,
            workspaceId,
            {
              name: `${trimmedName} — Certificate`,
              kind: "CERTIFICATE",
              preset: "A4_LANDSCAPE",
              transparentBg: false,
              ...(certUploadSvg ? { backgroundSvg: certUploadSvg } : {}),
              ...(certUploadPng ? { backgroundPngBase64: certUploadPng } : {}),
            },
            apiBaseUrl,
          );
          resolvedCertId = createdDesign.id;
        }
      }

      if (deliverableMode === "BADGE" || deliverableMode === "BOTH") {
        if (badgeSource === "EXISTING") {
          if (!badgeDesignId) throw new Error("Select an existing Badge design.");
          resolvedBadgeId = badgeDesignId;
        } else if (badgeSource === "STARTER") {
          const starter = badgeStarters.find((s) => s.key === badgeStarterKey);
          const createdDesign = await createDesign(
            orgId,
            workspaceId,
            {
              name: `${trimmedName} — Badge`,
              kind: "BADGE",
              preset: "BADGE_SQUARE",
              transparentBg: true,
              starterKey: badgeStarterKey,
              tintMode: "ORG_BRAND",
              elements: starter?.defaultElements,
            },
            apiBaseUrl,
          );
          resolvedBadgeId = createdDesign.id;
        } else {
          if (!badgeUploadSvg && !badgeUploadPng) {
            throw new Error("Upload an SVG or PNG file for the Badge.");
          }
          const createdDesign = await createDesign(
            orgId,
            workspaceId,
            {
              name: `${trimmedName} — Badge`,
              kind: "BADGE",
              preset: "BADGE_SQUARE",
              transparentBg: true,
              elements: [],
              ...(badgeUploadSvg ? { backgroundSvg: badgeUploadSvg } : {}),
              ...(badgeUploadPng ? { backgroundPngBase64: badgeUploadPng } : {}),
            },
            apiBaseUrl,
          );
          resolvedBadgeId = createdDesign.id;
        }
      }

      const parsedDays = defaultExpiresDays.trim() ? Number(defaultExpiresDays.trim()) : null;
      const created = await createAchievement(
        orgId,
        workspaceId,
        {
          name: trimmedName,
          description: trimmedDesc,
          ...(criteriaNarrative.trim() ? { criteriaNarrative: criteriaNarrative.trim() } : {}),
          certificateDesignId: resolvedCertId,
          badgeDesignId: resolvedBadgeId,
          ...(parsedDays && Number.isInteger(parsedDays) && parsedDays > 0
            ? { defaultExpiresInDays: parsedDays }
            : {}),
        },
        apiBaseUrl,
      );

      await Promise.all([achievementsQuery.mutate(), designsQuery.mutate()]);
      setCreateOpen(false);
      toast({
        variant: "success",
        title: `Created Credential "${created.name}"`,
        description: "Ready to issue to recipients or upload a CSV/XLSX roster.",
      });
      router.push(`/credentials/${created.id}`);
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to create credential",
        description:
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Could not create credential.",
      });
    } finally {
      setCreating(false);
    }
  }

  async function handleQuickIssue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!orgId || !workspaceId || !issueTarget) return;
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
          achievementId: issueTarget.id,
          recipientName: recipientName.trim(),
          recipientEmail: recipientEmail.trim(),
          ...parsedExtra.payload,
        },
        apiBaseUrl,
      );
      await achievementsQuery.mutate();
      setIssueTarget(null);
      setRecipientName("");
      setRecipientEmail("");
      setIssueExtra(INITIAL_SINGLE_ISSUE_EXTRA_STATE);
      toast({
        variant: "success",
        title: `Issued to ${issued.recipientName}`,
        description: "Artifacts are rendering and the recipient portal is live.",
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

  async function handleDuplicateAchievement(ach: AchievementDto) {
    if (!orgId || !workspaceId) return;
    setDuplicatingId(ach.id);
    try {
      const cloned = await cloneAchievement(orgId, workspaceId, ach.id, undefined, apiBaseUrl);
      await achievementsQuery.mutate();
      toast({
        variant: "success",
        title: `Duplicated "${ach.name}"`,
        description: `Created "${cloned.name}".`,
      });
    } catch (err) {
      toast({
        variant: "error",
        title: "Could not duplicate credential",
        description: err instanceof ApiError ? err.message : "Unable to clone credential.",
        action:
          err instanceof ApiError && err.statusCode === 402
            ? { label: "View Billing", href: "/billing?tab=plans" }
            : undefined,
      });
    } finally {
      setDuplicatingId(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Credentials</h1>
          <p className="mt-1 text-sm text-muted">
            Define courses, certifications, and awards. Each Credential can issue a Certificate, a
            Digital Badge, or both together.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/issued"
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-border bg-surface px-3.5 text-sm font-medium text-fg hover:border-brand hover:text-brand"
          >
            View Issued Ledger
          </Link>
          {canManage && (
            <Button onClick={openNewCredentialModal} data-testid="new-credential-button">
              <Plus className="h-4 w-4" aria-hidden="true" />
              New Credential
            </Button>
          )}
        </div>
      </div>

      {/* Achievements Grid */}
      {achievementsQuery.isLoading ? (
        <p className="text-sm text-muted">Loading credentials…</p>
      ) : achievements.length === 0 ? (
        <EmptyState
          icon={<Award className="h-6 w-6" aria-hidden="true" />}
          title="Create your first Credential"
          description="Combine a Certificate, a Digital Badge, or both under one reusable OB 3.0 Credential definition — with starter designs built right in."
          action={
            canManage ? (
              <Button onClick={openNewCredentialModal}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                New Credential
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {achievements.map((ach) => {
            const hasCert = Boolean(ach.certificateDesignId);
            const hasBadge = Boolean(ach.badgeDesignId);
            const primaryDesign = ach.certificateDesign ?? ach.badgeDesign;
            const safeBgUrl = sanitizeExternalUrl(primaryDesign?.backgroundUrl, urlOptions);

            return (
              <article
                key={ach.id}
                data-testid={`achievement-card-${ach.id}`}
                className="flex flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-xs transition-colors hover:border-brand/60"
              >
                <Link
                  href={`/credentials/${ach.id}`}
                  className="relative flex h-48 w-full items-center justify-center overflow-hidden border-b border-border bg-surface-elevated/50 p-4"
                >
                  {primaryDesign?.starterKey ? (
                    <StarterPreviewImage
                      orgId={orgId}
                      workspaceId={workspaceId}
                      starterKey={primaryDesign.starterKey}
                      tintMode={primaryDesign.tintMode}
                      accentColorHex={primaryDesign.accentColorHex}
                      transparentBg={primaryDesign.kind === "BADGE"}
                      thumb
                      lazy
                      alt={ach.name}
                      className={
                        primaryDesign.kind === "BADGE"
                          ? "h-40 w-40 rounded-lg"
                          : "h-full w-full rounded-lg"
                      }
                    />
                  ) : safeBgUrl ? (
                    <img src={safeBgUrl} alt={ach.name} className="h-full w-full object-contain" />
                  ) : (
                    <Award className="h-10 w-10 text-brand/60" aria-hidden="true" />
                  )}

                  {/* Paired Badge overlay thumbnail when both Cert & Badge exist */}
                  {hasCert && hasBadge && ach.badgeDesign?.starterKey && (
                    <div className="absolute bottom-3 right-3 h-16 w-16 rounded-xl border border-border bg-surface/95 p-1 shadow-md">
                      <StarterPreviewImage
                        orgId={orgId}
                        workspaceId={workspaceId}
                        starterKey={ach.badgeDesign.starterKey}
                        tintMode={ach.badgeDesign.tintMode}
                        accentColorHex={ach.badgeDesign.accentColorHex}
                        transparentBg={true}
                        thumb
                        lazy
                        alt={`${ach.name} badge`}
                        className="h-full w-full rounded-lg"
                      />
                    </div>
                  )}
                </Link>

                <div className="flex flex-1 flex-col justify-between p-4 space-y-4">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {hasCert && hasBadge ? (
                          <Badge variant="brand">Certificate + Badge</Badge>
                        ) : hasBadge ? (
                          <Badge variant="brand">Badge</Badge>
                        ) : (
                          <Badge variant="neutral">Certificate</Badge>
                        )}
                      </div>
                      <span className="text-xs font-medium text-muted">
                        {ach.issuedCount ?? 0} issued
                      </span>
                    </div>

                    <Link
                      href={`/credentials/${ach.id}`}
                      className="block text-base font-semibold text-fg hover:text-brand"
                    >
                      {ach.name}
                    </Link>
                    <p className="line-clamp-2 text-xs leading-relaxed text-muted">
                      {ach.description}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                    <div className="flex items-center gap-1.5">
                      {canManage && (
                        <Button
                          size="sm"
                          onClick={() => {
                            setIssueTarget(ach);
                            setRecipientName("");
                            setRecipientEmail("");
                            setIssueExtra(INITIAL_SINGLE_ISSUE_EXTRA_STATE);
                          }}
                          data-testid={`quick-issue-${ach.id}`}
                        >
                          <Send className="h-3.5 w-3.5" aria-hidden="true" />
                          Issue
                        </Button>
                      )}
                      <Link
                        href={`/batch?achievementId=${encodeURIComponent(ach.id)}`}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-bg px-2.5 text-xs font-medium text-fg hover:border-brand hover:text-brand"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                        Batch
                      </Link>
                    </div>
                    <div className="flex items-center gap-2">
                      {canManage && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Duplicate ${ach.name}`}
                          data-testid={`duplicate-achievement-${ach.id}`}
                          loading={duplicatingId === ach.id}
                          onClick={() => void handleDuplicateAchievement(ach)}
                        >
                          <Copy className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                        </Button>
                      )}
                      <Link
                        href={`/credentials/${ach.id}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
                      >
                        <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Manage
                      </Link>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* + New Credential Dialog (3-Card Deliverable Picker + Zero Dead Ends) */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New Credential"
        description="Define what earners receive, then choose Certificate, Digital Badge, or both together."
        maxWidthClass="max-w-3xl"
        footer={
          <>
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="new-credential-form"
              loading={creating}
              data-testid="submit-new-credential-button"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              Create Credential
            </Button>
          </>
        }
      >
        <form id="new-credential-form" onSubmit={handleCreateCredential} className="space-y-5">
          <Input
            label="Credential name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Cloud Architecture Fundamentals"
          />

          <div className="space-y-1.5">
            <label htmlFor="new-cred-desc" className="block text-sm font-medium text-fg">
              Description
            </label>
            <textarea
              id="new-cred-desc"
              required
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Awarded to learners who design resilient, secure multi-region cloud systems."
              className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-fg focus:border-brand focus:outline-none"
            />
          </div>

          <details
            key={createOpen ? "new-cred-details-open" : "new-cred-details-closed"}
            className="rounded-xl border border-border bg-bg/60 p-3"
          >
            <summary className="cursor-pointer select-none text-xs font-semibold text-fg">
              Optional Details
              {defaultExpiresDays.trim() || criteriaNarrative.trim()
                ? " (configured)"
                : " — expiration & earning criteria"}
            </summary>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                label="Default expiration in days (optional)"
                type="number"
                min={1}
                max={36500}
                value={defaultExpiresDays}
                onChange={(e) => setDefaultExpiresDays(e.target.value)}
                placeholder="Never expires"
              />
              <Input
                label="Criteria narrative (optional)"
                value={criteriaNarrative}
                onChange={(e) => setCriteriaNarrative(e.target.value)}
                placeholder="Pass the practical capstone with 85%+ score."
              />
            </div>
          </details>

          {/* 3-Card Deliverable Picker */}
          <div className="space-y-2">
            <p className="text-sm font-medium text-fg">What should earners receive?</p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {(
                [
                  {
                    mode: "BOTH" as const,
                    title: "Certificate + Badge",
                    desc: "Printable PDF certificate + shareable transparent badge under 1 credential.",
                    icon: Layers,
                    recommended: true,
                  },
                  {
                    mode: "CERTIFICATE" as const,
                    title: "Certificate only",
                    desc: "Formal printable PDF/PNG/SVG certificate.",
                    icon: FileText,
                    recommended: false,
                  },
                  {
                    mode: "BADGE" as const,
                    title: "Badge only",
                    desc: "Lightweight transparent digital badge for LinkedIn & email signatures.",
                    icon: Award,
                    recommended: false,
                  },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = deliverableMode === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    data-testid={`deliverable-mode-${opt.mode.toLowerCase()}`}
                    onClick={() => setDeliverableMode(opt.mode)}
                    className={`flex flex-col gap-1.5 rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                      active
                        ? "border-brand bg-brand/5 ring-1 ring-brand"
                        : "border-border bg-surface hover:border-brand/50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <Icon
                        className={`h-4 w-4 ${active ? "text-brand" : "text-muted"}`}
                        aria-hidden="true"
                      />
                      {opt.recommended ? (
                        <Badge variant="brand">Recommended</Badge>
                      ) : active ? (
                        <Check className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
                      ) : null}
                    </div>
                    <span className="text-sm font-semibold text-fg">{opt.title}</span>
                    <span className="text-xs text-muted">{opt.desc}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Inline Certificate Design Slot */}
          {(deliverableMode === "CERTIFICATE" || deliverableMode === "BOTH") && (
            <div className="rounded-xl border border-border bg-surface-elevated/40 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-fg">
                  Certificate Design
                </span>
                <div className="flex gap-1.5">
                  {(["STARTER", "EXISTING", "UPLOAD"] as const).map((src) => (
                    <button
                      key={src}
                      type="button"
                      disabled={src === "EXISTING" && certDesigns.length === 0}
                      onClick={() => setCertSource(src)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium cursor-pointer disabled:opacity-40 ${
                        certSource === src
                          ? "border-brand bg-brand/10 text-brand"
                          : "border-border bg-surface text-muted"
                      }`}
                    >
                      {src === "STARTER"
                        ? "Starter"
                        : src === "EXISTING"
                          ? `Existing (${certDesigns.length})`
                          : "Upload"}
                    </button>
                  ))}
                </div>
              </div>

              {certSource === "EXISTING" && (
                <Select
                  label="Choose Certificate design"
                  value={certDesignId}
                  onChange={(e) => setCertDesignId(e.target.value)}
                  options={certDesigns.map((d) => ({ value: d.id, label: d.name }))}
                />
              )}

              {certSource === "STARTER" && (
                <div className="grid max-h-56 grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-4">
                  {certStarters.map((s) => (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => setCertStarterKey(s.key)}
                      className={`rounded-lg border p-2 text-left transition-colors cursor-pointer ${
                        certStarterKey === s.key
                          ? "border-brand bg-brand/5 ring-1 ring-brand"
                          : "border-border bg-surface"
                      }`}
                    >
                      <StarterPreviewImage
                        orgId={orgId}
                        workspaceId={workspaceId}
                        starterKey={s.key}
                        tintMode="ORG_BRAND"
                        thumb
                        lazy
                        alt={s.name}
                        className="aspect-[4/3] w-full rounded"
                      />
                      <span className="mt-1 block truncate text-[11px] font-medium text-fg">
                        {s.name}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {certSource === "UPLOAD" && (
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-surface p-4 text-xs font-medium text-fg hover:border-brand">
                  <Upload className="h-4 w-4 text-brand" aria-hidden="true" />
                  <span>{certUploadName ?? "Upload Certificate SVG / PNG"}</span>
                  <input
                    type="file"
                    accept="image/svg+xml,image/png,.svg,.png"
                    className="sr-only"
                    onChange={(e) => handleInlineUpload(e, "CERTIFICATE")}
                  />
                </label>
              )}
            </div>
          )}

          {/* Inline Badge Design Slot */}
          {(deliverableMode === "BADGE" || deliverableMode === "BOTH") && (
            <div className="rounded-xl border border-border bg-surface-elevated/40 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-fg">
                  Digital Badge Design
                </span>
                <div className="flex gap-1.5">
                  {(["STARTER", "EXISTING", "UPLOAD"] as const).map((src) => (
                    <button
                      key={src}
                      type="button"
                      disabled={src === "EXISTING" && badgeDesigns.length === 0}
                      onClick={() => setBadgeSource(src)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium cursor-pointer disabled:opacity-40 ${
                        badgeSource === src
                          ? "border-brand bg-brand/10 text-brand"
                          : "border-border bg-surface text-muted"
                      }`}
                    >
                      {src === "STARTER"
                        ? "Starter"
                        : src === "EXISTING"
                          ? `Existing (${badgeDesigns.length})`
                          : "Upload"}
                    </button>
                  ))}
                </div>
              </div>

              {badgeSource === "EXISTING" && (
                <Select
                  label="Choose Badge design"
                  value={badgeDesignId}
                  onChange={(e) => setBadgeDesignId(e.target.value)}
                  options={badgeDesigns.map((d) => ({ value: d.id, label: d.name }))}
                />
              )}

              {badgeSource === "STARTER" && (
                <div className="grid max-h-56 grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-4">
                  {badgeStarters.map((s) => (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => setBadgeStarterKey(s.key)}
                      className={`rounded-lg border p-2 text-left transition-colors cursor-pointer ${
                        badgeStarterKey === s.key
                          ? "border-brand bg-brand/5 ring-1 ring-brand"
                          : "border-border bg-surface"
                      }`}
                    >
                      <StarterPreviewImage
                        orgId={orgId}
                        workspaceId={workspaceId}
                        starterKey={s.key}
                        tintMode="ORG_BRAND"
                        transparentBg={true}
                        thumb
                        lazy
                        alt={s.name}
                        className="aspect-square w-full rounded"
                      />
                      <span className="mt-1 block truncate text-[11px] font-medium text-fg">
                        {s.name}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {badgeSource === "UPLOAD" && (
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-surface p-4 text-xs font-medium text-fg hover:border-brand">
                  <Upload className="h-4 w-4 text-brand" aria-hidden="true" />
                  <span>{badgeUploadName ?? "Upload Transparent Badge SVG / PNG"}</span>
                  <input
                    type="file"
                    accept="image/svg+xml,image/png,.svg,.png"
                    className="sr-only"
                    onChange={(e) => handleInlineUpload(e, "BADGE")}
                  />
                </label>
              )}
            </div>
          )}
        </form>
      </Dialog>

      {/* Quick Issue Modal */}
      <Dialog
        open={Boolean(issueTarget)}
        onClose={() => setIssueTarget(null)}
        title={`Issue "${issueTarget?.name ?? ""}"`}
        description="Issue a verifiable credential and generate its linked deliverables automatically."
        maxWidthClass="max-w-lg"
        footer={
          <>
            <Button type="button" variant="secondary" onClick={() => setIssueTarget(null)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="quick-issue-form"
              loading={issuing}
              data-testid="submit-quick-issue-button"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              Issue Credential
            </Button>
          </>
        }
      >
        <form id="quick-issue-form" onSubmit={handleQuickIssue} className="space-y-4">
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
            resetSignal={issueTarget?.id ?? null}
          />
        </form>
      </Dialog>
    </div>
  );
}

export default function CredentialsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading credentials…</p>}>
      <CredentialsHubContent />
    </Suspense>
  );
}
