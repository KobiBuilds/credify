"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Award,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  Clock,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileImage,
  FileText,
  FlaskConical,
  Mail,
  Printer,
  RefreshCw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { buildAttributionUrl, trimTrailingSlashes, validateMarketingUrl } from "@credify/helpers";
import {
  Badge,
  Button,
  Dialog,
  recordPublicAnalyticsEvent,
  useToast,
  useVariables,
  verifyCredentialJson,
  type AnalyticsShareChannel,
  type PublicPortalCredentialDto,
  type VerificationResultDto,
} from "@credify/react-shared";
import {
  isLoopbackOriginUrl,
  safeNavigateExternal,
  safeOpenExternal,
  sanitizeExternalUrl,
} from "../lib/navigation";

export interface RecipientPortalClientProps {
  portal: PublicPortalCredentialDto;
  embed?: boolean;
  onDownload?: (format: "pdf" | "png" | "svg" | "jsonld") => void;
  onShare?: (provider: string) => void;
  onVerify?: () => void;
  extraActions?: ReactNode;
}

function formatUtcDate(iso: string | null): string {
  if (!iso) return "No expiration";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

function formatUtcDateTime(iso: string | null | undefined): string {
  if (!iso) return "Scheduled date";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return `${dt.toLocaleString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  })} UTC`;
}

export function RecipientPortalClient({
  portal,
  embed = false,
  onDownload,
  onShare,
  onVerify,
  extraActions,
}: RecipientPortalClientProps) {
  const { apiBaseUrl, frontendUrl, mainUrl, marketingUrl } = useVariables();
  const { toast } = useToast();
  const [proofDrawerOpen, setProofDrawerOpen] = useState(false);
  const [embedDialogOpen, setEmbedDialogOpen] = useState(false);
  const [moreFormatsOpen, setMoreFormatsOpen] = useState(false);
  const [activeArtifact, setActiveArtifact] = useState<"certificate" | "badge">(
    portal.deliverables.defaultView,
  );
  const [verification, setVerification] = useState<VerificationResultDto>(portal.verification);
  const [reVerifying, setReVerifying] = useState(false);
  const [storyRevealCount, setStoryRevealCount] = useState(4);
  const [claimedBanner, setClaimedBanner] = useState(false);
  const didFireMountBeacons = useRef(false);
  const revealTimersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      for (const timerId of revealTimersRef.current) {
        window.clearTimeout(timerId);
      }
      revealTimersRef.current = [];
    };
  }, []);

  const { credential, issuer, deliverables, downloads, shareActions, canonicalPortalUrl } = portal;
  const isRevoked =
    credential.status === "REVOKED" ||
    credential.effectiveStatus === "REVOKED" ||
    verification.status === "REVOKED";
  const isSuspended =
    !isRevoked &&
    (credential.status === "SUSPENDED" ||
      credential.effectiveStatus === "SUSPENDED" ||
      verification.status === "SUSPENDED");
  const isNotYetValid =
    !isRevoked &&
    !isSuspended &&
    (credential.effectiveStatus === "NOT_YET_VALID" || verification.status === "NOT_YET_VALID");
  const isExpired =
    !isRevoked &&
    !isSuspended &&
    !isNotYetValid &&
    (credential.effectiveStatus === "EXPIRED" || verification.status === "EXPIRED");
  const isContained = isRevoked || isSuspended || isNotYetValid;
  const isTest = Boolean(credential.isTest);

  const allowLoopbackHttp = isLoopbackOriginUrl(mainUrl) || isLoopbackOriginUrl(apiBaseUrl);
  const portalUrlOptions = {
    allowRelativePaths: ["/api/storage/public/", "/api/public/"],
    allowLoopbackHttp,
  } as const;

  const safeWebsiteUrl = sanitizeExternalUrl(issuer.issuerWebsiteUrl, portalUrlOptions);
  const safeLogoUrl = sanitizeExternalUrl(issuer.logoUrl, portalUrlOptions);
  const safeCertPreviewUrl = sanitizeExternalUrl(
    deliverables.certificatePreviewUrl,
    portalUrlOptions,
  );
  const safeBadgePreviewUrl = sanitizeExternalUrl(deliverables.badgePreviewUrl, portalUrlOptions);
  const safeFallbackPreviewUrl = sanitizeExternalUrl(portal.previewImageUrl, portalUrlOptions);
  const safeCanonicalPortalUrl = sanitizeExternalUrl(canonicalPortalUrl, { allowLoopbackHttp });
  const safeCriteriaUrl = sanitizeExternalUrl(credential.achievementMetadata?.criteriaUrl, {
    allowLoopbackHttp: false,
  });
  const safeCertPdfUrl = sanitizeExternalUrl(downloads.certificatePdfUrl, portalUrlOptions);
  const safeCertPngUrl = sanitizeExternalUrl(downloads.certificatePngUrl, portalUrlOptions);
  const safeCertSvgUrl = sanitizeExternalUrl(downloads.certificateSvgUrl, portalUrlOptions);
  const safeBadgePngUrl = sanitizeExternalUrl(downloads.badgePngUrl, portalUrlOptions);
  const safeBadgeSvgUrl = sanitizeExternalUrl(downloads.badgeSvgUrl, portalUrlOptions);
  const safeJsonLdUrl = sanitizeExternalUrl(downloads.jsonLdUrl, portalUrlOptions);

  const effectiveView: "certificate" | "badge" =
    deliverables.hasCertificate && deliverables.hasBadge
      ? activeArtifact
      : deliverables.hasBadge && !deliverables.hasCertificate
        ? "badge"
        : "certificate";

  const activePreviewUrl =
    effectiveView === "badge"
      ? (safeBadgePreviewUrl ?? safeFallbackPreviewUrl)
      : (safeCertPreviewUrl ?? safeFallbackPreviewUrl);

  const linkedInAction = !isContained
    ? (shareActions.find((a) => a.provider === "linkedin") ?? null)
    : null;
  const safeLinkedInUrl = sanitizeExternalUrl(linkedInAction?.url, { allowLoopbackHttp });
  const appleWalletAction =
    !isContained && !isExpired && !isTest
      ? (shareActions.find((a) => a.provider === "apple_wallet") ?? null)
      : null;
  const googleWalletAction =
    !isContained && !isExpired && !isTest
      ? (shareActions.find((a) => a.provider === "google_wallet") ?? null)
      : null;
  const showBackpackButton =
    !isTest && !isContained && (!portal.isCustomDomain || !issuer.hideCredifyBranding);
  const safeBackpackHref = sanitizeExternalUrl(
    `${trimTrailingSlashes(frontendUrl || mainUrl)}/backpack?credentialId=${encodeURIComponent(credential.id)}`,
    { allowLoopbackHttp },
  );

  useEffect(() => {
    if (didFireMountBeacons.current) {
      return;
    }
    didFireMountBeacons.current = true;

    // 1. Fire cookieless VIEW beacon
    void recordPublicAnalyticsEvent(
      { credentialId: credential.id, eventType: "VIEW" },
      apiBaseUrl,
    ).catch(() => undefined);

    // 2. Process ?claim=<token> from email CTA & immediately strip it from the URL bar (F012 AC-2)
    if (typeof window !== "undefined") {
      const currentUrl = new URL(window.location.href);
      const claimToken = currentUrl.searchParams.get("claim")?.trim();
      if (claimToken) {
        currentUrl.searchParams.delete("claim");
        const nextRelative = `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`;
        window.history.replaceState(window.history.state, "", nextRelative);

        if (!isContained && !isTest) {
          void recordPublicAnalyticsEvent(
            {
              credentialId: credential.id,
              eventType: "CLAIM",
              claimToken,
            },
            apiBaseUrl,
          )
            .then((res) => {
              if (res.accepted) {
                setClaimedBanner(true);
              }
            })
            .catch(() => undefined);
        }
      }
    }
  }, [apiBaseUrl, credential.id, isContained, isTest]);

  function trackShare(channel: AnalyticsShareChannel) {
    onShare?.(channel);
    void recordPublicAnalyticsEvent(
      { credentialId: credential.id, eventType: "SHARE", channel },
      apiBaseUrl,
    ).catch(() => undefined);
  }

  function trackJsonLdDownload() {
    // Raw JSON-LD downloads are recorded authoritatively by the backend on
    // GET /api/public/credentials/:id?format=jsonld&download=1.
    onDownload?.("jsonld");
  }

  async function handleCopyLink() {
    try {
      await navigator.clipboard.writeText(canonicalPortalUrl);
      trackShare("copy_link");
      toast({
        title: "Link copied",
        description: "Credential portal link copied to your clipboard.",
        variant: "success",
      });
    } catch {
      toast({
        title: "Copy failed",
        description: "Unable to write to clipboard in this browser context.",
        variant: "error",
      });
    }
  }

  async function handleCopyJsonLd() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(credential.signedPayloadJson, null, 2));
      toast({
        title: "OBv3 JSON-LD copied",
        description: "Signed Verifiable Credential JSON-LD copied to clipboard.",
        variant: "success",
      });
    } catch {
      toast({
        title: "Copy failed",
        description: "Unable to copy JSON-LD to clipboard.",
        variant: "error",
      });
    }
  }

  async function handleCopyBadgeEmbed() {
    if (!deliverables.badgeEmbedHtml) return;
    try {
      await navigator.clipboard.writeText(deliverables.badgeEmbedHtml);
      trackShare("embed_badge");
      toast({
        title: "Badge embed HTML copied",
        description: "Paste into your website, portfolio, or HTML email editor.",
        variant: "success",
      });
    } catch {
      toast({
        title: "Copy failed",
        description: "Unable to write to clipboard in this browser context.",
        variant: "error",
      });
    }
  }

  async function handleCopyRichBadgeEmbed() {
    if (!deliverables.badgeEmbedHtml) return;
    try {
      if (
        typeof window !== "undefined" &&
        typeof ClipboardItem !== "undefined" &&
        typeof navigator.clipboard?.write === "function"
      ) {
        const htmlBlob = new Blob([deliverables.badgeEmbedHtml], { type: "text/html" });
        const textBlob = new Blob(
          [`${credential.achievementName} — Verified by ${issuer.name}: ${canonicalPortalUrl}`],
          { type: "text/plain" },
        );
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": htmlBlob,
            "text/plain": textBlob,
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(deliverables.badgeEmbedHtml);
      }
      trackShare("embed_badge");
      toast({
        title: "Rich badge copied",
        description: "Paste directly into Gmail, Outlook, or Apple Mail signatures.",
        variant: "success",
      });
    } catch {
      await handleCopyBadgeEmbed();
    }
  }

  async function handleLiveReverify() {
    setReVerifying(true);
    try {
      const verifiablePayload = credential.signedPayloadJson ?? credential.signedPayloadCompact;
      if (!verifiablePayload) {
        throw new Error("Verifiable credential payload is unavailable.");
      }
      const liveResult = await verifyCredentialJson(verifiablePayload, apiBaseUrl);
      setVerification(liveResult);
      const prefersReducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      for (const timerId of revealTimersRef.current) {
        window.clearTimeout(timerId);
      }
      revealTimersRef.current = [];
      if (prefersReducedMotion) {
        setStoryRevealCount(4);
      } else {
        setStoryRevealCount(1);
        revealTimersRef.current = [
          window.setTimeout(() => setStoryRevealCount(2), 120),
          window.setTimeout(() => setStoryRevealCount(3), 240),
          window.setTimeout(() => setStoryRevealCount(4), 360),
        ];
      }
      onVerify?.();
      void recordPublicAnalyticsEvent(
        { credentialId: credential.id, eventType: "VERIFY" },
        apiBaseUrl,
      ).catch(() => undefined);
      toast({
        title: liveResult.valid ? "Cryptographic proof verified" : `Status: ${liveResult.status}`,
        description: `Verified against ${liveResult.issuerDid ?? issuer.activeDidUri}.`,
        variant: liveResult.valid ? "success" : "info",
      });
    } catch (err) {
      toast({
        title: "Live verification failed",
        description: err instanceof Error ? err.message : "Could not reach verification endpoint.",
        variant: "error",
      });
    } finally {
      setReVerifying(false);
    }
  }

  const suspensionReasonText =
    credential.suspensionReason ||
    verification.suspensionReason ||
    "The issuer temporarily suspended this credential.";
  const suspendedAtIso = credential.suspendedAt ?? verification.suspendedAt ?? null;

  return (
    <div className="space-y-6">
      {embed && safeCanonicalPortalUrl ? (
        <div
          role="region"
          aria-label="Embedded LMS credential toolbar"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand/30 bg-brand/5 px-4 py-3 text-sm print:hidden"
        >
          <span className="font-medium text-fg">
            Viewing embedded credential inside your learning platform.
          </span>
          <a
            href={safeCanonicalPortalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand px-3.5 text-xs font-medium text-brand-fg transition-colors hover:bg-brand-hover"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            Open Full Credential in New Tab
          </a>
        </div>
      ) : null}

      {/* Status Banners */}
      {claimedBanner ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-success/40 bg-success/10 p-4 text-success"
        >
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="space-y-0.5 text-sm">
            <p className="font-semibold">Credential claimed</p>
            <p className="text-fg/90">
              Receipt has been confirmed and your personal claim parameter was removed from the URL
              so you can safely share this link.
            </p>
          </div>
        </div>
      ) : null}

      {isRevoked ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-danger/40 bg-danger/10 p-4 text-danger"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="space-y-1 text-sm">
            <p className="font-semibold">This credential has been REVOKED</p>
            <p className="text-fg/90">
              {credential.revocationReason || "The issuer revoked this credential."}
              {credential.revokedAt ? ` (Revoked on ${formatUtcDate(credential.revokedAt)})` : ""}
            </p>
            <p className="text-xs text-muted">
              Visual downloads and LinkedIn sharing are disabled, while the cryptographic proof and
              OBv3 JSON-LD record remain transparently auditable.
            </p>
          </div>
        </div>
      ) : null}

      {isSuspended ? (
        <div
          role="alert"
          data-testid="portal-suspended-banner"
          className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-warning"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="space-y-1 text-sm">
            <p className="font-semibold">This credential is currently SUSPENDED</p>
            <p className="text-fg/90">
              {suspensionReasonText}
              {suspendedAtIso ? ` (Suspended on ${formatUtcDate(suspendedAtIso)})` : ""}
            </p>
            <p className="text-xs text-muted">
              Visual downloads, LinkedIn sharing, and wallet passes are temporarily withheld while
              this credential is suspended. The cryptographic proof and OBv3 JSON-LD remain
              auditable.
            </p>
          </div>
        </div>
      ) : null}

      {isNotYetValid ? (
        <div
          role="status"
          data-testid="portal-not-yet-valid-banner"
          className="flex items-start gap-3 rounded-xl border border-brand/40 bg-brand/10 p-4 text-fg"
        >
          <Clock className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="space-y-1 text-sm">
            <p className="font-semibold">This credential is NOT YET VALID</p>
            <p className="text-fg/90">
              Scheduled to become active on{" "}
              <span className="font-semibold">{formatUtcDateTime(credential.validFrom)}</span>.
            </p>
            <p className="text-xs text-muted">
              Visual previews, downloads, LinkedIn sharing, and wallet passes will unlock
              automatically once the scheduled start time arrives.
            </p>
          </div>
        </div>
      ) : null}

      {isExpired ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-warning"
        >
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="space-y-0.5 text-sm">
            <p className="font-semibold">This credential has EXPIRED</p>
            <p className="text-fg/90">Validity ended on {formatUtcDate(credential.expiresAt)}.</p>
          </div>
        </div>
      ) : null}

      {isTest ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4 text-warning"
        >
          <FlaskConical className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div className="space-y-0.5 text-sm">
            <p className="font-semibold">TEST CREDENTIAL — NOT FOR OFFICIAL USE</p>
            <p className="text-fg/90">
              Issued in sandbox mode for verification and design testing. LinkedIn profile sharing
              is disabled.
            </p>
          </div>
        </div>
      ) : null}

      {/* Main Split Grid: Mobile renders Visual -> Verification/Metadata -> Actions/Downloads; Desktop preserves 7/5 split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:grid-rows-[auto_1fr] lg:items-start">
        {/* Visual Preview Stage */}
        <section
          aria-label="Credential preview"
          data-testid="portal-visual-section"
          className="lg:col-span-7 lg:col-start-1 lg:row-start-1 space-y-4"
        >
          {/* Paired Deliverable Switcher when both Certificate & Digital Badge exist */}
          {!isContained && deliverables.hasCertificate && deliverables.hasBadge ? (
            <div
              role="tablist"
              aria-label="Credential deliverable view"
              className="inline-flex rounded-xl border border-border bg-surface p-1 shadow-xs print:hidden"
            >
              <button
                type="button"
                role="tab"
                aria-selected={effectiveView === "certificate"}
                data-testid="portal-tab-certificate"
                onClick={() => setActiveArtifact("certificate")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  effectiveView === "certificate"
                    ? "bg-brand text-brand-fg"
                    : "text-muted hover:text-fg"
                }`}
              >
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                Certificate
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveView === "badge"}
                data-testid="portal-tab-badge"
                onClick={() => setActiveArtifact("badge")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  effectiveView === "badge" ? "bg-brand text-brand-fg" : "text-muted hover:text-fg"
                }`}
              >
                <Award className="h-3.5 w-3.5" aria-hidden="true" />
                Digital Badge
              </button>
            </div>
          ) : null}

          <div className="overflow-hidden rounded-2xl border border-border bg-surface shadow-sm">
            {isRevoked ? (
              <div className="flex aspect-[16/11] flex-col items-center justify-center bg-surface-elevated p-8 text-center">
                <ShieldAlert className="h-12 w-12 text-danger" aria-hidden="true" />
                <p className="mt-3 text-base font-semibold text-fg">Credential Revoked</p>
                <p className="mt-1 max-w-sm text-xs text-muted">
                  The rendered visual artifact is withheld because this credential was revoked by{" "}
                  {issuer.name}.
                </p>
              </div>
            ) : isSuspended ? (
              <div className="flex aspect-[16/11] flex-col items-center justify-center bg-surface-elevated p-8 text-center">
                <AlertTriangle className="h-12 w-12 text-warning" aria-hidden="true" />
                <p className="mt-3 text-base font-semibold text-fg">Credential Suspended</p>
                <p className="mt-1 max-w-sm text-xs text-muted">
                  The rendered visual artifact is temporarily withheld while this credential is
                  suspended by {issuer.name}.
                </p>
              </div>
            ) : isNotYetValid ? (
              <div className="flex aspect-[16/11] flex-col items-center justify-center bg-surface-elevated p-8 text-center">
                <Clock className="h-12 w-12 text-brand" aria-hidden="true" />
                <p className="mt-3 text-base font-semibold text-fg">Scheduled Credential</p>
                <p className="mt-1 max-w-sm text-xs text-muted">
                  The visual artifact will become available on{" "}
                  {formatUtcDateTime(credential.validFrom)}.
                </p>
              </div>
            ) : activePreviewUrl ? (
              effectiveView === "badge" ? (
                <div
                  data-testid="portal-badge-stage"
                  className="flex min-h-[340px] flex-col items-center justify-center bg-gradient-to-b from-surface-elevated/40 to-surface p-8"
                >
                  <img
                    src={activePreviewUrl}
                    alt={`${credential.achievementName} digital badge awarded to ${credential.recipientName}`}
                    width={deliverables.badgeWidthPx ?? 1024}
                    height={deliverables.badgeHeightPx ?? 1024}
                    fetchPriority="high"
                    className="h-72 w-72 max-w-full object-contain drop-shadow-md"
                  />
                </div>
              ) : (
                <div
                  data-testid="portal-certificate-stage"
                  className="w-full bg-white"
                  style={{
                    aspectRatio: `${deliverables.certificateWidthPx ?? 1684} / ${deliverables.certificateHeightPx ?? 1191}`,
                  }}
                >
                  <img
                    src={activePreviewUrl}
                    alt={`${credential.achievementName} awarded to ${credential.recipientName}`}
                    width={deliverables.certificateWidthPx ?? 1684}
                    height={deliverables.certificateHeightPx ?? 1191}
                    fetchPriority="high"
                    className="h-full w-full object-contain"
                  />
                </div>
              )
            ) : (
              <div className="flex aspect-[16/11] flex-col items-center justify-center bg-surface-elevated p-8 text-center">
                <Award className="h-12 w-12 text-brand" aria-hidden="true" />
                <p className="mt-3 text-sm font-medium text-fg">Generating visual preview…</p>
                <p className="mt-1 text-xs text-muted">
                  Your cryptographic credential is already signed and verifiable. Refresh shortly
                  for the rendered image.
                </p>
              </div>
            )}
          </div>
        </section>

        {/* Metadata & Issuer Column (Appears directly beneath Visual on mobile, right column on desktop) */}
        <aside
          data-testid="portal-metadata-section"
          className="lg:col-span-5 lg:col-start-8 lg:row-start-1 lg:row-span-2 space-y-4"
        >
          <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm space-y-5">
            <div className="flex items-center justify-between gap-2">
              <Badge
                variant={
                  isRevoked
                    ? "danger"
                    : isSuspended || isNotYetValid || isExpired
                      ? "warning"
                      : verification.valid
                        ? "success"
                        : "danger"
                }
              >
                {isRevoked
                  ? "REVOKED"
                  : isSuspended
                    ? "SUSPENDED"
                    : isNotYetValid
                      ? "NOT YET VALID"
                      : isExpired
                        ? "EXPIRED"
                        : verification.valid
                          ? "VERIFIED"
                          : verification.status}
              </Badge>
              <span className="text-xs font-mono text-muted">
                {credential.standardType} · Rev {credential.revision}
              </span>
            </div>

            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                Awarded To
              </p>
              <h1 className="mt-1 text-2xl font-bold tracking-tight text-fg">
                {credential.recipientName}
              </h1>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Achievement
                </p>
                {credential.achievementType ? (
                  <Badge variant="neutral" data-testid="portal-achievement-type">
                    {credential.achievementType}
                  </Badge>
                ) : null}
              </div>
              <h2 className="mt-1 text-lg font-semibold text-fg">{credential.achievementName}</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-muted">
                {credential.achievementDescription}
              </p>

              {(credential.achievementMetadata?.humanCode ||
                credential.achievementMetadata?.fieldOfStudy ||
                credential.achievementMetadata?.specialization ||
                (Array.isArray(credential.achievementMetadata?.tag) &&
                  credential.achievementMetadata.tag.length > 0)) && (
                <div
                  data-testid="portal-rich-pills"
                  className="mt-3 flex flex-wrap items-center gap-1.5"
                >
                  {credential.achievementMetadata?.humanCode ? (
                    <Badge variant="neutral">{credential.achievementMetadata.humanCode}</Badge>
                  ) : null}
                  {credential.achievementMetadata?.fieldOfStudy ? (
                    <Badge variant="neutral">{credential.achievementMetadata.fieldOfStudy}</Badge>
                  ) : null}
                  {credential.achievementMetadata?.specialization ? (
                    <Badge variant="neutral">{credential.achievementMetadata.specialization}</Badge>
                  ) : null}
                  {credential.achievementMetadata?.tag?.map((tag, idx) => (
                    <Badge key={`${tag}-${idx}`} variant="neutral">
                      #{tag}
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            {credential.achievementCriteriaNarrative || safeCriteriaUrl ? (
              <div className="rounded-xl border border-border bg-surface-elevated/60 p-4 space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Earning Criteria
                </p>
                {credential.achievementCriteriaNarrative ? (
                  <p className="text-sm leading-relaxed text-fg">
                    {credential.achievementCriteriaNarrative}
                  </p>
                ) : null}
                {safeCriteriaUrl ? (
                  <a
                    href={safeCriteriaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-fg underline decoration-brand decoration-2 underline-offset-2 hover:opacity-80"
                  >
                    View official criteria
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                ) : null}
              </div>
            ) : null}

            <dl className="grid grid-cols-2 gap-4 border-t border-border pt-4 text-sm">
              <div>
                <dt className="text-xs text-muted">Issued Date</dt>
                <dd className="mt-0.5 font-medium text-fg">{formatUtcDate(credential.issuedAt)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Expiration</dt>
                <dd className="mt-0.5 font-medium text-fg">
                  {formatUtcDate(credential.expiresAt)}
                </dd>
              </div>
              {credential.achievementMetadata?.creditsAvailable !== undefined ? (
                <div>
                  <dt className="text-xs text-muted">Credits Available</dt>
                  <dd className="mt-0.5 font-medium text-fg">
                    {credential.achievementMetadata.creditsAvailable}
                  </dd>
                </div>
              ) : null}
              {credential.subjectMetadata?.creditsEarned !== undefined ? (
                <div>
                  <dt className="text-xs text-muted">Credits Earned</dt>
                  <dd className="mt-0.5 font-medium text-fg">
                    {credential.subjectMetadata.creditsEarned}
                  </dd>
                </div>
              ) : null}
              {(credential.subjectMetadata?.activityStartDate ||
                credential.subjectMetadata?.activityEndDate) && (
                <div className="col-span-2">
                  <dt className="text-xs text-muted">Activity Period</dt>
                  <dd className="mt-0.5 font-medium text-fg">
                    {credential.subjectMetadata.activityStartDate
                      ? formatUtcDate(credential.subjectMetadata.activityStartDate)
                      : "—"}
                    {" — "}
                    {credential.subjectMetadata.activityEndDate
                      ? formatUtcDate(credential.subjectMetadata.activityEndDate)
                      : "Present"}
                  </dd>
                </div>
              )}
            </dl>

            {/* Subject Results */}
            {Array.isArray(credential.subjectMetadata?.result) &&
            credential.subjectMetadata.result.length > 0 ? (
              <div className="border-t border-border pt-4" data-testid="portal-results">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted">Results</p>
                <ul className="mt-2 space-y-1.5">
                  {credential.subjectMetadata.result.map((res, idx) => (
                    <li
                      key={`${res.resultDescription ?? res.value ?? "result"}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-elevated/60 px-3 py-2 text-xs"
                    >
                      <span className="font-medium text-fg">
                        {res.value ?? res.achievedLevel ?? "Result"}
                      </span>
                      {res.status ? <Badge variant="neutral">{res.status}</Badge> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* OB 3.0 Competency Alignments (strictly https://) */}
            {Array.isArray(credential.achievementMetadata?.alignment) &&
            credential.achievementMetadata.alignment.length > 0 ? (
              <div className="border-t border-border pt-4" data-testid="portal-alignments">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Skills &amp; Competency Alignments
                </p>
                <ul className="mt-2 space-y-2">
                  {credential.achievementMetadata.alignment.map((item, idx) => {
                    const safeAlignmentHref = sanitizeExternalUrl(item.targetUrl, {
                      allowLoopbackHttp: false,
                    });
                    return (
                      <li
                        key={`${item.targetCode ?? item.targetName}-${idx}`}
                        className="rounded-lg border border-border bg-surface-elevated/60 p-3 text-xs space-y-1"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-semibold text-fg">
                            {item.targetName}
                            {item.targetCode ? ` (${item.targetCode})` : ""}
                          </span>
                          {safeAlignmentHref ? (
                            <a
                              href={safeAlignmentHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex shrink-0 items-center gap-1 font-medium text-fg underline decoration-brand decoration-2 underline-offset-2 hover:opacity-80"
                            >
                              Standard
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          ) : null}
                        </div>
                        {item.targetFramework ? (
                          <p className="text-muted">Framework: {item.targetFramework}</p>
                        ) : null}
                        {item.targetDescription ? (
                          <p className="text-muted">{item.targetDescription}</p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {/* Verified Endorsements (F027 §9.2) */}
            {Array.isArray(verification.endorsements) && verification.endorsements.length > 0 ? (
              <div
                className="border-t border-border pt-4"
                data-testid="portal-verified-endorsements"
              >
                <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Verified Endorsements ({verification.endorsements.filter((e) => e.valid).length}/
                  {verification.endorsements.length})
                </p>
                <ul className="mt-2 space-y-2">
                  {verification.endorsements.map((endorsement, idx) => (
                    <li
                      key={`${endorsement.endorsementId ?? idx}-${idx}`}
                      className="rounded-lg border border-border bg-surface-elevated/60 p-3 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-fg">
                          {endorsement.endorserName ?? endorsement.endorserDid ?? "Endorser"}
                        </span>
                        <Badge variant={endorsement.valid ? "success" : "danger"}>
                          {endorsement.valid ? "VERIFIED" : endorsement.status}
                        </Badge>
                      </div>
                      {endorsement.endorsementComment ? (
                        <p className="text-fg">&ldquo;{endorsement.endorsementComment}&rdquo;</p>
                      ) : null}
                      <p className="break-all font-mono text-[11px] text-muted">
                        Target: {endorsement.targetType}
                        {endorsement.endorserDid ? ` · ${endorsement.endorserDid}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* Issuer Identity */}
            <div className="border-t border-border pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Issued By
                </p>
                {issuer.isDomainVerified && issuer.verifiedDomain ? (
                  <span
                    data-testid="issuer-domain-verified-badge"
                    className="inline-flex items-center gap-1 rounded-full border border-success/40 bg-success/10 px-2.5 py-0.5 text-xs font-semibold text-success"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Verified Domain · {issuer.verifiedDomain}</span>
                  </span>
                ) : (
                  <Badge variant="neutral" data-testid="issuer-self-declared-badge">
                    Self-Declared Issuer
                  </Badge>
                )}
              </div>
              <div className="mt-2.5 flex items-center gap-3">
                {safeLogoUrl ? (
                  <img
                    src={safeLogoUrl}
                    alt={issuer.name}
                    className="h-9 max-w-[120px] rounded object-contain"
                  />
                ) : (
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand/10 text-brand">
                    <ShieldCheck className="h-5 w-5" aria-hidden="true" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="truncate font-semibold text-fg">{issuer.name}</p>
                  {safeWebsiteUrl ? (
                    <a
                      href={safeWebsiteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-fg underline decoration-brand decoration-2 underline-offset-2 hover:opacity-80"
                    >
                      {safeWebsiteUrl}
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  ) : null}
                </div>
              </div>
              <p className="mt-2 break-all font-mono text-[11px] text-muted">
                DID: {issuer.activeDidUri}
              </p>
            </div>

            {/* Evidence Links */}
            {Array.isArray(credential.evidence) && credential.evidence.length > 0 ? (
              <div className="border-t border-border pt-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Supporting Evidence
                </p>
                <ul className="mt-2 space-y-2">
                  {credential.evidence.map((item, idx) => {
                    const safeHref = sanitizeExternalUrl(item.id, portalUrlOptions);
                    return (
                      <li
                        key={`${item.name ?? "evidence"}-${idx}`}
                        className="rounded-lg border border-border bg-surface-elevated/60 p-3 text-sm"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-fg">
                            {item.name || `Evidence #${idx + 1}`}
                          </span>
                          {safeHref ? (
                            <a
                              href={safeHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-medium text-fg underline decoration-brand decoration-2 underline-offset-2 hover:opacity-80"
                            >
                              View
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          ) : null}
                        </div>
                        {item.narrative ? (
                          <p className="mt-1 text-xs text-muted">{item.narrative}</p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </div>
        </aside>

        {/* Actions, Share & Downloads Card (Below Verification/Metadata on mobile, left col Row 2 on desktop) */}
        <section
          aria-label="Credential actions and downloads"
          data-testid="portal-actions-section"
          className="lg:col-span-7 lg:col-start-1 lg:row-start-2 rounded-2xl border border-border bg-surface p-5 shadow-sm space-y-4 print:hidden"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            {!isSuspended && !isNotYetValid ? (
              linkedInAction && safeLinkedInUrl ? (
                <a
                  href={safeLinkedInUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="portal-share-linkedin-profile"
                  onClick={() => trackShare("linkedin_profile")}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-medium text-brand-fg transition-colors hover:bg-brand-hover"
                >
                  <Share2 className="h-4 w-4" aria-hidden="true" />
                  {linkedInAction.label}
                </a>
              ) : (
                <Button
                  variant="primary"
                  disabled
                  title="LinkedIn sharing unavailable for revoked or test credentials"
                >
                  <Share2 className="h-4 w-4" aria-hidden="true" />
                  Add to LinkedIn Profile
                </Button>
              )
            ) : null}

            <Button variant="secondary" onClick={handleCopyLink}>
              <Copy className="h-4 w-4" aria-hidden="true" />
              Copy Link
            </Button>

            <Button variant="secondary" onClick={() => setProofDrawerOpen(true)}>
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              Inspect Cryptographic Proof
            </Button>

            {!isContained ? (
              <Button
                variant="secondary"
                data-testid="portal-print-button"
                onClick={() => {
                  if (typeof window !== "undefined" && typeof window.print === "function") {
                    window.print();
                  }
                }}
              >
                <Printer className="h-4 w-4" aria-hidden="true" />
                Print
              </Button>
            ) : null}

            {showBackpackButton && safeBackpackHref ? (
              <a
                href={safeBackpackHref}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border bg-surface-elevated px-3.5 text-sm font-medium text-fg transition-colors hover:border-brand hover:text-brand"
              >
                <Bookmark className="h-4 w-4" aria-hidden="true" />
                Save to Backpack
              </a>
            ) : null}

            {appleWalletAction ? (
              <Button
                type="button"
                variant="secondary"
                data-testid="wallet-apple-button"
                onClick={() => {
                  // Authoritative server-side analytics recorded by PublicWalletController (F017 §4.4)
                  safeNavigateExternal(appleWalletAction.url, portalUrlOptions);
                }}
              >
                <svg
                  className="h-4 w-4 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="2" y="5" width="20" height="14" rx="3" />
                  <path d="M2 10h20" />
                  <path d="M6 15h4" />
                </svg>
                {appleWalletAction.label}
              </Button>
            ) : null}

            {googleWalletAction ? (
              <Button
                type="button"
                variant="secondary"
                data-testid="wallet-google-button"
                onClick={() => {
                  // Authoritative server-side analytics recorded by PublicWalletController (F017 §4.4)
                  safeOpenExternal(googleWalletAction.url, portalUrlOptions);
                }}
              >
                <svg
                  className="h-4 w-4 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="4" width="18" height="16" rx="3" />
                  <path d="M3 9h18" />
                  <circle cx="16.5" cy="14.5" r="1.5" />
                </svg>
                {googleWalletAction.label}
              </Button>
            ) : null}

            {extraActions}
          </div>

          {!isContained && (!isTest || (deliverables.hasBadge && deliverables.badgeEmbedHtml)) ? (
            <div className="border-t border-border pt-4">
              <p className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-muted">
                Share &amp; Embed
              </p>
              <div className="flex flex-wrap gap-2">
                {!isTest ? (
                  <>
                    <a
                      href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(canonicalPortalUrl)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="portal-share-linkedin-feed"
                      onClick={() => trackShare("linkedin_feed")}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                    >
                      <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Share to LinkedIn Feed
                    </a>
                    <a
                      href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(`I earned "${credential.achievementName}" from ${issuer.name}!`)}&url=${encodeURIComponent(canonicalPortalUrl)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="portal-share-x"
                      onClick={() => trackShare("x")}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      Share on X
                    </a>
                    <a
                      href={`mailto:?subject=${encodeURIComponent(`${credential.achievementName} — ${issuer.name}`)}&body=${encodeURIComponent(`View and verify my ${credential.achievementName} credential from ${issuer.name}:\n${canonicalPortalUrl}`)}`}
                      data-testid="portal-share-email"
                      onClick={() => trackShare("email")}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                    >
                      <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                      Share via Email
                    </a>
                  </>
                ) : null}

                {deliverables.hasBadge && deliverables.badgeEmbedHtml ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="copy-badge-embed-button"
                    onClick={() => setEmbedDialogOpen(true)}
                  >
                    <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy Email Signature / HTML Embed
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          {(() => {
            const hasSecondaryFormats =
              !isContained &&
              (deliverables.hasCertificate || deliverables.hasBadge || Boolean(safeJsonLdUrl));
            return (
              <div className="border-t border-border pt-4">
                <p className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-muted">
                  Downloads
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {!isSuspended &&
                    !isNotYetValid &&
                    deliverables.hasCertificate &&
                    (downloads.enabled && safeCertPdfUrl ? (
                      <a
                        href={safeCertPdfUrl}
                        download
                        onClick={() => onDownload?.("pdf")}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                      >
                        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                        PDF Certificate
                      </a>
                    ) : (
                      <Button size="sm" variant="secondary" disabled>
                        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                        PDF Certificate
                      </Button>
                    ))}

                  {!isSuspended &&
                    !isNotYetValid &&
                    deliverables.hasCertificate &&
                    (downloads.enabled && safeCertPngUrl ? (
                      <a
                        href={safeCertPngUrl}
                        download
                        onClick={() => onDownload?.("png")}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                      >
                        <FileImage className="h-3.5 w-3.5" aria-hidden="true" />
                        Certificate PNG
                      </a>
                    ) : (
                      <Button size="sm" variant="secondary" disabled>
                        <FileImage className="h-3.5 w-3.5" aria-hidden="true" />
                        Certificate PNG
                      </Button>
                    ))}

                  {!isSuspended &&
                    !isNotYetValid &&
                    deliverables.hasBadge &&
                    (downloads.enabled && safeBadgePngUrl ? (
                      <a
                        href={safeBadgePngUrl}
                        download
                        onClick={() => onDownload?.("png")}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                      >
                        <Award className="h-3.5 w-3.5" aria-hidden="true" />
                        Badge PNG
                      </a>
                    ) : (
                      <Button size="sm" variant="secondary" disabled>
                        <Award className="h-3.5 w-3.5" aria-hidden="true" />
                        Badge PNG
                      </Button>
                    ))}

                  {/* On Revoked/Suspended/Not-Yet-Valid states, surface OBv3 JSON-LD directly for immediate audit access */}
                  {isContained && safeJsonLdUrl ? (
                    <a
                      href={safeJsonLdUrl}
                      download={`credential-${credential.id}.json`}
                      onClick={trackJsonLdDownload}
                      data-testid="portal-download-jsonld"
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                    >
                      <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                      OBv3 JSON-LD
                    </a>
                  ) : null}

                  {hasSecondaryFormats ? (
                    <button
                      type="button"
                      aria-expanded={moreFormatsOpen}
                      data-testid="portal-more-formats-toggle"
                      onClick={() => setMoreFormatsOpen((prev) => !prev)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-bg px-3 text-xs font-medium text-muted transition-colors hover:border-brand hover:text-fg cursor-pointer"
                    >
                      <span>More formats</span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 transition-transform ${
                          moreFormatsOpen ? "rotate-180" : ""
                        }`}
                        aria-hidden="true"
                      />
                    </button>
                  ) : null}
                </div>

                {hasSecondaryFormats && moreFormatsOpen ? (
                  <div
                    data-testid="portal-more-formats-panel"
                    className="mt-2.5 flex flex-wrap gap-2 rounded-xl border border-border bg-bg/60 p-2.5"
                  >
                    {deliverables.hasCertificate &&
                      (downloads.enabled && safeCertSvgUrl ? (
                        <a
                          href={safeCertSvgUrl}
                          download
                          onClick={() => onDownload?.("svg")}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          Certificate SVG
                        </a>
                      ) : (
                        <Button size="sm" variant="secondary" disabled>
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          Certificate SVG
                        </Button>
                      ))}

                    {deliverables.hasBadge &&
                      (downloads.enabled && safeBadgeSvgUrl ? (
                        <a
                          href={safeBadgeSvgUrl}
                          download
                          onClick={() => onDownload?.("svg")}
                          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                        >
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          Badge SVG
                        </a>
                      ) : (
                        <Button size="sm" variant="secondary" disabled>
                          <Download className="h-3.5 w-3.5" aria-hidden="true" />
                          Badge SVG
                        </Button>
                      ))}

                    {safeJsonLdUrl ? (
                      <a
                        href={safeJsonLdUrl}
                        download={`credential-${credential.id}.json`}
                        onClick={trackJsonLdDownload}
                        data-testid="portal-download-jsonld"
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand"
                      >
                        <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                        OBv3 JSON-LD
                      </a>
                    ) : null}
                  </div>
                ) : null}

                {!isContained ? (
                  <p className="mt-2 text-[11px] text-muted">
                    Includes verifiable Open Badges 3.0 proof embedded in each file.
                  </p>
                ) : null}
              </div>
            );
          })()}
        </section>
      </div>

      {/* Platform-only PLG Acquisition CTA Card (F037 §4.4) */}
      {(() => {
        const effectiveHideBranding = Boolean(issuer.hideCredifyBranding);
        const rawMarketingBase =
          marketingUrl?.trim() || `${trimTrailingSlashes(frontendUrl || mainUrl)}/register`;
        const marketingValidation = validateMarketingUrl(rawMarketingBase, { allowLoopbackHttp });
        const safeMarketingBase =
          marketingValidation.valid && marketingValidation.normalized
            ? marketingValidation.normalized
            : null;
        const ctaHref = safeMarketingBase
          ? buildAttributionUrl(safeMarketingBase, {
              source: "portal",
              medium: "referral",
              campaign: "cta_card",
            })
          : null;
        const poweredByHref = safeMarketingBase
          ? buildAttributionUrl(safeMarketingBase, {
              source: "portal",
              medium: "referral",
              campaign: "powered_by",
            })
          : null;

        const showPlatformCtaCard =
          !portal.isCustomDomain && !effectiveHideBranding && !embed && Boolean(ctaHref);
        const showPoweredByFooter = !effectiveHideBranding && !embed && Boolean(poweredByHref);
        const showIssuerFooter =
          !embed && Boolean(issuer.portalFooterText || issuer.portalSupportEmail);

        return (
          <>
            {showPlatformCtaCard && ctaHref ? (
              <section
                aria-label="Issue verifiable credentials with Credify"
                data-testid="portal-plg-cta-card"
                className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-surface px-6 py-4 shadow-xs print:hidden"
              >
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-fg">
                    Issue verifiable credentials for your organization
                  </p>
                  <p className="text-xs text-muted">
                    Launch Open Badges 3.0 certificates and digital badges with cryptographic
                    verification in minutes.
                  </p>
                </div>
                <a
                  href={ctaHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="portal-plg-cta-link"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-brand/50 bg-surface px-4 py-2 text-xs font-semibold text-fg transition-colors hover:bg-surface-elevated"
                >
                  <span>Issue verifiable credentials for your organization</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </section>
            ) : null}

            {showIssuerFooter || showPoweredByFooter ? (
              <footer
                data-testid="portal-credential-footer"
                className="border-t border-border pt-5 text-xs text-muted"
              >
                <div className="flex flex-col items-center justify-between gap-2 sm:flex-row">
                  <div className="flex flex-wrap items-center gap-3">
                    {issuer.portalFooterText ? (
                      <span data-testid="portal-issuer-footer-text">{issuer.portalFooterText}</span>
                    ) : null}
                    {issuer.portalSupportEmail ? (
                      <a
                        href={`mailto:${issuer.portalSupportEmail}`}
                        data-testid="portal-issuer-support-email"
                        className="underline hover:text-fg transition-colors"
                      >
                        Support: {issuer.portalSupportEmail}
                      </a>
                    ) : null}
                  </div>
                  {showPoweredByFooter && poweredByHref ? (
                    <a
                      href={poweredByHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="portal-powered-by-link"
                      className="inline-flex items-center gap-1 font-medium text-muted underline-offset-4 hover:text-fg hover:underline transition-colors"
                    >
                      <ShieldCheck className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
                      <span>Verified &amp; Powered by Credify</span>
                    </a>
                  ) : null}
                </div>
              </footer>
            ) : null}
          </>
        );
      })()}

      {/* Cryptographic Proof Drawer */}
      <Dialog
        open={proofDrawerOpen}
        onClose={() => setProofDrawerOpen(false)}
        title="Cryptographic Proof & OBv3 Verification"
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-elevated p-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Badge
                  variant={
                    verification.status === "VALID"
                      ? "success"
                      : verification.status === "EXPIRED" ||
                          verification.status === "SUSPENDED" ||
                          verification.status === "NOT_YET_VALID"
                        ? "warning"
                        : "danger"
                  }
                >
                  {verification.status}
                </Badge>
                <span className="text-xs text-muted">
                  {verification.standardType ?? credential.standardType}
                </span>
              </div>
              <p className="break-all font-mono text-xs text-muted">
                Issuer DID: {verification.issuerDid ?? issuer.activeDidUri}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="primary"
                loading={reVerifying}
                onClick={handleLiveReverify}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Re-verify Live
              </Button>
              <Link
                href={`/verify?id=${encodeURIComponent(credential.id)}`}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface px-3 text-xs font-medium text-fg hover:border-brand hover:text-brand"
              >
                Open Verifier
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </Link>
            </div>
          </div>

          {/* 4-Step Verification Story mapped strictly to live verification.checks (F045 AC-5) */}
          {(() => {
            const checks = verification.checks ?? [];
            const matchChecks = (names: string[]) =>
              checks.filter((c) => {
                const lower = c.name.toLowerCase();
                return names.some((n) => lower === n || lower.includes(n));
              });

            const issuerChecks = matchChecks([
              "issuer_did",
              "verification_method_status",
              "verification_method_controller",
              "verification_method",
              "did",
            ]);
            const issuerDidPassed =
              verification.status !== "UNTRUSTED_ISSUER" &&
              (issuerChecks.length === 0 || issuerChecks.every((c) => c.passed));

            const sigChecks = matchChecks([
              "proof_signature",
              "proof_presence",
              "proof_structure",
              "proof_purpose",
              "public_key_decode",
              "canonicalization",
              "jwt_structure",
              "jwt_header",
              "jwt_claims",
              "jwt_claim_consistency",
              "jwt_key_reference",
              "signature",
            ]);
            const explicitSigChecks = matchChecks([
              "proof_signature",
              "signature",
              "jwt_signature",
            ]);
            const sigBlockedByUntrustedIssuer =
              verification.status === "UNTRUSTED_ISSUER" && explicitSigChecks.length === 0;
            const sigPassed =
              !sigBlockedByUntrustedIssuer &&
              verification.status !== "INVALID_SIGNATURE" &&
              verification.status !== "MALFORMED" &&
              (sigChecks.length > 0
                ? sigChecks.every((c) => c.passed)
                : verification.status !== "UNTRUSTED_ISSUER");

            const statusChecks = matchChecks([
              "revocation_status",
              "suspension_status",
              "bitstring status list",
            ]);
            const statusPassed =
              statusChecks.length > 0
                ? statusChecks.every((c) => c.passed)
                : !isRevoked && !isSuspended;

            const validityChecks = matchChecks(["validity_window", "schema_validation"]);
            const validityPassed =
              validityChecks.length > 0
                ? validityChecks.every((c) => c.passed)
                : !isExpired && !isNotYetValid;

            const storySteps: Array<{
              id: string;
              title: string;
              statusLabel: string;
              tone: "pass" | "neutral" | "warn" | "fail";
              detail: string;
            }> = [
              {
                id: "signature",
                title: "1. Cryptographic Signature",
                statusLabel: sigPassed
                  ? "Verified"
                  : sigBlockedByUntrustedIssuer
                    ? "Not Verified"
                    : "Failed",
                tone: sigPassed ? "pass" : "fail",
                detail: sigBlockedByUntrustedIssuer
                  ? "Cryptographic signature verification could not complete because the issuer's signing key failed verification."
                  : sigChecks.find((c) => !c.passed)?.detail ||
                    explicitSigChecks[0]?.detail ||
                    sigChecks[0]?.detail ||
                    (sigPassed
                      ? "Digital signature matches the issuer's published public key and has not been tampered with."
                      : "The cryptographic signature could not be verified."),
              },
              {
                id: "issuer-domain",
                title: "2. Issuer Identity & Domain Ownership",
                statusLabel: !issuerDidPassed
                  ? "Untrusted"
                  : issuer.isDomainVerified
                    ? `Verified Domain${issuer.verifiedDomain ? ` · ${issuer.verifiedDomain}` : ""}`
                    : "Verified DID (Self-Declared Domain)",
                tone: !issuerDidPassed ? "fail" : issuer.isDomainVerified ? "pass" : "neutral",
                detail: !issuerDidPassed
                  ? issuerChecks.find((c) => !c.passed)?.detail ||
                    "Issuer DID key could not be resolved or is revoked."
                  : issuer.isDomainVerified
                    ? `Issuer identity (${verification.issuerDid ?? issuer.activeDidUri}) and DNS domain ownership are verified.`
                    : `Issuer DID (${verification.issuerDid ?? issuer.activeDidUri}) resolved and verified cleanly; custom domain DNS verification is self-declared.`,
              },
              {
                id: "status-list",
                title: "3. W3C Bitstring Status List",
                statusLabel: isRevoked
                  ? "Revoked"
                  : isSuspended
                    ? "Suspended"
                    : statusPassed
                      ? "Active & Unrevoked"
                      : "Flagged",
                tone: isRevoked ? "fail" : isSuspended ? "warn" : statusPassed ? "pass" : "fail",
                detail:
                  statusChecks.find((c) => !c.passed)?.detail ||
                  statusChecks[0]?.detail ||
                  (isRevoked
                    ? "Credential is marked revoked in the issuer's W3C Bitstring Status List."
                    : isSuspended
                      ? "Credential is currently suspended in the issuer's W3C Bitstring Status List."
                      : "Checked live against the issuer's W3C Bitstring Status List with no revocation or suspension."),
              },
              {
                id: "validity-schema",
                title: "4. Validity Window & OB 3.0 Schema",
                statusLabel: isExpired
                  ? "Expired"
                  : isNotYetValid
                    ? "Not Yet Valid"
                    : validityPassed
                      ? "Valid & Conformant"
                      : "Issue Detected",
                tone: isExpired || isNotYetValid ? "warn" : validityPassed ? "pass" : "fail",
                detail:
                  validityChecks.find((c) => !c.passed)?.detail ||
                  validityChecks[0]?.detail ||
                  (isExpired
                    ? `Validity period ended on ${formatUtcDate(credential.expiresAt)}.`
                    : isNotYetValid
                      ? `Scheduled to activate on ${formatUtcDateTime(credential.validFrom)}.`
                      : "Credential timestamps and Open Badges 3.0 structure are valid."),
              },
            ];

            return (
              <ol
                data-testid="portal-verification-story"
                className="space-y-2.5"
                aria-label="4-step credential verification summary"
              >
                {storySteps.map((step, index) => {
                  const revealed = index < storyRevealCount;
                  const badgeVariant =
                    step.tone === "pass"
                      ? "success"
                      : step.tone === "neutral"
                        ? "neutral"
                        : step.tone === "warn"
                          ? "warning"
                          : "danger";
                  return (
                    <li
                      key={step.id}
                      data-testid={`verification-story-step-${step.id}`}
                      className={`flex items-start gap-3 rounded-xl border border-border bg-surface p-3.5 text-sm transition-opacity motion-reduce:transition-none ${
                        revealed ? "opacity-100" : "opacity-40"
                      }`}
                    >
                      {step.tone === "pass" ? (
                        <CheckCircle2
                          className="mt-0.5 h-4 w-4 shrink-0 text-success"
                          aria-hidden="true"
                        />
                      ) : step.tone === "neutral" ? (
                        <ShieldCheck
                          className="mt-0.5 h-4 w-4 shrink-0 text-brand"
                          aria-hidden="true"
                        />
                      ) : step.tone === "warn" ? (
                        <AlertTriangle
                          className="mt-0.5 h-4 w-4 shrink-0 text-warning"
                          aria-hidden="true"
                        />
                      ) : (
                        <XCircle
                          className="mt-0.5 h-4 w-4 shrink-0 text-danger"
                          aria-hidden="true"
                        />
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-fg">{step.title}</span>
                          <Badge variant={badgeVariant}>{step.statusLabel}</Badge>
                        </div>
                        <p className="text-xs leading-relaxed text-muted">{step.detail}</p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            );
          })()}

          {/* Collapsible Technical Verification Checks & Signed JSON-LD */}
          <details
            data-testid="proof-technical-details"
            className="rounded-xl border border-border bg-surface-elevated/40 p-4"
          >
            <summary className="cursor-pointer select-none text-xs font-semibold uppercase tracking-wider text-fg">
              Technical Verification Checks ({verification.checks.length}) &amp; Signed OB 3.0
              JSON-LD
            </summary>

            <div className="mt-4 space-y-5">
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  Verification Checks
                </h3>
                <ul className="space-y-2">
                  {verification.checks.map((chk, idx) => (
                    <li
                      key={`${chk.name}-${idx}`}
                      className="flex items-start gap-2.5 rounded-lg border border-border bg-surface p-3 text-sm"
                    >
                      {chk.passed ? (
                        <CheckCircle2
                          className="mt-0.5 h-4 w-4 shrink-0 text-success"
                          aria-hidden="true"
                        />
                      ) : (
                        <XCircle
                          className="mt-0.5 h-4 w-4 shrink-0 text-danger"
                          aria-hidden="true"
                        />
                      )}
                      <div className="min-w-0">
                        <p className="font-medium text-fg">{chk.name}</p>
                        <p className="text-xs text-muted">{chk.detail}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                    Signed Open Badges 3.0 JSON-LD
                  </h3>
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="secondary" onClick={handleCopyJsonLd}>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      Copy JSON-LD
                    </Button>
                    {safeJsonLdUrl ? (
                      <a
                        href={safeJsonLdUrl}
                        download={`credential-${credential.id}.json`}
                        onClick={trackJsonLdDownload}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-medium text-fg hover:border-brand hover:text-brand"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        Download .json
                      </a>
                    ) : null}
                  </div>
                </div>
                <pre className="max-h-72 overflow-auto rounded-xl border border-border bg-bg p-3.5 font-mono text-xs text-fg">
                  {JSON.stringify(credential.signedPayloadJson, null, 2)}
                </pre>
              </div>
            </div>
          </details>
        </div>
      </Dialog>

      {/* Email Signature / HTML Embed Dialog */}
      <Dialog
        open={embedDialogOpen}
        onClose={() => setEmbedDialogOpen(false)}
        title="Email Signature & HTML Badge Embed"
        description="Copy as a rich badge for Gmail, Outlook, or Apple Mail, or paste the HTML snippet into your website or portfolio."
      >
        <div className="space-y-4">
          {deliverables.badgeEmbedHtml ? (
            <>
              {safeBadgePreviewUrl ? (
                <div
                  data-testid="embed-visual-preview"
                  className="flex flex-col items-center gap-2 rounded-xl border border-border bg-surface-elevated/50 p-4 text-center"
                >
                  <img
                    src={safeBadgePreviewUrl}
                    alt={`${credential.achievementName} badge preview`}
                    className="h-24 w-24 object-contain"
                  />
                  <div className="space-y-0.5">
                    <p className="text-sm font-semibold text-fg">{credential.achievementName}</p>
                    <p className="text-xs text-muted">Verified by {issuer.name}</p>
                  </div>
                </div>
              ) : null}
              <pre className="max-h-56 overflow-auto rounded-xl border border-border bg-bg p-3.5 font-mono text-xs text-fg whitespace-pre-wrap break-all">
                {deliverables.badgeEmbedHtml}
              </pre>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setEmbedDialogOpen(false)}>
                  Close
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  data-testid="copy-raw-badge-html-button"
                  onClick={handleCopyBadgeEmbed}
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy Embed HTML
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  data-testid="copy-rich-badge-button"
                  onClick={handleCopyRichBadgeEmbed}
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy Rich Badge
                </Button>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted">
              No digital badge embed snippet is available for this credential.
            </p>
          )}
        </div>
      </Dialog>
    </div>
  );
}
