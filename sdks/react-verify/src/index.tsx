import { useEffect, useMemo, useState } from "react";

export type VerificationStatus =
  | "VALID"
  | "REVOKED"
  | "SUSPENDED"
  | "EXPIRED"
  | "NOT_YET_VALID"
  | "RECIPIENT_MISMATCH"
  | "INVALID_SIGNATURE"
  | "UNTRUSTED_ISSUER"
  | "MALFORMED";

export interface VerificationCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface EndorsementVerificationSummary {
  targetType: "credential" | "achievement" | "issuer" | "creator";
  targetId: string;
  endorsementId: string | null;
  endorserDid: string | null;
  endorserName: string | null;
  endorsementComment: string | null;
  proofFormat: string | null;
  valid: boolean;
  status: VerificationStatus;
  issuedAt: string | null;
  expiresAt: string | null;
  checks: VerificationCheck[];
}

export interface SelectiveDisclosureVerificationSummary {
  isBaseProof: boolean;
  isDerivedProof: boolean;
  mandatoryPointersCount?: number;
  revealedStatementCount?: number;
}

export interface VerifiedCredentialData {
  valid: boolean;
  status: VerificationStatus;
  credentialId: string | null;
  publicCode?: string | null;
  issuerDid: string | null;
  issuerName: string | null;
  issuerLogoUrl: string | null;
  subjectName: string | null;
  achievementName: string | null;
  achievementDescription: string | null;
  issuedAt: string | null;
  awardedAt?: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  suspendedAt?: string | null;
  suspensionReason?: string | null;
  statusMessage?: string | null;
  refreshed?: boolean;
  originalValidFrom?: string | null;
  recipientVerified?: boolean | null;
  proofFormat?: string | null;
  cryptosuite?: string | null;
  selectiveDisclosure?: SelectiveDisclosureVerificationSummary | null;
  credentialType?: "AchievementCredential" | "EndorsementCredential" | null;
  endorsedTargetId?: string | null;
  endorsementComment?: string | null;
  endorsements?: EndorsementVerificationSummary[];
  portalUrl: string | null;
  checks: VerificationCheck[];
}

export type VerifierState =
  | { state: "idle"; data: null; error: null }
  | { state: "loading"; data: null; error: null }
  | { state: "verified"; data: VerifiedCredentialData; error: null }
  | { state: "error"; data: null; error: string };

export interface CredentialVerifierProps {
  credentialId?: string;
  credentialJson?: Record<string, unknown> | string;
  recipientIdentifier?: string;
  recipientIdentifierType?: string;
  skipRefresh?: boolean;
  apiBaseUrl?: string;
  didWebDomain?: string;
  theme?: "light" | "dark" | "auto";
  compact?: boolean;
  showProofDetails?: boolean;
  onVerified?: (result: VerifierState) => void;
}

export interface UseCredentialVerificationInput {
  credentialId?: string;
  credentialJson?: Record<string, unknown> | string;
  recipientIdentifier?: string;
  recipientIdentifierType?: string;
  skipRefresh?: boolean;
  apiBaseUrl?: string;
  didWebDomain?: string;
}

export interface Ed25519PublicJwk {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  [key: string]: unknown;
}

const DEFAULT_API_BASE = "/api";

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function sanitizeHrefOrAssetUrl(
  rawUrl: string | null | undefined,
  apiBaseUrl = DEFAULT_API_BASE,
): string | null {
  if (!rawUrl || typeof rawUrl !== "string" || hasAsciiControlChar(rawUrl)) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.includes("\\")) {
      return null;
    }
    const baseTrimmed = apiBaseUrl.trim();
    if (baseTrimmed.startsWith("/") && !baseTrimmed.startsWith("//")) {
      return trimmed;
    }
    try {
      const parsedBase = new URL(baseTrimmed);
      if (
        parsedBase.protocol === "https:" ||
        (parsedBase.protocol === "http:" &&
          (parsedBase.hostname === "localhost" || parsedBase.hostname === "127.0.0.1"))
      ) {
        return `${parsedBase.origin}${trimmed}`;
      }
      return null;
    } catch {
      return null;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return parsed.toString();
    }
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export function normalizeDidWebDomain(rawDomain: string): string {
  const withoutScheme = rawDomain.trim().replace(/^https?:\/\//i, "");
  const slashIdx = withoutScheme.indexOf("/");
  const stripped = (
    slashIdx === -1 ? withoutScheme : withoutScheme.slice(0, slashIdx)
  ).toLowerCase();
  return encodeURIComponent(stripped);
}

export function matchesDidWebDomain(
  issuerDid: string | null | undefined,
  didWebDomain: string | undefined,
): boolean {
  if (!didWebDomain || !didWebDomain.trim()) {
    return true;
  }
  if (!issuerDid || typeof issuerDid !== "string") {
    return false;
  }
  const normalizedDid = issuerDid.trim().toLowerCase();
  const encodedAuthority = normalizeDidWebDomain(didWebDomain).toLowerCase();
  if (!encodedAuthority) {
    return false;
  }
  const exactRoot = `did:web:${encodedAuthority}`;
  if (normalizedDid === exactRoot) {
    return true;
  }
  const orgPrefix = `${exactRoot}:orgs:`;
  if (normalizedDid.startsWith(orgPrefix)) {
    const slugPart = normalizedDid.slice(orgPrefix.length);
    return slugPart.length > 0 && !slugPart.includes("/") && !/\s/.test(slugPart);
  }
  return false;
}

export async function verifyEd25519JwkSignatureWebCrypto(input: {
  messageBytes: Uint8Array;
  signatureBytes: Uint8Array;
  publicKeyJwk: Ed25519PublicJwk;
}): Promise<boolean> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto subtle API is unavailable in this environment.");
  }
  const key = await subtle.importKey("jwk", input.publicKeyJwk, { name: "Ed25519" }, false, [
    "verify",
  ]);
  const messageCopy = new Uint8Array(input.messageBytes);
  const sigCopy = new Uint8Array(input.signatureBytes);
  return subtle.verify("Ed25519", key, sigCopy, messageCopy);
}

function applyDidWebPinning(
  data: VerifiedCredentialData,
  didWebDomain?: string,
): VerifiedCredentialData {
  if (!didWebDomain || !didWebDomain.trim()) {
    return data;
  }
  const trusted = matchesDidWebDomain(data.issuerDid, didWebDomain);
  if (trusted) {
    return {
      ...data,
      checks: [
        ...data.checks,
        {
          name: "issuer_domain_pinning",
          passed: true,
          detail: `Issuer DID matches expected domain "${didWebDomain}".`,
        },
      ],
    };
  }
  return {
    ...data,
    valid: false,
    status: "UNTRUSTED_ISSUER",
    checks: [
      ...data.checks,
      {
        name: "issuer_domain_pinning",
        passed: false,
        detail: `Issuer DID "${data.issuerDid ?? "(missing)"}" does not match expected domain "${didWebDomain}".`,
      },
    ],
  };
}

interface RawVerifyApiResponse {
  valid?: boolean;
  status?: VerificationStatus;
  issuerDid?: string | null;
  subjectName?: string | null;
  achievementName?: string | null;
  issuedAt?: string | null;
  awardedAt?: string | null;
  expiresAt?: string | null;
  revokedAt?: string | null;
  revocationReason?: string | null;
  suspendedAt?: string | null;
  suspensionReason?: string | null;
  statusMessage?: string | null;
  refreshed?: boolean;
  originalValidFrom?: string | null;
  recipientVerified?: boolean | null;
  proofFormat?: string | null;
  cryptosuite?: string | null;
  selectiveDisclosure?: SelectiveDisclosureVerificationSummary | null;
  credentialType?: "AchievementCredential" | "EndorsementCredential" | null;
  endorsedTargetId?: string | null;
  endorsementComment?: string | null;
  endorsements?: EndorsementVerificationSummary[];
  checks?: VerificationCheck[];
}

export function useCredentialVerification({
  credentialId,
  credentialJson,
  recipientIdentifier,
  recipientIdentifierType,
  skipRefresh,
  apiBaseUrl = DEFAULT_API_BASE,
  didWebDomain,
}: UseCredentialVerificationInput): VerifierState {
  const normalizedBase = useMemo(() => trimTrailingSlashes(apiBaseUrl), [apiBaseUrl]);
  const serializedInput = useMemo(() => {
    if (typeof credentialJson === "string") {
      const trimmed = credentialJson.trim();
      return trimmed.length > 0 ? { kind: "raw" as const, value: trimmed } : null;
    }
    return credentialJson ? { kind: "json" as const, value: JSON.stringify(credentialJson) } : null;
  }, [credentialJson]);

  const trimmedRecipient = recipientIdentifier?.trim() || "";
  const trimmedRecipientType = recipientIdentifierType?.trim() || "";

  const [state, setState] = useState<VerifierState>(() =>
    credentialId || serializedInput
      ? { state: "loading", data: null, error: null }
      : { state: "idle", data: null, error: null },
  );

  useEffect(() => {
    if (!credentialId && !serializedInput) {
      setState({ state: "idle", data: null, error: null });
      return;
    }

    const controller = new AbortController();
    setState({ state: "loading", data: null, error: null });

    const run = async () => {
      try {
        const needsPostVerifyForId = Boolean(
          credentialId && (trimmedRecipient.length > 0 || skipRefresh === true),
        );

        if (credentialId && !needsPostVerifyForId) {
          const url = `${normalizedBase}/public/portal/credentials/${encodeURIComponent(credentialId)}`;
          const res = await fetch(url, {
            method: "GET",
            headers: { Accept: "application/json" },
            signal: controller.signal,
          });
          if (!res.ok) {
            throw new Error(`Verification lookup failed (HTTP ${res.status}).`);
          }
          const body = (await res.json()) as {
            credential?: {
              id?: string;
              publicCode?: string | null;
              recipientName?: string;
              achievementName?: string;
              achievementDescription?: string;
              issuedAt?: string;
              expiresAt?: string | null;
              revokedAt?: string | null;
              revocationReason?: string | null;
              suspendedAt?: string | null;
              suspensionReason?: string | null;
              portalUrl?: string | null;
            };
            issuer?: {
              name?: string | null;
              logoUrl?: string | null;
              activeDidUri?: string | null;
            };
            verification?: RawVerifyApiResponse;
            canonicalPortalUrl?: string | null;
          };

          const v = body.verification;
          const c = body.credential;
          const normalized: VerifiedCredentialData = {
            valid: Boolean(v?.valid),
            status: v?.status ?? "MALFORMED",
            credentialId: c?.id ?? credentialId,
            publicCode: c?.publicCode ?? null,
            issuerDid: v?.issuerDid ?? body.issuer?.activeDidUri ?? null,
            issuerName: body.issuer?.name ?? null,
            issuerLogoUrl: sanitizeHrefOrAssetUrl(body.issuer?.logoUrl, normalizedBase),
            subjectName: v?.subjectName ?? c?.recipientName ?? null,
            achievementName: v?.achievementName ?? c?.achievementName ?? null,
            achievementDescription: c?.achievementDescription ?? null,
            issuedAt: v?.issuedAt ?? c?.issuedAt ?? null,
            awardedAt: v?.awardedAt ?? null,
            expiresAt: v?.expiresAt ?? c?.expiresAt ?? null,
            revokedAt: v?.revokedAt ?? c?.revokedAt ?? null,
            revocationReason: v?.revocationReason ?? c?.revocationReason ?? null,
            suspendedAt: v?.suspendedAt ?? c?.suspendedAt ?? null,
            suspensionReason: v?.suspensionReason ?? c?.suspensionReason ?? null,
            statusMessage: v?.statusMessage ?? null,
            refreshed: v?.refreshed ?? false,
            originalValidFrom: v?.originalValidFrom ?? null,
            recipientVerified: v?.recipientVerified ?? null,
            proofFormat: v?.proofFormat ?? null,
            cryptosuite: v?.cryptosuite ?? null,
            selectiveDisclosure: v?.selectiveDisclosure ?? null,
            credentialType: v?.credentialType ?? null,
            endorsedTargetId: v?.endorsedTargetId ?? null,
            endorsementComment: v?.endorsementComment ?? null,
            endorsements: Array.isArray(v?.endorsements) ? v.endorsements : undefined,
            portalUrl: sanitizeHrefOrAssetUrl(
              body.canonicalPortalUrl ?? c?.portalUrl,
              normalizedBase,
            ),
            checks: Array.isArray(v?.checks) ? v.checks : [],
          };
          setState({
            state: "verified",
            data: applyDidWebPinning(normalized, didWebDomain),
            error: null,
          });
          return;
        }

        let payloadToVerify: Record<string, unknown> | string;
        let resolvedCredId: string | null = credentialId ?? null;

        if (credentialId) {
          const rawRes = await fetch(
            `${normalizedBase}/public/credentials/${encodeURIComponent(credentialId)}`,
            {
              method: "GET",
              headers: { Accept: "application/vc+ld+json, application/json" },
              signal: controller.signal,
            },
          );
          if (!rawRes.ok) {
            throw new Error(`Verification lookup failed (HTTP ${rawRes.status}).`);
          }
          const rawJson = (await rawRes.json()) as Record<string, unknown>;
          const maybeEnvelope = rawJson.credential as
            { signedPayloadJson?: Record<string, unknown> } | undefined;
          payloadToVerify =
            maybeEnvelope && typeof maybeEnvelope === "object" && maybeEnvelope.signedPayloadJson
              ? maybeEnvelope.signedPayloadJson
              : rawJson;
        } else if (serializedInput!.kind === "raw") {
          payloadToVerify = serializedInput!.value;
        } else {
          const parsedObj = JSON.parse(serializedInput!.value) as Record<string, unknown>;
          payloadToVerify = parsedObj;
          if (typeof parsedObj.id === "string") {
            resolvedCredId = parsedObj.id;
          }
        }

        const res = await fetch(`${normalizedBase}/verify`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            credential: payloadToVerify,
            ...(skipRefresh !== undefined ? { skipRefresh } : {}),
            ...(trimmedRecipient ? { recipientIdentifier: trimmedRecipient } : {}),
            ...(trimmedRecipientType ? { recipientIdentifierType: trimmedRecipientType } : {}),
          }),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`Credential verification failed (HTTP ${res.status}).`);
        }
        const v = (await res.json()) as RawVerifyApiResponse;
        const normalized: VerifiedCredentialData = {
          valid: Boolean(v.valid),
          status: v.status ?? "MALFORMED",
          credentialId: resolvedCredId,
          issuerDid: v.issuerDid ?? null,
          issuerName: null,
          issuerLogoUrl: null,
          subjectName: v.subjectName ?? null,
          achievementName: v.achievementName ?? null,
          achievementDescription: null,
          issuedAt: v.issuedAt ?? null,
          awardedAt: v.awardedAt ?? null,
          expiresAt: v.expiresAt ?? null,
          revokedAt: v.revokedAt ?? null,
          revocationReason: v.revocationReason ?? null,
          suspendedAt: v.suspendedAt ?? null,
          suspensionReason: v.suspensionReason ?? null,
          statusMessage: v.statusMessage ?? null,
          refreshed: v.refreshed ?? false,
          originalValidFrom: v.originalValidFrom ?? null,
          recipientVerified: v.recipientVerified ?? null,
          proofFormat: v.proofFormat ?? null,
          cryptosuite: v.cryptosuite ?? null,
          selectiveDisclosure: v.selectiveDisclosure ?? null,
          credentialType: v.credentialType ?? null,
          endorsedTargetId: v.endorsedTargetId ?? null,
          endorsementComment: v.endorsementComment ?? null,
          endorsements: Array.isArray(v.endorsements) ? v.endorsements : undefined,
          portalUrl: null,
          checks: Array.isArray(v.checks) ? v.checks : [],
        };
        setState({
          state: "verified",
          data: applyDidWebPinning(normalized, didWebDomain),
          error: null,
        });
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }
        setState({
          state: "error",
          data: null,
          error: err instanceof Error ? err.message : "Unable to verify credential.",
        });
      }
    };

    void run();
    return () => controller.abort();
  }, [
    credentialId,
    serializedInput,
    trimmedRecipient,
    trimmedRecipientType,
    skipRefresh,
    normalizedBase,
    didWebDomain,
  ]);

  return state;
}

const STATUS_BADGE_STYLES: Record<VerificationStatus, { bg: string; fg: string; label: string }> = {
  VALID: { bg: "#064e3b", fg: "#6ee7b7", label: "VALID" },
  REVOKED: { bg: "#7f1d1d", fg: "#fca5a5", label: "REVOKED" },
  SUSPENDED: { bg: "#78350f", fg: "#fcd34d", label: "SUSPENDED" },
  EXPIRED: { bg: "#78350f", fg: "#fcd34d", label: "EXPIRED" },
  NOT_YET_VALID: { bg: "#78350f", fg: "#fcd34d", label: "NOT YET VALID" },
  RECIPIENT_MISMATCH: { bg: "#7f1d1d", fg: "#fca5a5", label: "RECIPIENT MISMATCH" },
  INVALID_SIGNATURE: { bg: "#7f1d1d", fg: "#fca5a5", label: "INVALID SIGNATURE" },
  UNTRUSTED_ISSUER: { bg: "#7c2d12", fg: "#fdba74", label: "UNTRUSTED ISSUER" },
  MALFORMED: { bg: "#3f3f46", fg: "#e4e4e7", label: "MALFORMED" },
};

const FALLBACK_STATUS_BADGE_STYLE = { bg: "#3f3f46", fg: "#e4e4e7", label: "UNKNOWN" };

function resolveStatusBadgeStyle(status: string): { bg: string; fg: string; label: string } {
  if (Object.prototype.hasOwnProperty.call(STATUS_BADGE_STYLES, status)) {
    return STATUS_BADGE_STYLES[status as VerificationStatus];
  }
  const safeLabel =
    typeof status === "string" && status.trim().length > 0
      ? status.trim().replace(/_/g, " ")
      : FALLBACK_STATUS_BADGE_STYLE.label;
  return {
    bg: FALLBACK_STATUS_BADGE_STYLE.bg,
    fg: FALLBACK_STATUS_BADGE_STYLE.fg,
    label: safeLabel,
  };
}

function formatIsoDate(value: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toISOString().slice(0, 10);
}

export function CredentialVerifier({
  credentialId,
  credentialJson,
  recipientIdentifier,
  recipientIdentifierType,
  skipRefresh,
  apiBaseUrl = DEFAULT_API_BASE,
  didWebDomain,
  theme = "dark",
  compact = false,
  showProofDetails = true,
  onVerified,
}: CredentialVerifierProps) {
  const result = useCredentialVerification({
    credentialId,
    credentialJson,
    recipientIdentifier,
    recipientIdentifierType,
    skipRefresh,
    apiBaseUrl,
    didWebDomain,
  });
  const [proofOpen, setProofOpen] = useState(false);
  const [prefersLight, setPrefersLight] = useState(false);

  useEffect(() => {
    if (
      theme !== "auto" ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      setPrefersLight(false);
      return;
    }
    const mql = window.matchMedia("(prefers-color-scheme: light)");
    setPrefersLight(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setPrefersLight(event.matches);
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    if (typeof mql.addListener === "function") {
      mql.addListener(onChange);
      return () => mql.removeListener(onChange);
    }
    return undefined;
  }, [theme]);

  useEffect(() => {
    if (onVerified && (result.state === "verified" || result.state === "error")) {
      onVerified(result);
    }
  }, [result, onVerified]);

  const isLight = theme === "light" || (theme === "auto" && prefersLight);
  const surfaceBg = isLight ? "#ffffff" : "#0f172a";
  const textColor = isLight ? "#0f172a" : "#f8fafc";
  const mutedColor = isLight ? "#475569" : "#94a3b8";
  const borderColor = isLight ? "#e2e8f0" : "#1e293b";
  const statusBadge =
    result.state === "verified" ? resolveStatusBadgeStyle(result.data.status) : null;

  return (
    <section
      role="region"
      aria-label="Credential Verification"
      aria-live="polite"
      data-credify-verifier={credentialId ?? "inline-json"}
      data-domain={didWebDomain}
      data-theme={theme}
      style={{
        fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        background: surfaceBg,
        color: textColor,
        border: `1px solid ${borderColor}`,
        borderRadius: "12px",
        padding: compact ? "12px 14px" : "18px 20px",
        maxWidth: "560px",
        boxSizing: "border-box",
      }}
    >
      {result.state === "idle" ? (
        <p style={{ margin: 0, fontSize: "13px", color: mutedColor }}>
          Provide a credentialId or credentialJson to verify.
        </p>
      ) : null}

      {result.state === "loading" ? (
        <p style={{ margin: 0, fontSize: "13px", color: mutedColor }}>
          Verifying cryptographic proof...
        </p>
      ) : null}

      {result.state === "error" ? (
        <div role="alert" style={{ color: "#f87171", fontSize: "13px" }}>
          {result.error}
        </div>
      ) : null}

      {result.state === "verified" && statusBadge ? (
        <div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
              flexWrap: "wrap",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <span
                data-credify-status={result.data.status}
                style={{
                  display: "inline-block",
                  padding: "3px 10px",
                  borderRadius: "9999px",
                  fontSize: "11px",
                  fontWeight: 700,
                  letterSpacing: "0.04em",
                  backgroundColor: statusBadge.bg,
                  color: statusBadge.fg,
                }}
              >
                {statusBadge.label}
              </span>
              {result.data.selectiveDisclosure?.isDerivedProof ? (
                <span
                  data-credify-selective-disclosure="derived"
                  style={{
                    display: "inline-block",
                    padding: "3px 9px",
                    borderRadius: "9999px",
                    fontSize: "11px",
                    fontWeight: 600,
                    backgroundColor: isLight ? "#eef2ff" : "#1e1b4b",
                    color: isLight ? "#3730a3" : "#c7d2fe",
                  }}
                >
                  Selective Disclosure
                </span>
              ) : null}
            </div>
            {result.data.issuerLogoUrl ? (
              <img
                src={result.data.issuerLogoUrl}
                alt={result.data.issuerName ?? "Issuer logo"}
                style={{ maxHeight: "26px", maxWidth: "120px", objectFit: "contain" }}
              />
            ) : null}
          </div>

          <h3
            style={{
              margin: compact ? "8px 0 4px" : "12px 0 4px",
              fontSize: compact ? "15px" : "18px",
              fontWeight: 700,
              lineHeight: 1.3,
            }}
          >
            {result.data.achievementName ?? "Digital Credential"}
          </h3>

          {result.data.credentialType === "EndorsementCredential" ? (
            <div
              style={{
                margin: "6px 0 8px",
                fontSize: "12px",
                color: mutedColor,
                display: "grid",
                gap: "3px",
              }}
            >
              <strong style={{ color: textColor }}>Endorsement Credential</strong>
              {result.data.endorsedTargetId ? (
                <span style={{ wordBreak: "break-all" }}>
                  Endorses: {result.data.endorsedTargetId}
                </span>
              ) : null}
              {result.data.endorsementComment ? (
                <span>&ldquo;{result.data.endorsementComment}&rdquo;</span>
              ) : null}
            </div>
          ) : result.data.subjectName ? (
            <p style={{ margin: "0 0 6px", fontSize: "14px" }}>
              Awarded to <strong>{result.data.subjectName}</strong>
            </p>
          ) : null}

          <div style={{ fontSize: "12px", color: mutedColor, display: "grid", gap: "3px" }}>
            {result.data.issuerName ? <span>Issuer: {result.data.issuerName}</span> : null}
            {result.data.issuerDid ? (
              <span style={{ wordBreak: "break-all" }}>DID: {result.data.issuerDid}</span>
            ) : null}
            {result.data.issuedAt ? (
              <span>Issued: {formatIsoDate(result.data.issuedAt)}</span>
            ) : null}
            {result.data.expiresAt ? (
              <span>Expires: {formatIsoDate(result.data.expiresAt)}</span>
            ) : null}
            {result.data.refreshed ? <span>Refreshed to latest issuer revision</span> : null}
            {result.data.statusMessage ? <span>Status: {result.data.statusMessage}</span> : null}
          </div>

          {Array.isArray(result.data.endorsements) && result.data.endorsements.length > 0 ? (
            <div
              data-credify-endorsements={result.data.endorsements.length}
              style={{
                marginTop: "10px",
                padding: "8px 10px",
                borderRadius: "8px",
                border: `1px solid ${borderColor}`,
                fontSize: "12px",
              }}
            >
              <strong>
                Endorsements ({result.data.endorsements.filter((e) => e.valid).length}/
                {result.data.endorsements.length} verified)
              </strong>
              <ul style={{ margin: "6px 0 0", padding: "0 0 0 16px", color: mutedColor }}>
                {result.data.endorsements.map((e, idx) => (
                  <li key={`${e.endorsementId ?? idx}-${idx}`} style={{ marginBottom: "3px" }}>
                    <strong style={{ color: e.valid ? "#10b981" : "#f87171" }}>
                      {e.valid ? "VERIFIED" : e.status}
                    </strong>{" "}
                    {e.endorserName ?? e.endorserDid ?? "Endorser"} ({e.targetType})
                    {e.endorsementComment ? ` — ${e.endorsementComment}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {result.data.status === "REVOKED" ? (
            <div
              role="status"
              style={{
                marginTop: "10px",
                padding: "8px 10px",
                borderRadius: "8px",
                backgroundColor: isLight ? "#fef2f2" : "#450a0a",
                color: isLight ? "#991b1b" : "#fecaca",
                fontSize: "12px",
              }}
            >
              <strong>Credential Revoked</strong>
              {result.data.revokedAt ? ` on ${formatIsoDate(result.data.revokedAt)}` : ""}
              {result.data.revocationReason ? ` — ${result.data.revocationReason}` : ""}
            </div>
          ) : null}

          {result.data.status === "SUSPENDED" ? (
            <div
              role="status"
              data-credify-suspended-banner="true"
              style={{
                marginTop: "10px",
                padding: "8px 10px",
                borderRadius: "8px",
                backgroundColor: isLight ? "#fffbeb" : "#451a03",
                color: isLight ? "#92400e" : "#fde68a",
                fontSize: "12px",
              }}
            >
              <strong>Credential Suspended</strong>
              {result.data.suspendedAt ? ` on ${formatIsoDate(result.data.suspendedAt)}` : ""}
              {result.data.suspensionReason ? ` — ${result.data.suspensionReason}` : ""}
            </div>
          ) : null}

          {!compact && showProofDetails && result.data.checks.length > 0 ? (
            <div style={{ marginTop: "12px" }}>
              <button
                type="button"
                aria-expanded={proofOpen}
                onClick={() => setProofOpen((prev) => !prev)}
                style={{
                  background: "transparent",
                  border: `1px solid ${borderColor}`,
                  color: textColor,
                  borderRadius: "6px",
                  padding: "4px 10px",
                  fontSize: "12px",
                  cursor: "pointer",
                }}
              >
                {proofOpen ? "Hide proof details" : `Proof details (${result.data.checks.length})`}
              </button>
              {proofOpen ? (
                <ul
                  style={{
                    margin: "8px 0 0",
                    padding: "0 0 0 16px",
                    fontSize: "12px",
                    color: mutedColor,
                  }}
                >
                  {result.data.checks.map((check, idx) => (
                    <li key={`${check.name}-${idx}`} style={{ marginBottom: "4px" }}>
                      <strong>{check.passed ? "PASS" : "FAIL"}</strong> {check.name}: {check.detail}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {result.data.portalUrl ? (
            <div style={{ marginTop: "12px" }}>
              <a
                href={result.data.portalUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  fontSize: "12px",
                  color: isLight ? "#2563eb" : "#60a5fa",
                  textDecoration: "underline",
                }}
              >
                View full verified credential
              </a>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
