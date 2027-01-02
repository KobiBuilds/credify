"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Award, FileText, Palette, RefreshCw, Sparkles } from "lucide-react";
import {
  ALL_DESIGN_KINDS,
  ALL_DESIGN_STARTER_KEYS,
  BRAND_HEX_COLOR_REGEX,
  trimTrailingSlashes,
  type DesignStarterCategory,
} from "@credify/helpers";
import {
  ApiError,
  Badge,
  Button,
  Input,
  renderPlaygroundPreview,
  usePublicPlaygroundStarters,
  useVariables,
  type DesignKindValue,
  type DesignStarterKey,
} from "@credify/react-shared";
import { writeTryDraft } from "../lib/try-draft";

const COLOR_SWATCHES = [
  { hex: "#4F46E5", label: "Indigo" },
  { hex: "#0F766E", label: "Teal" },
  { hex: "#0369A1", label: "Ocean Blue" },
  { hex: "#B45309", label: "Amber Gold" },
  { hex: "#BE123C", label: "Crimson" },
  { hex: "#1E293B", label: "Obsidian Slate" },
] as const;

const DEFAULT_PLAYGROUND_KIND: DesignKindValue = ALL_DESIGN_KINDS[0]!;
const DEFAULT_PLAYGROUND_STARTER: DesignStarterKey = ALL_DESIGN_STARTER_KEYS[0]!;

export function TryPlaygroundClient() {
  const router = useRouter();
  const { apiBaseUrl, disableRegistration } = useVariables();
  const startersQuery = usePublicPlaygroundStarters(true);
  const starters = useMemo(() => startersQuery.data?.items ?? [], [startersQuery.data?.items]);

  const [kindFilter, setKindFilter] = useState<DesignKindValue>(DEFAULT_PLAYGROUND_KIND);
  const [certCategory, setCertCategory] = useState<"all" | Exclude<DesignStarterCategory, "badge">>(
    "all",
  );
  const [selectedTemplate, setSelectedTemplate] = useState<DesignStarterKey>(
    DEFAULT_PLAYGROUND_STARTER,
  );
  const [accentColorHex, setAccentColorHex] = useState("#4F46E5");
  const [issuerName, setIssuerName] = useState("Acme Academy");
  const [achievementName, setAchievementName] = useState("Certified Cloud Architect");
  const [achievementDescription, setAchievementDescription] = useState(
    "For completing the hands-on cloud security and verifiable credentials curriculum.",
  );
  const [recipientName, setRecipientName] = useState("Ada Lovelace");

  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);

  const visibleStarters = useMemo(
    () =>
      starters.filter(
        (s) =>
          s.kind === kindFilter &&
          (kindFilter === "BADGE" || certCategory === "all" || s.category === certCategory),
      ),
    [starters, kindFilter, certCategory],
  );

  const selectedStarter = useMemo(
    () =>
      starters.find((s) => s.key === selectedTemplate) ?? visibleStarters[0] ?? starters[0] ?? null,
    [starters, selectedTemplate, visibleStarters],
  );

  // Switch active starter cleanly when toggling Certificate <-> Badge tab
  function handleKindChange(nextKind: DesignKindValue) {
    setKindFilter(nextKind);
    setCertCategory("all");
    const firstOfKind = starters.find((s) => s.kind === nextKind);
    if (firstOfKind) {
      setSelectedTemplate(firstOfKind.key);
    }
  }

  // Reconcile selectedTemplate if the visitor toggled tabs before /starters finished loading
  useEffect(() => {
    if (visibleStarters.length > 0 && !visibleStarters.some((s) => s.key === selectedTemplate)) {
      setSelectedTemplate(visibleStarters[0]!.key);
    }
  }, [visibleStarters, selectedTemplate]);

  const resolvedApiBase = trimTrailingSlashes(apiBaseUrl);
  const normalizedHex = BRAND_HEX_COLOR_REGEX.test(accentColorHex.trim())
    ? accentColorHex.trim().toUpperCase()
    : "#4F46E5";

  const hasTriggeredInitialPreviewRef = useRef(false);

  // Instant initial preview (0ms), then 400ms debounced PNG preview on subsequent edits
  useEffect(() => {
    const controller = new AbortController();
    const delayMs = hasTriggeredInitialPreviewRef.current ? 400 : 0;
    hasTriggeredInitialPreviewRef.current = true;

    const runPreview = () => {
      const safeIssuer = issuerName.trim() || "Acme Academy";
      const safeAchievement = achievementName.trim() || "Certified Cloud Architect";
      const safeRecipient = recipientName.trim() || "Ada Lovelace";
      const safeDescription = achievementDescription.trim();

      setRendering(true);
      setPreviewError(null);

      void renderPlaygroundPreview(
        {
          starterKey: selectedTemplate,
          accentColorHex: normalizedHex,
          issuerName: safeIssuer.slice(0, 80),
          achievementName: safeAchievement.slice(0, 100),
          ...(safeDescription ? { achievementDescription: safeDescription.slice(0, 240) } : {}),
          recipientName: safeRecipient.slice(0, 80),
        },
        apiBaseUrl,
        controller.signal,
      )
        .then((blob) => {
          if (controller.signal.aborted) return;
          const nextUrl = URL.createObjectURL(blob);
          const prevUrl = activeObjectUrlRef.current;
          activeObjectUrlRef.current = nextUrl;
          setPreviewObjectUrl(nextUrl);
          if (prevUrl) {
            URL.revokeObjectURL(prevUrl);
          }
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          setPreviewError(
            err instanceof ApiError
              ? err.message
              : "Preview momentarily unavailable. Please retry in a second.",
          );
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setRendering(false);
          }
        });
    };

    const timer = delayMs > 0 ? window.setTimeout(runPreview, delayMs) : null;
    if (delayMs === 0) {
      runPreview();
    }

    return () => {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      controller.abort();
    };
  }, [
    achievementDescription,
    achievementName,
    apiBaseUrl,
    issuerName,
    normalizedHex,
    recipientName,
    selectedTemplate,
  ]);

  // Revoke final object URL on unmount
  useEffect(() => {
    return () => {
      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = null;
      }
    };
  }, []);

  function handleSaveAndIssueFree() {
    const safeIssuer = issuerName.trim() || "Acme Academy";
    const safeAchievement = achievementName.trim() || "Certified Cloud Architect";
    const safeRecipient = recipientName.trim() || "Ada Lovelace";
    const safeDescription = achievementDescription.trim();

    writeTryDraft({
      starterKey: selectedTemplate,
      kind: selectedStarter?.kind ?? kindFilter,
      accentColorHex: normalizedHex,
      issuerName: safeIssuer.slice(0, 80),
      achievementName: safeAchievement.slice(0, 100),
      ...(safeDescription ? { achievementDescription: safeDescription.slice(0, 240) } : {}),
      recipientName: safeRecipient.slice(0, 80),
      orgApplied: false,
    });

    if (disableRegistration) {
      router.push("/login?from=try&returnTo=%2Fdesigns%3Ffrom%3Dtry");
    } else {
      router.push("/register?from=try");
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-brand">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Interactive Starter Playground</span>
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-fg">
            Design your first verifiable credential in seconds
          </h1>
          <p className="max-w-2xl text-sm text-muted">
            Pick any of our 24 curated Certificate or Digital Badge starters, tint it to your brand
            color, preview a live watermarked PNG, and save it straight into your free workspace.
          </p>
        </div>
        <Badge variant="neutral">No account required to preview</Badge>
      </div>

      {/* Split-Screen Playground */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Controls Column */}
        <section
          aria-label="Playground customization controls"
          className="lg:col-span-5 space-y-5 rounded-2xl border border-border bg-surface p-5 shadow-xs"
        >
          {/* Certificate / Badge Filter Tabs */}
          <div
            role="tablist"
            aria-label="Starter credential type"
            className="grid grid-cols-2 rounded-xl border border-border bg-surface-elevated p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={kindFilter === "CERTIFICATE"}
              data-testid="try-tab-certificate"
              onClick={() => handleKindChange("CERTIFICATE")}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                kindFilter === "CERTIFICATE" ? "bg-brand text-white" : "text-muted hover:text-fg"
              }`}
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              Certificates
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={kindFilter === "BADGE"}
              data-testid="try-tab-badge"
              onClick={() => handleKindChange("BADGE")}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                kindFilter === "BADGE" ? "bg-brand text-white" : "text-muted hover:text-fg"
              }`}
            >
              <Award className="h-3.5 w-3.5" aria-hidden="true" />
              Digital Badges
            </button>
          </div>

          {/* Static Starter Thumbnails Grid */}
          <div className="space-y-2.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">
              Starter Template
            </p>
            {kindFilter === "CERTIFICATE" && (
              <div
                className="flex flex-wrap gap-1.5"
                role="group"
                aria-label="Certificate categories"
              >
                {(
                  [
                    { value: "all", label: "All" },
                    { value: "course", label: "Course" },
                    { value: "certification", label: "Certification" },
                    { value: "workshop", label: "Workshop" },
                    { value: "webinar", label: "Webinar" },
                    { value: "award", label: "Award" },
                    { value: "event", label: "Event" },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.value}
                    type="button"
                    onClick={() => setCertCategory(cat.value)}
                    className={`min-h-[36px] sm:min-h-0 rounded-full border px-3 py-1.5 sm:px-2.5 sm:py-0.5 text-xs font-medium transition-colors cursor-pointer ${
                      certCategory === cat.value
                        ? "border-brand bg-brand text-brand-fg"
                        : "border-border bg-bg text-muted hover:text-fg"
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            )}
            <div
              className="grid max-h-72 grid-cols-1 min-[420px]:grid-cols-2 gap-2.5 overflow-y-auto overflow-x-hidden pr-1"
              data-testid="try-starter-grid"
            >
              {visibleStarters.map((starter) => {
                const active = starter.key === selectedTemplate;
                const thumbSrc = `${resolvedApiBase}/public/playground/starters/${encodeURIComponent(starter.key)}/thumbnail`;
                return (
                  <button
                    key={starter.key}
                    type="button"
                    onClick={() => setSelectedTemplate(starter.key)}
                    aria-pressed={active}
                    data-testid={`try-starter-${starter.key}`}
                    className={`flex w-full min-w-0 flex-col items-start gap-2 rounded-xl border p-2 text-left transition-colors cursor-pointer ${
                      active
                        ? "border-brand bg-brand/5 ring-2 ring-brand/25"
                        : "border-border bg-bg hover:border-brand/50"
                    }`}
                  >
                    <div className="flex aspect-[16/11] w-full items-center justify-center overflow-hidden rounded-lg bg-surface-elevated">
                      <img
                        src={thumbSrc}
                        alt={starter.name}
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-contain"
                      />
                    </div>
                    <span className="w-full truncate text-xs font-semibold text-fg">
                      {starter.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Brand Accent Color Picker & Swatches */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <Palette className="h-4 w-4 text-brand" aria-hidden="true" />
              <label
                htmlFor="try-brand-color-picker"
                className="text-xs font-semibold uppercase tracking-wider text-muted"
              >
                Brand Accent Color
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="try-brand-color-picker"
                type="color"
                aria-label="Brand accent color picker"
                value={normalizedHex}
                onChange={(e) => setAccentColorHex(e.target.value.toUpperCase())}
                className="h-9 w-12 cursor-pointer rounded-lg border border-border bg-bg p-1"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {COLOR_SWATCHES.map((swatch) => (
                  <button
                    key={swatch.hex}
                    type="button"
                    aria-label={`Select ${swatch.label} (${swatch.hex})`}
                    title={swatch.label}
                    onClick={() => setAccentColorHex(swatch.hex)}
                    data-testid={`try-swatch-${swatch.hex.slice(1)}`}
                    className={`h-9 w-9 sm:h-7 sm:w-7 rounded-full border-2 transition-transform cursor-pointer ${
                      normalizedHex === swatch.hex
                        ? "scale-110 border-fg"
                        : "border-border hover:scale-105"
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  />
                ))}
              </div>
              <div className="w-28">
                <Input
                  aria-label="Brand accent hex color"
                  value={accentColorHex}
                  onChange={(e) => setAccentColorHex(e.target.value)}
                  placeholder="#4F46E5"
                  maxLength={7}
                />
              </div>
            </div>
          </div>

          {/* Starter-Aware Sample Fields */}
          <div className="space-y-3">
            <Input
              label="Organization / Issuer Name"
              name="issuerName"
              maxLength={80}
              value={issuerName}
              onChange={(e) => setIssuerName(e.target.value)}
              placeholder="Acme Academy"
            />
            <Input
              label="Achievement / Credential Title"
              name="achievementName"
              maxLength={100}
              value={achievementName}
              onChange={(e) => setAchievementName(e.target.value)}
              placeholder="Certified Cloud Architect"
            />
            {kindFilter === "CERTIFICATE" ? (
              <>
                <Input
                  label="Sample Recipient Name"
                  name="recipientName"
                  maxLength={80}
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                  placeholder="Ada Lovelace"
                />
                <Input
                  label="Credential Description"
                  name="achievementDescription"
                  maxLength={240}
                  value={achievementDescription}
                  onChange={(e) => setAchievementDescription(e.target.value)}
                  placeholder="For completing the curriculum with distinction."
                />
              </>
            ) : (
              <p
                data-testid="try-badge-fields-note"
                className="rounded-lg border border-border bg-surface-elevated/60 px-3 py-2 text-xs text-muted"
              >
                Digital Badge starters highlight the <strong>Achievement Title</strong> cleanly on a
                transparent emblem. Your organization name and accent color carry straight into
                onboarding.
              </p>
            )}
          </div>
        </section>

        {/* Right Live Preview Column */}
        <section
          aria-label="Live watermarked credential preview"
          className="lg:col-span-7 flex flex-col justify-between gap-5 rounded-2xl border border-border bg-surface p-6 shadow-xs"
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-fg">Live Ephemeral Preview</h2>
                <Badge
                  variant="warning"
                  data-testid="try-watermark-badge"
                  className="whitespace-nowrap shrink-0"
                >
                  SAMPLE PREVIEW
                </Badge>
              </div>
              {rendering ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Rendering PNG…
                </span>
              ) : null}
            </div>

            {previewError ? (
              <div
                role="alert"
                data-testid="try-preview-error"
                className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger"
              >
                {previewError}
              </div>
            ) : null}

            <div className="relative flex min-h-[320px] items-center justify-center overflow-hidden rounded-xl border border-border bg-surface-elevated p-4">
              {previewObjectUrl ? (
                <img
                  src={previewObjectUrl}
                  alt={`Sample preview of ${selectedStarter?.name ?? selectedTemplate}`}
                  data-testid="try-preview-image"
                  className={`max-h-[480px] w-auto max-w-full rounded-lg object-contain shadow-sm transition-opacity duration-200 ${
                    rendering ? "opacity-60" : "opacity-100"
                  }`}
                />
              ) : (
                <p className="text-sm text-muted">Generating watermarked preview…</p>
              )}
              {rendering && previewObjectUrl ? (
                <div
                  role="status"
                  className="pointer-events-none absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full border border-border bg-surface/95 px-3 py-1.5 text-xs font-medium text-fg shadow-sm backdrop-blur-xs"
                >
                  <RefreshCw className="h-3 w-3 animate-spin text-brand" aria-hidden="true" />
                  <span>Updating preview…</span>
                </div>
              ) : null}
            </div>
          </div>

          {/* Conversion CTA Footer */}
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-brand/30 bg-brand/5 p-4">
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-fg">
                {disableRegistration
                  ? "Ready to save this design to your workspace?"
                  : "Remove the watermark & issue real Open Badges 3.0 credentials"}
              </p>
              <p className="text-xs text-muted">
                {disableRegistration
                  ? "Public registration is invite-only on this instance — sign in to apply this starter directly in Designs."
                  : "Your brand color, organization name, and selected starter carry straight through free signup."}
              </p>
            </div>
            <Button type="button" onClick={handleSaveAndIssueFree} data-testid="try-save-issue-cta">
              <span>{disableRegistration ? "Sign In & Save Design" : "Save & Issue Free"}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}
