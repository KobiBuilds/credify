"use client";

import { type ChangeEvent, type FormEvent, Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Award,
  Check,
  Copy,
  FileText,
  Palette,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  DESIGN_PRESET_DIMENSIONS,
  Dialog,
  EmptyState,
  Input,
  Select,
  cloneDesign,
  createDesign,
  deleteDesign,
  useDesignStarters,
  useDesigns,
  useOrgBranding,
  useToast,
  useVariables,
  type DesignKindValue,
  type DesignPresetValue,
  type DesignStarterCatalogItemDto,
  type DesignStarterCategory,
  type DesignStarterKey,
  type DesignTemplateDto,
  type DesignTintModeValue,
} from "@credify/react-shared";
import { StarterPreviewImage } from "../../../components/starter-preview-image";
import { useTenant } from "../../../context/tenant-context";
import { isLoopbackOriginUrl, sanitizeExternalUrl } from "../../../lib/navigation";
import { clearTryDraft, readTryDraft, type TryPlaygroundDraft } from "../../../lib/try-draft";

type LibraryTab = "ALL" | "CERTIFICATE" | "BADGE" | "STARTERS";

const CERT_PRESET_OPTIONS: Array<{
  value: Exclude<DesignPresetValue, "CUSTOM" | "BADGE_SQUARE">;
  label: string;
}> = [
  { value: "A4_LANDSCAPE", label: "A4 Landscape (1684 × 1191 px)" },
  { value: "A4_PORTRAIT", label: "A4 Portrait (1191 × 1684 px)" },
  { value: "LETTER_LANDSCAPE", label: "US Letter Landscape (1584 × 1224 px)" },
  { value: "LETTER_PORTRAIT", label: "US Letter Portrait (1224 × 1584 px)" },
];

const CHECKERBOARD_STYLE = {
  backgroundImage:
    "linear-gradient(45deg, rgba(148,163,184,0.18) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.18) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.18) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.18) 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
};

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

function DesignsPageContent() {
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

  const designsQuery = useDesigns(orgId, workspaceId);
  const startersQuery = useDesignStarters(orgId, workspaceId);
  const brandingQuery = useOrgBranding(orgId, Boolean(orgId));

  const designs = useMemo(() => designsQuery.data?.items ?? [], [designsQuery.data?.items]);
  const starters = useMemo(() => startersQuery.data?.items ?? [], [startersQuery.data?.items]);
  const orgBrandHex = brandingQuery.data?.branding?.brandPrimaryColor ?? "#0F766E";

  const [activeTab, setActiveTab] = useState<LibraryTab>("ALL");
  const [starterFilter, setStarterFilter] = useState<"ALL" | DesignStarterCategory>("ALL");
  const [starterTintPreview, setStarterTintPreview] = useState<DesignTintModeValue>("ORG_BRAND");
  const [cloningStarterKey, setCloningStarterKey] = useState<DesignStarterKey | null>(null);
  const [tryDraft, setTryDraft] = useState<TryPlaygroundDraft | null>(null);
  const [creatingFromTryDraft, setCreatingFromTryDraft] = useState(false);

  const fromTry = searchParams.get("from") === "try";

  useEffect(() => {
    if (!fromTry) return;
    const loaded = readTryDraft();
    if (loaded) {
      setTryDraft(loaded);
    }
  }, [fromTry]);

  // + New Design Modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newKind, setNewKind] = useState<DesignKindValue>("CERTIFICATE");
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newPreset, setNewPreset] = useState<Exclude<DesignPresetValue, "CUSTOM">>("A4_LANDSCAPE");
  const [newTransparentBg, setNewTransparentBg] = useState(false);
  const [newSource, setNewSource] = useState<"STARTER" | "UPLOAD" | "BLANK">("STARTER");
  const [selectedStarterKey, setSelectedStarterKey] = useState<DesignStarterKey | "">(
    "cert_classic_academic",
  );
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [uploadedSvg, setUploadedSvg] = useState<string | undefined>(undefined);
  const [uploadedPngBase64, setUploadedPngBase64] = useState<string | undefined>(undefined);
  const [creating, setCreating] = useState(false);

  // Delete confirmation & clone state
  const [deletingTarget, setDeletingTarget] = useState<DesignTemplateDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);

  const allowLoopbackHttp = isLoopbackOriginUrl(mainUrl) || isLoopbackOriginUrl(apiBaseUrl);
  const urlOptions = {
    allowRelativePaths: ["/api/public/", "/api/storage/public/"],
    allowLoopbackHttp,
  } as const;

  const certCount = useMemo(
    () => designs.filter((d) => d.kind === "CERTIFICATE").length,
    [designs],
  );
  const badgeCount = useMemo(() => designs.filter((d) => d.kind === "BADGE").length, [designs]);

  const filteredDesigns = useMemo(() => {
    if (activeTab === "CERTIFICATE") return designs.filter((d) => d.kind === "CERTIFICATE");
    if (activeTab === "BADGE") return designs.filter((d) => d.kind === "BADGE");
    return designs;
  }, [designs, activeTab]);

  const filteredStarters = useMemo(() => {
    if (starterFilter === "ALL") return starters;
    return starters.filter((s) => s.category === starterFilter);
  }, [starters, starterFilter]);

  const modalKindStarters = useMemo(
    () => starters.filter((s) => s.kind === newKind),
    [starters, newKind],
  );

  function openNewDesignModal(defaultKind: DesignKindValue = "CERTIFICATE") {
    setNewKind(defaultKind);
    setNewName("");
    setNewDescription("");
    setNewPreset(defaultKind === "BADGE" ? "BADGE_SQUARE" : "A4_LANDSCAPE");
    setNewTransparentBg(defaultKind === "BADGE");
    setNewSource("STARTER");
    const firstStarter = starters.find((s) => s.kind === defaultKind);
    setSelectedStarterKey(firstStarter?.key ?? "");
    setUploadedFileName(null);
    setUploadedSvg(undefined);
    setUploadedPngBase64(undefined);
    setCreateOpen(true);
  }

  function handleKindChange(kind: DesignKindValue) {
    setNewKind(kind);
    setNewPreset(kind === "BADGE" ? "BADGE_SQUARE" : "A4_LANDSCAPE");
    setNewTransparentBg(kind === "BADGE");
    const firstStarter = starters.find((s) => s.kind === kind);
    setSelectedStarterKey(firstStarter?.key ?? "");
  }

  async function handleFileSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      toast({
        variant: "error",
        title: "File exceeds 5 MB limit",
        description: "Upload an SVG or PNG artwork file up to 5 MB.",
      });
      return;
    }
    const isSvg = file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg");
    const isPng = file.type === "image/png" || file.name.toLowerCase().endsWith(".png");
    if (!isSvg && !isPng) {
      toast({
        variant: "error",
        title: "Unsupported file format",
        description: "Please upload an SVG or PNG file.",
      });
      return;
    }
    try {
      if (isSvg) {
        setUploadedSvg(await file.text());
        setUploadedPngBase64(undefined);
      } else {
        setUploadedPngBase64(await readPngAsBase64(file));
        setUploadedSvg(undefined);
      }
      setUploadedFileName(file.name);
      if (!newName.trim()) {
        setNewName(file.name.replace(/\.(svg|png)$/i, ""));
      }
    } catch {
      toast({ variant: "error", title: "Could not read selected file" });
    }
  }

  async function handleUseStarter(starter: DesignStarterCatalogItemDto) {
    if (!orgId || !workspaceId) return;
    setCloningStarterKey(starter.key);
    try {
      const created = await createDesign(
        orgId,
        workspaceId,
        {
          name: starter.name,
          description: starter.description,
          kind: starter.kind,
          preset: starter.preset,
          transparentBg: starter.transparentBg,
          starterKey: starter.key,
          tintMode: starterTintPreview,
          elements: starter.defaultElements,
        },
        apiBaseUrl,
      );
      await designsQuery.mutate();
      toast({
        variant: "success",
        title: `Created "${created.name}"`,
        description: "Opening studio so you can fine-tune layout or tint.",
      });
      router.push(`/designs/${created.id}`);
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to use starter",
        description: err instanceof ApiError ? err.message : "Could not create design.",
        action:
          err instanceof ApiError && err.statusCode === 402
            ? { label: "View Billing", href: "/billing" }
            : undefined,
      });
    } finally {
      setCloningStarterKey(null);
    }
  }

  async function handleCreateDesign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!orgId || !workspaceId) return;

    const trimmedName = newName.trim();
    if (!trimmedName) {
      toast({ variant: "error", title: "Design name is required" });
      return;
    }
    if (newSource === "UPLOAD" && !uploadedSvg && !uploadedPngBase64) {
      toast({ variant: "error", title: "Please choose an SVG or PNG file" });
      return;
    }

    const chosenStarter =
      newSource === "STARTER" && selectedStarterKey
        ? starters.find((s) => s.key === selectedStarterKey)
        : undefined;

    setCreating(true);
    try {
      const dims = DESIGN_PRESET_DIMENSIONS[newPreset];
      const created = await createDesign(
        orgId,
        workspaceId,
        {
          name: trimmedName,
          ...(newDescription.trim() ? { description: newDescription.trim() } : {}),
          kind: newKind,
          preset: chosenStarter ? chosenStarter.preset : newPreset,
          widthPx: chosenStarter ? chosenStarter.widthPx : dims.widthPx,
          heightPx: chosenStarter ? chosenStarter.heightPx : dims.heightPx,
          transparentBg: chosenStarter ? chosenStarter.transparentBg : newTransparentBg,
          ...(chosenStarter
            ? {
                starterKey: chosenStarter.key,
                tintMode: "ORG_BRAND" as const,
                elements: chosenStarter.defaultElements,
              }
            : {}),
          ...(newSource === "UPLOAD" && uploadedSvg ? { backgroundSvg: uploadedSvg } : {}),
          ...(newSource === "UPLOAD" && uploadedPngBase64
            ? { backgroundPngBase64: uploadedPngBase64 }
            : {}),
          ...(newSource === "BLANK" && newKind === "BADGE" ? { elements: [] } : {}),
        },
        apiBaseUrl,
      );
      await designsQuery.mutate();
      setCreateOpen(false);
      toast({ variant: "success", title: `Created design "${created.name}"` });
      router.push(`/designs/${created.id}`);
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to create design",
        description: err instanceof ApiError ? err.message : "Could not create design.",
        action:
          err instanceof ApiError && err.statusCode === 402
            ? { label: "View Billing", href: "/billing" }
            : undefined,
      });
    } finally {
      setCreating(false);
    }
  }

  async function handleConfirmDelete() {
    if (!orgId || !workspaceId || !deletingTarget) return;
    setDeleting(true);
    try {
      await deleteDesign(orgId, workspaceId, deletingTarget.id, apiBaseUrl);
      await designsQuery.mutate();
      toast({ variant: "success", title: `Deleted "${deletingTarget.name}"` });
      setDeletingTarget(null);
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to delete design",
        description: err instanceof ApiError ? err.message : "Unable to delete design.",
      });
    } finally {
      setDeleting(false);
    }
  }

  async function handleDuplicateDesign(design: DesignTemplateDto) {
    if (!orgId || !workspaceId) return;
    setDuplicatingId(design.id);
    try {
      const cloned = await cloneDesign(orgId, workspaceId, design.id, undefined, apiBaseUrl);
      await designsQuery.mutate();
      toast({
        variant: "success",
        title: `Duplicated "${design.name}"`,
        description: `Created "${cloned.name}".`,
      });
    } catch (err) {
      toast({
        variant: "error",
        title: "Could not duplicate design",
        description: err instanceof ApiError ? err.message : "Unable to clone design.",
        action:
          err instanceof ApiError && err.statusCode === 402
            ? { label: "View Billing", href: "/billing" }
            : undefined,
      });
    } finally {
      setDuplicatingId(null);
    }
  }

  async function handleCreateFromTryDraft() {
    if (!orgId || !workspaceId || !tryDraft) return;
    const starter = starters.find((s) => s.key === tryDraft.starterKey);
    if (!starter) {
      toast({
        variant: "error",
        title: "Starter still loading",
        description: "Please wait a moment for the starter catalog to finish loading.",
      });
      return;
    }
    setCreatingFromTryDraft(true);
    try {
      const created = await createDesign(
        orgId,
        workspaceId,
        {
          name: tryDraft.achievementName.trim() || starter.name,
          description: tryDraft.achievementDescription?.trim() || starter.description,
          kind: starter.kind,
          preset: starter.preset,
          transparentBg: starter.transparentBg,
          starterKey: starter.key,
          tintMode: "CUSTOM",
          accentColorHex: tryDraft.accentColorHex,
          elements: starter.defaultElements,
        },
        apiBaseUrl,
      );
      clearTryDraft();
      setTryDraft(null);
      await designsQuery.mutate();
      toast({
        variant: "success",
        title: `Created "${created.name}" from Playground`,
        description: "Opening studio so you can fine-tune layout or pair with a Credential.",
      });
      router.push(`/designs/${created.id}`);
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to save playground design",
        description: err instanceof ApiError ? err.message : "Could not create design.",
      });
    } finally {
      setCreatingFromTryDraft(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Designs</h1>
          <p className="mt-1 text-sm text-muted">
            Reusable visual templates for Certificates &amp; Digital Badges. Pick a brand-tinted
            starter or upload your own artwork.
          </p>
        </div>
        {canManage && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              onClick={() => setActiveTab("STARTERS")}
              data-testid="browse-starters-button"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              Starter Gallery
            </Button>
            <Button
              onClick={() => openNewDesignModal("CERTIFICATE")}
              data-testid="new-design-button"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              New Design
            </Button>
          </div>
        )}
      </div>

      {/* 1-Click Starter Playground Draft Handoff Banner (F037 §4.4) */}
      {tryDraft && canManage ? (
        <section
          role="region"
          aria-label="Finish your Playground design"
          data-testid="try-draft-banner"
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-brand/40 bg-brand/5 p-5"
        >
          <div className="flex items-start gap-3">
            <span
              className="mt-0.5 h-8 w-8 shrink-0 rounded-lg border border-border shadow-xs"
              style={{ backgroundColor: tryDraft.accentColorHex }}
              aria-hidden="true"
            />
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-fg">
                  Finish saving your Starter Playground design
                </h2>
                <Badge variant="brand">{tryDraft.accentColorHex}</Badge>
              </div>
              <p className="text-xs text-muted">
                Ready to save <strong>{tryDraft.achievementName}</strong> using starter{" "}
                <span className="font-mono">{tryDraft.starterKey}</span> into {activeWorkspace.name}
                .
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                clearTryDraft();
                setTryDraft(null);
              }}
              data-testid="dismiss-try-draft-button"
            >
              Dismiss
            </Button>
            <Button
              type="button"
              size="sm"
              loading={creatingFromTryDraft}
              onClick={() => void handleCreateFromTryDraft()}
              data-testid="create-from-try-draft-button"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Create this design in my workspace
            </Button>
          </div>
        </section>
      ) : null}

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Design library views"
        className="flex flex-wrap items-center gap-2 border-b border-border pb-3"
      >
        {(
          [
            { id: "ALL", label: `All (${designs.length})` },
            { id: "CERTIFICATE", label: `Certificates (${certCount})` },
            { id: "BADGE", label: `Badges (${badgeCount})` },
            { id: "STARTERS", label: `Starter Gallery (${starters.length})` },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`designs-tab-${tab.id.toLowerCase()}`}
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-lg px-3.5 py-2 text-sm font-medium transition-colors cursor-pointer ${
                active
                  ? "bg-brand text-white shadow-xs"
                  : "bg-surface text-muted border border-border hover:text-fg"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Starter Gallery View */}
      {activeTab === "STARTERS" ? (
        <section className="space-y-5" data-testid="starter-gallery-section">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface p-4">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { value: "ALL", label: "All" },
                  { value: "course", label: "Course" },
                  { value: "certification", label: "Certification" },
                  { value: "workshop", label: "Workshop" },
                  { value: "webinar", label: "Webinar" },
                  { value: "award", label: "Award" },
                  { value: "event", label: "Event" },
                  { value: "badge", label: "Badge" },
                ] as const
              ).map((filter) => (
                <button
                  key={filter.value}
                  type="button"
                  onClick={() => setStarterFilter(filter.value)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    starterFilter === filter.value
                      ? "bg-brand/15 text-brand"
                      : "text-muted hover:bg-surface-elevated hover:text-fg"
                  }`}
                >
                  {filter.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-1.5 text-muted">
                <span
                  className="inline-block h-3.5 w-3.5 rounded-full border border-border"
                  style={{ backgroundColor: orgBrandHex }}
                  aria-hidden="true"
                />
                Brand tint:
              </span>
              <div className="inline-flex rounded-lg border border-border bg-bg p-0.5">
                {(
                  [
                    { value: "ORG_BRAND", label: "Org Brand" },
                    { value: "ORIGINAL", label: "Original" },
                  ] as const
                ).map((mode) => (
                  <button
                    key={mode.value}
                    type="button"
                    onClick={() => setStarterTintPreview(mode.value)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      starterTintPreview === mode.value
                        ? "bg-surface text-fg shadow-xs"
                        : "text-muted hover:text-fg"
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {startersQuery.isLoading ? (
            <p className="text-sm text-muted">Loading curated starters…</p>
          ) : (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredStarters.map((starter) => {
                const isBadge = starter.kind === "BADGE";
                return (
                  <article
                    key={starter.key}
                    data-testid={`starter-card-${starter.key}`}
                    className="flex flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-xs transition-colors hover:border-brand/60"
                  >
                    <div
                      className={`flex items-center justify-center border-b border-border p-4 ${
                        isBadge
                          ? "aspect-square bg-surface-elevated/40"
                          : "aspect-[16/11] bg-surface-elevated/60"
                      }`}
                    >
                      <StarterPreviewImage
                        orgId={orgId}
                        workspaceId={workspaceId}
                        starterKey={starter.key}
                        tintMode={starterTintPreview}
                        transparentBg={starter.transparentBg}
                        thumb
                        lazy
                        alt={starter.name}
                        className={
                          isBadge
                            ? "h-52 w-52 rounded-xl"
                            : "h-full w-full rounded-lg border border-border/60"
                        }
                        imgClassName="h-full w-full object-contain"
                      />
                    </div>
                    <div className="flex flex-1 flex-col justify-between p-4 space-y-3">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <Badge variant={isBadge ? "brand" : "neutral"}>
                            {isBadge ? "Digital Badge" : "Certificate"}
                          </Badge>
                          <span className="font-mono text-[11px] text-muted">
                            {starter.widthPx}×{starter.heightPx}
                          </span>
                        </div>
                        <h3 className="text-base font-semibold text-fg">{starter.name}</h3>
                        <p className="text-xs leading-relaxed text-muted">{starter.description}</p>
                      </div>
                      {canManage && (
                        <Button
                          size="sm"
                          loading={cloningStarterKey === starter.key}
                          onClick={() => handleUseStarter(starter)}
                          data-testid={`use-starter-${starter.key}`}
                        >
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          Use Starter
                        </Button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : (
        /* Workspace Designs Grid */
        <section className="space-y-6">
          {designsQuery.isLoading ? (
            <p className="text-sm text-muted">Loading workspace designs…</p>
          ) : filteredDesigns.length === 0 ? (
            <div className="space-y-6">
              <EmptyState
                icon={<Palette className="h-6 w-6" aria-hidden="true" />}
                title={
                  activeTab === "CERTIFICATE"
                    ? "No Certificate designs yet"
                    : activeTab === "BADGE"
                      ? "No Digital Badge designs yet"
                      : "Create your first Certificate or Digital Badge"
                }
                description="Start from a curated, brand-tinted template below or upload your own SVG/PNG artwork."
                action={
                  canManage ? (
                    <div className="flex flex-wrap justify-center gap-2">
                      <Button
                        onClick={() =>
                          openNewDesignModal(activeTab === "BADGE" ? "BADGE" : "CERTIFICATE")
                        }
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                        New Design
                      </Button>
                      <Button variant="secondary" onClick={() => setActiveTab("STARTERS")}>
                        <Sparkles className="h-4 w-4" aria-hidden="true" />
                        Browse All 24 Starters
                      </Button>
                    </div>
                  ) : undefined
                }
              />

              {/* Quick-start inline starters for immediate comfort */}
              {starters.length > 0 && canManage && (
                <div className="space-y-3">
                  <h2 className="text-sm font-semibold text-fg">
                    Quick-Start Templates (auto-tinted with your brand color)
                  </h2>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    {starters
                      .filter(
                        (s) =>
                          activeTab === "ALL" ||
                          (activeTab === "CERTIFICATE" && s.kind === "CERTIFICATE") ||
                          (activeTab === "BADGE" && s.kind === "BADGE"),
                      )
                      .slice(0, 4)
                      .map((starter) => (
                        <div
                          key={starter.key}
                          className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface p-3 space-y-2.5"
                        >
                          <StarterPreviewImage
                            orgId={orgId}
                            workspaceId={workspaceId}
                            starterKey={starter.key}
                            tintMode="ORG_BRAND"
                            transparentBg={starter.transparentBg}
                            thumb
                            lazy
                            alt={starter.name}
                            className="aspect-[4/3] w-full rounded-lg bg-surface-elevated/40"
                          />
                          <div className="flex-1 space-y-1">
                            <p className="truncate text-sm font-semibold text-fg">{starter.name}</p>
                            <p className="text-xs text-muted">
                              {starter.kind === "BADGE" ? "Digital Badge" : "Certificate"}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={cloningStarterKey === starter.key}
                            onClick={() => handleUseStarter(starter)}
                          >
                            Use Starter
                          </Button>
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredDesigns.map((design) => {
                const isBadge = design.kind === "BADGE";
                const safeBgUrl = sanitizeExternalUrl(design.backgroundUrl, urlOptions);
                return (
                  <article
                    key={design.id}
                    data-testid={`design-card-${design.id}`}
                    className="flex flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-xs transition-colors hover:border-brand/60"
                  >
                    <Link
                      href={`/designs/${design.id}`}
                      aria-label={`Open ${design.name} in Design Studio`}
                      className="flex aspect-[16/11] w-full items-center justify-center border-b border-border bg-surface-elevated/50 p-4"
                      style={design.transparentBg ? CHECKERBOARD_STYLE : undefined}
                    >
                      {design.starterKey ? (
                        <StarterPreviewImage
                          orgId={orgId}
                          workspaceId={workspaceId}
                          starterKey={design.starterKey}
                          tintMode={design.tintMode}
                          accentColorHex={design.accentColorHex}
                          transparentBg={design.transparentBg}
                          thumb
                          lazy
                          alt={design.name}
                          className={isBadge ? "h-44 w-44 rounded-lg" : "h-full w-full rounded-lg"}
                        />
                      ) : safeBgUrl ? (
                        <img
                          src={safeBgUrl}
                          alt={design.name}
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-2 text-muted">
                          {isBadge ? (
                            <Award className="h-10 w-10 text-brand/60" aria-hidden="true" />
                          ) : (
                            <FileText className="h-10 w-10 text-brand/60" aria-hidden="true" />
                          )}
                          <span className="text-xs">Blank {isBadge ? "Badge" : "Certificate"}</span>
                        </div>
                      )}
                    </Link>

                    <div className="flex flex-1 flex-col justify-between p-4 space-y-3">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Badge variant={isBadge ? "brand" : "neutral"}>
                              {isBadge ? "Badge" : "Certificate"}
                            </Badge>
                            {design.starterKey && <Badge variant="success">Starter</Badge>}
                          </div>
                          <span className="font-mono text-[11px] text-muted">
                            {design.widthPx}×{design.heightPx}
                          </span>
                        </div>
                        <Link
                          href={`/designs/${design.id}`}
                          className="block truncate text-base font-semibold text-fg hover:text-brand"
                        >
                          {design.name}
                        </Link>
                        <p className="text-xs text-muted">
                          {design.elements.length === 0
                            ? "Artwork only (0 dynamic overlays)"
                            : `${design.elements.length} overlay ${design.elements.length === 1 ? "layer" : "layers"}`}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                        <Link
                          href={`/designs/${design.id}`}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand hover:underline"
                        >
                          Open {isBadge ? "Badge" : "Certificate"} Studio
                        </Link>
                        {canManage && (
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Duplicate ${design.name}`}
                              data-testid={`duplicate-design-${design.id}`}
                              loading={duplicatingId === design.id}
                              onClick={() => void handleDuplicateDesign(design)}
                            >
                              <Copy className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`Delete ${design.name}`}
                              onClick={() => setDeletingTarget(design)}
                            >
                              <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* + New Design Dialog */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Visual Design"
        description="Choose Certificate or Digital Badge, then pick a curated starter, upload artwork, or start blank."
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={handleCreateDesign} className="space-y-5">
          {/* 2-Card Kind Picker */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {(
              [
                {
                  kind: "CERTIFICATE" as const,
                  title: "Certificate",
                  desc: "Printable A4 or US Letter document (PDF, PNG, SVG).",
                  icon: FileText,
                },
                {
                  kind: "BADGE" as const,
                  title: "Digital Badge",
                  desc: "Transparent 1024×1024 emblem for LinkedIn, signatures & portfolios (PNG, SVG).",
                  icon: Award,
                },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const selected = newKind === opt.kind;
              return (
                <button
                  key={opt.kind}
                  type="button"
                  data-testid={`new-design-kind-${opt.kind.toLowerCase()}`}
                  onClick={() => handleKindChange(opt.kind)}
                  className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors cursor-pointer ${
                    selected
                      ? "border-brand bg-brand/5 ring-1 ring-brand"
                      : "border-border bg-surface hover:border-brand/50"
                  }`}
                >
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                      selected ? "bg-brand text-white" : "bg-surface-elevated text-muted"
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-fg">{opt.title}</span>
                      {selected && <Check className="h-3.5 w-3.5 text-brand" aria-hidden="true" />}
                    </div>
                    <p className="mt-0.5 text-xs text-muted">{opt.desc}</p>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Design name"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={
                newKind === "BADGE" ? "Cloud Architect Emblem" : "Course Completion Certificate"
              }
            />
            {newKind === "CERTIFICATE" ? (
              <Select
                label="Page size"
                value={newPreset}
                onChange={(e) =>
                  setNewPreset(e.target.value as Exclude<DesignPresetValue, "CUSTOM">)
                }
                options={CERT_PRESET_OPTIONS}
              />
            ) : (
              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 text-sm text-fg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newTransparentBg}
                    onChange={(e) => setNewTransparentBg(e.target.checked)}
                    className="h-4 w-4 rounded border-border accent-brand"
                  />
                  <span>Transparent background (1024×1024)</span>
                </label>
              </div>
            )}
          </div>

          <Input
            label="Description (optional)"
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
            placeholder="Internal note about where this design is used"
          />

          {/* Artwork Source Selector */}
          <div className="space-y-3">
            <p className="text-xs font-medium text-fg">Starting Artwork</p>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: "STARTER", label: "Curated Starter" },
                  { id: "UPLOAD", label: "Upload SVG / PNG" },
                  { id: "BLANK", label: "Blank Canvas" },
                ] as const
              ).map((src) => (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => setNewSource(src.id)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    newSource === src.id
                      ? "border-brand bg-brand/10 text-brand"
                      : "border-border bg-surface text-muted hover:text-fg"
                  }`}
                >
                  {src.label}
                </button>
              ))}
            </div>

            {newSource === "STARTER" && (
              <div className="grid max-h-64 grid-cols-2 gap-3 overflow-y-auto pr-1 sm:grid-cols-4">
                {modalKindStarters.map((starter) => {
                  const chosen = selectedStarterKey === starter.key;
                  return (
                    <button
                      key={starter.key}
                      type="button"
                      onClick={() => {
                        setSelectedStarterKey(starter.key);
                        if (!newName.trim()) setNewName(starter.name);
                      }}
                      className={`flex flex-col rounded-xl border p-2 text-left transition-colors cursor-pointer ${
                        chosen
                          ? "border-brand bg-brand/5 ring-1 ring-brand"
                          : "border-border bg-surface hover:border-brand/50"
                      }`}
                    >
                      <StarterPreviewImage
                        orgId={orgId}
                        workspaceId={workspaceId}
                        starterKey={starter.key}
                        tintMode="ORG_BRAND"
                        transparentBg={starter.transparentBg}
                        thumb
                        lazy
                        alt={starter.name}
                        className="aspect-[4/3] w-full rounded-md"
                      />
                      <span className="mt-1.5 truncate text-xs font-medium text-fg">
                        {starter.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {newSource === "UPLOAD" && (
              <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border bg-surface-elevated/40 p-6 text-center transition-colors hover:border-brand">
                <Upload className="h-5 w-5 text-brand" aria-hidden="true" />
                <span className="text-sm font-medium text-fg">
                  {uploadedFileName ?? "Choose SVG or PNG artwork (max 5 MB)"}
                </span>
                <span className="text-xs text-muted">
                  SVG <code>{`<rect id="logo">`}</code> and <code>{"{{recipient_name}}"}</code>{" "}
                  placeholders are auto-imported.
                </span>
                <input
                  type="file"
                  accept="image/svg+xml,image/png,.svg,.png"
                  className="sr-only"
                  onChange={handleFileSelect}
                />
              </label>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={creating} data-testid="submit-new-design-button">
              Create &amp; Open Studio
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Delete Design Dialog */}
      <Dialog
        open={Boolean(deletingTarget)}
        onClose={() => setDeletingTarget(null)}
        title={`Delete "${deletingTarget?.name ?? ""}"?`}
        description="Existing issued credentials keep their rendered artifacts; Achievements referencing this design will be unlinked."
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeletingTarget(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={deleting} onClick={handleConfirmDelete}>
              Delete Design
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          Soft-delete visual design <strong>{deletingTarget?.name}</strong>?
        </p>
      </Dialog>
    </div>
  );
}

export default function DesignsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading designs...</p>}>
      <DesignsPageContent />
    </Suspense>
  );
}
