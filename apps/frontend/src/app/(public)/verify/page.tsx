"use client";

import { Suspense, useEffect, useState, type ChangeEvent, type DragEvent } from "react";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, FileUp, RefreshCw, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  Input,
  fetchPublicCredential,
  useVariables,
  verifyCredentialFile,
  verifyCredentialJson,
  type VerificationResultDto,
} from "@credify/react-shared";

const COMPACT_JWS_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const VERIFICATION_CHECK_LABELS: Record<string, string> = {
  payload_format: "Credential Payload Format",
  baked_extraction: "Embedded Credential Extraction",
  standard_detection: "Credential Standard Detection",
  schema_validation: "Schema Conformance",
  proof_presence: "Cryptographic Proof Presence",
  proof_structure: "Cryptographic Proof Structure",
  proof_purpose: "Proof Purpose",
  proof_signature: "Cryptographic Signature",
  canonicalization: "Canonical Payload Integrity",
  issuer_did: "Issuer Identity (DID)",
  verification_method: "Signing Key Resolution",
  verification_method_controller: "Signing Key Ownership",
  verification_method_status: "Signing Key Status",
  public_key_decode: "Public Key Format",
  validity_window: "Validity Period",
  revocation_status: "Revocation Status",
  suspension_status: "Suspension Status",
  status_list_validity: "Status List Validity",
  status_list_signature: "Status List Signature",
  status_list_integrity: "Status List Integrity",
  status_list_purpose: "Status List Purpose",
  status_list_unsupported: "Status List Support",
  credential_refresh: "Credential Refresh",
  recipient_match: "Recipient Identity Match",
  subject_identification: "Recipient Identification",
  selective_disclosure_conformance: "Selective Disclosure Proof",
  embedded_endorsements: "Embedded Endorsements",
  jwt_structure: "JWT Structure",
  jwt_header: "JWT Header",
  jwt_claims: "JWT Claims",
  jwt_claim_consistency: "JWT Claim Consistency",
  jwt_key_reference: "JWT Signing Key Reference",
};

function formatVerificationCheckLabel(name: string): string {
  const mapped = VERIFICATION_CHECK_LABELS[name];
  if (mapped) return mapped;
  return name
    .split("_")
    .filter(Boolean)
    .map((part) => {
      if (part === "did" || part === "jwt" || part === "jwk" || part === "url") {
        return part.toUpperCase();
      }
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

function statusBadgeVariant(
  status: VerificationResultDto["status"],
): "success" | "danger" | "warning" | "neutral" {
  if (status === "VALID") return "success";
  if (status === "EXPIRED" || status === "NOT_YET_VALID" || status === "SUSPENDED") {
    return "warning";
  }
  return "danger";
}

function VerifyPageContent() {
  const { apiBaseUrl } = useVariables();
  const searchParams = useSearchParams();
  const prefillId = searchParams.get("id");

  const [jsonInput, setJsonInput] = useState("");
  const [recipientIdentifier, setRecipientIdentifier] = useState("");
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<VerificationResultDto | null>(null);

  useEffect(() => {
    if (!prefillId) return;
    let cancelled = false;
    setLoading(true);
    setErrorMessage(null);
    fetchPublicCredential(prefillId, apiBaseUrl)
      .then(async ({ credential }) => {
        if (cancelled) return;
        const payload = credential.signedPayloadJson ?? credential.signedPayloadCompact;
        if (!payload) {
          setErrorMessage("Credential payload is unavailable.");
          return;
        }
        setJsonInput(typeof payload === "string" ? payload : JSON.stringify(payload, null, 2));
        const verification = await verifyCredentialJson(payload, apiBaseUrl);
        if (!cancelled) {
          setResult(verification);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(err instanceof ApiError ? err.message : "Failed to load credential.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [prefillId, apiBaseUrl]);

  async function handleVerifyJson() {
    setErrorMessage(null);
    setResult(null);

    const trimmedInput = jsonInput.trim();
    let payload: Record<string, unknown> | string;

    if (COMPACT_JWS_PATTERN.test(trimmedInput)) {
      payload = trimmedInput;
    } else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmedInput);
      } catch {
        setErrorMessage(
          "Please paste a valid JSON-LD Verifiable Credential or Compact JWS (VC-JWT) string.",
        );
        return;
      }

      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        setErrorMessage("Credential payload must be a JSON object or Compact JWS string.");
        return;
      }
      payload = parsed as Record<string, unknown>;
    }

    const trimmedRecipient = recipientIdentifier.trim();
    setLoading(true);
    try {
      const verification = await verifyCredentialJson(
        payload,
        apiBaseUrl,
        trimmedRecipient ? { recipientIdentifier: trimmedRecipient } : undefined,
      );
      setResult(verification);
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : "Verification request failed.");
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyUploadedFile(file: File) {
    setSelectedFileName(file.name);
    setErrorMessage(null);
    setResult(null);
    setLoading(true);
    const trimmedRecipient = recipientIdentifier.trim();
    try {
      const verification = await verifyCredentialFile(
        file,
        apiBaseUrl,
        trimmedRecipient ? { recipientIdentifier: trimmedRecipient } : undefined,
      );
      setResult(verification);
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : "Baked file verification failed.");
    } finally {
      setLoading(false);
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) {
      void handleVerifyUploadedFile(file);
    }
  }

  function handleDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void handleVerifyUploadedFile(file);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-fg">
          Verify Open Badges 3.0 Credential
        </h1>
        <p className="mt-1 text-sm text-muted">
          Upload a verifiable PNG, SVG, or PDF credential or paste signed JSON-LD / VC-JWT to check
          digital signatures, issuer identity, live revocation status, and optional recipient
          matching.
        </p>
      </div>

      <section className="rounded-2xl border border-border bg-surface p-6 space-y-5">
        <div className="space-y-1.5">
          <label htmlFor="verify-recipient-input" className="block text-sm font-medium text-fg">
            Verify Recipient (Optional)
          </label>
          <Input
            id="verify-recipient-input"
            data-testid="verify-recipient-input"
            type="text"
            value={recipientIdentifier}
            onChange={(e) => setRecipientIdentifier(e.target.value)}
            placeholder="Recipient email address or DID (e.g. learner@example.com or did:key:...)"
          />
          <p className="text-xs text-muted">
            When provided, confirms the credential belongs to this recipient. Works with both
            uploaded files and pasted credentials.
          </p>
        </div>

        <div className="border-t border-border pt-4 space-y-1.5">
          <span className="block text-sm font-medium text-fg">
            Upload Credential File (PNG, SVG, or PDF)
          </span>
          <label
            htmlFor="verify-baked-file-input"
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
              isDragging ? "border-brand bg-brand/5" : "border-border bg-bg hover:border-brand/60"
            }`}
          >
            <FileUp className="h-6 w-6 text-muted" aria-hidden="true" />
            <div className="text-sm font-medium text-fg">
              {selectedFileName
                ? `Selected: ${selectedFileName}`
                : "Drag and drop a PNG, SVG, or PDF credential, or click to browse"}
            </div>
            <p className="text-xs text-muted">
              Automatically extracts embedded Open Badges 3.0 verification data (max 10 MB)
            </p>
            <input
              id="verify-baked-file-input"
              data-testid="verify-file-input"
              type="file"
              accept=".png,.svg,.pdf,image/png,image/svg+xml,application/pdf"
              className="sr-only"
              onChange={handleFileChange}
            />
          </label>
        </div>

        <div className="border-t border-border pt-4 space-y-1.5">
          <label htmlFor="verify-json-textarea" className="block text-sm font-medium text-fg">
            Or Paste Signed Credential JSON-LD or VC-JWT
          </label>
          <textarea
            id="verify-json-textarea"
            rows={10}
            value={jsonInput}
            onChange={(e) => setJsonInput(e.target.value)}
            placeholder='{"@context":["https://www.w3.org/ns/credentials/v2",...],"type":["VerifiableCredential","OpenBadgeCredential"],...} or eyJhbGciOi...'
            className="w-full rounded-xl border border-border bg-bg p-3 font-mono text-xs text-fg focus:border-brand focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-end gap-3">
          <Button
            variant="secondary"
            onClick={() => {
              setJsonInput("");
              setRecipientIdentifier("");
              setSelectedFileName(null);
              setResult(null);
              setErrorMessage(null);
            }}
          >
            Clear
          </Button>
          <Button
            loading={loading}
            disabled={jsonInput.trim().length === 0}
            onClick={handleVerifyJson}
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Verify Credential
          </Button>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger"
          >
            {errorMessage}
          </div>
        )}
      </section>

      {result && (
        <section
          aria-live="polite"
          data-testid="verification-result"
          className="rounded-2xl border border-border bg-surface p-6 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
            <div className="flex items-center gap-3">
              {result.valid ? (
                <CheckCircle2 className="h-7 w-7 text-success" aria-hidden="true" />
              ) : (
                <ShieldAlert className="h-7 w-7 text-danger" aria-hidden="true" />
              )}
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-semibold text-fg">
                    Verification Result: {result.status}
                  </h2>
                  {result.credentialType === "EndorsementCredential" && (
                    <Badge variant="neutral" data-testid="verification-endorsement-badge">
                      EndorsementCredential
                    </Badge>
                  )}
                  {result.selectiveDisclosure && (
                    <Badge variant="neutral" data-testid="verification-selective-disclosure-badge">
                      Selective Disclosure (ecdsa-sd-2023)
                      {result.selectiveDisclosure.isDerivedProof ? " · Derived" : " · Base"}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted">
                  {result.achievementName ?? "Verifiable Credential"}
                  {result.credentialType === "EndorsementCredential"
                    ? result.endorsedTargetId
                      ? ` · Endorses: ${result.endorsedTargetId}`
                      : ""
                    : result.subjectName
                      ? ` · Recipient: ${result.subjectName}`
                      : ""}
                </p>
              </div>
            </div>
            <Badge variant={statusBadgeVariant(result.status)}>{result.status}</Badge>
          </div>

          {result.selectiveDisclosure && (
            <div
              role="status"
              data-testid="verification-selective-disclosure-summary"
              className="rounded-xl border border-brand/40 bg-brand/10 p-3.5 text-xs text-fg space-y-1"
            >
              <p className="font-semibold">
                W3C Selective Disclosure ({result.cryptosuite ?? "ecdsa-sd-2023"})
              </p>
              <p className="text-muted">
                {result.selectiveDisclosure.isDerivedProof
                  ? "Holder-derived privacy-preserving proof (zero base hmacKey exposed)."
                  : "Issuer base selective-disclosure proof."}
                {typeof result.selectiveDisclosure.revealedStatementCount === "number"
                  ? ` Revealed statements: ${result.selectiveDisclosure.revealedStatementCount}.`
                  : ""}
                {typeof result.selectiveDisclosure.mandatoryPointersCount === "number"
                  ? ` Mandatory pointers: ${result.selectiveDisclosure.mandatoryPointersCount}.`
                  : ""}
              </p>
            </div>
          )}

          {result.credentialType === "EndorsementCredential" && (
            <div
              data-testid="verification-standalone-endorsement"
              className="rounded-xl border border-border bg-bg p-4 text-sm space-y-1.5"
            >
              <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                Endorsement Details (OB 3.0 §9.2)
              </p>
              {result.endorsedTargetId && (
                <p className="text-xs text-fg">
                  <span className="font-medium text-muted">Endorsed Target: </span>
                  <span className="break-all font-mono">{result.endorsedTargetId}</span>
                </p>
              )}
              {result.endorsementComment && (
                <p className="text-sm text-fg">&ldquo;{result.endorsementComment}&rdquo;</p>
              )}
            </div>
          )}

          {result.refreshed && (
            <div
              role="status"
              data-testid="verification-refreshed-notice"
              className="flex items-start gap-2.5 rounded-xl border border-brand/40 bg-brand/10 p-3.5 text-sm text-fg"
            >
              <RefreshCw className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
              <div>
                <p className="font-semibold">Refreshed to latest issuer revision</p>
                {result.originalValidFrom && (
                  <p className="text-xs text-muted">
                    Previous revision validFrom:{" "}
                    {new Date(result.originalValidFrom).toLocaleString()}
                  </p>
                )}
              </div>
            </div>
          )}

          {result.status === "REVOKED" && (
            <div
              role="alert"
              className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger space-y-1"
            >
              <p className="font-semibold">This credential has been revoked by the issuer.</p>
              {result.revocationReason && <p>Reason: {result.revocationReason}</p>}
              {result.statusMessage && <p>Status message: {result.statusMessage}</p>}
              {result.revokedAt && (
                <p className="text-xs">Revoked at: {new Date(result.revokedAt).toLocaleString()}</p>
              )}
            </div>
          )}

          {result.status === "SUSPENDED" && (
            <div
              role="alert"
              className="rounded-xl border border-warning/40 bg-warning/10 p-4 text-sm text-warning space-y-1"
            >
              <p className="font-semibold">This credential is currently suspended by the issuer.</p>
              {result.suspensionReason && <p>Reason: {result.suspensionReason}</p>}
              {result.statusMessage && <p>Status message: {result.statusMessage}</p>}
              {result.suspendedAt && (
                <p className="text-xs">
                  Suspended at: {new Date(result.suspendedAt).toLocaleString()}
                </p>
              )}
            </div>
          )}

          {result.status === "NOT_YET_VALID" && (
            <div
              role="alert"
              className="rounded-xl border border-warning/40 bg-warning/10 p-4 text-sm text-warning space-y-1"
            >
              <p className="font-semibold">This credential is not yet valid.</p>
              {result.issuedAt && (
                <p className="text-xs">Valid from: {new Date(result.issuedAt).toLocaleString()}</p>
              )}
            </div>
          )}

          {result.status === "RECIPIENT_MISMATCH" && (
            <div
              role="alert"
              className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger space-y-1"
            >
              <p className="font-semibold">
                Recipient verification failed: the provided identifier does not match this
                credential.
              </p>
            </div>
          )}

          {result.valid && result.statusMessage && (
            <div
              role="status"
              className="rounded-xl border border-border bg-bg p-3.5 text-sm text-fg"
            >
              <span className="font-medium">Issuer status message: </span>
              {result.statusMessage}
            </div>
          )}

          <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
            <div>
              <dt className="font-medium text-muted">Standard</dt>
              <dd className="mt-0.5 text-fg">{result.standardType ?? "Unknown"}</dd>
            </div>
            <div>
              <dt className="font-medium text-muted">Proof Format</dt>
              <dd className="mt-0.5 text-fg">
                {result.status === "MALFORMED" ? (
                  "—"
                ) : (
                  <>
                    {result.proofFormat === "VC_JWT"
                      ? "VC-JWT"
                      : result.proofFormat === "DATA_INTEGRITY"
                        ? "DataIntegrityProof"
                        : "—"}
                    {result.cryptosuite ? ` (${result.cryptosuite})` : ""}
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-muted">Issuer DID / URI</dt>
              <dd className="mt-0.5 break-all font-mono text-fg">{result.issuerDid ?? "—"}</dd>
            </div>
            <div>
              <dt className="font-medium text-muted">Valid From</dt>
              <dd className="mt-0.5 text-fg">
                {result.issuedAt ? new Date(result.issuedAt).toLocaleString() : "—"}
              </dd>
            </div>
            {result.awardedAt && (
              <div>
                <dt className="font-medium text-muted">Awarded Date</dt>
                <dd className="mt-0.5 text-fg">{new Date(result.awardedAt).toLocaleString()}</dd>
              </div>
            )}
            <div>
              <dt className="font-medium text-muted">Expires At</dt>
              <dd className="mt-0.5 text-fg">
                {result.status === "MALFORMED"
                  ? "—"
                  : result.expiresAt
                    ? new Date(result.expiresAt).toLocaleString()
                    : "Does not expire"}
              </dd>
            </div>
            {result.recipientVerified !== undefined && result.recipientVerified !== null && (
              <div>
                <dt className="font-medium text-muted">Recipient Verified (§9.3)</dt>
                <dd className="mt-0.5 text-fg">
                  {result.recipientVerified ? "Matched" : "Mismatch"}
                </dd>
              </div>
            )}
          </dl>

          {Array.isArray(result.endorsements) && result.endorsements.length > 0 && (
            <div className="space-y-2" data-testid="verification-embedded-endorsements">
              <h3 className="text-sm font-semibold text-fg">
                Verified Endorsements ({result.endorsements.filter((e) => e.valid).length}/
                {result.endorsements.length})
              </h3>
              <ul className="divide-y divide-border rounded-xl border border-border">
                {result.endorsements.map((endorsement, idx) => (
                  <li
                    key={`${endorsement.endorsementId ?? idx}-${idx}`}
                    className="flex items-start justify-between gap-3 p-3 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-fg">
                          {endorsement.endorserName ?? endorsement.endorserDid ?? "Endorser"}
                        </span>
                        <Badge variant="neutral">{endorsement.targetType}</Badge>
                        {endorsement.proofFormat && (
                          <span className="font-mono text-[11px] text-muted">
                            {endorsement.proofFormat === "VC_JWT" ? "VC-JWT" : "JSON-LD"}
                          </span>
                        )}
                      </div>
                      {endorsement.endorsementComment && (
                        <p className="text-fg">&ldquo;{endorsement.endorsementComment}&rdquo;</p>
                      )}
                      {endorsement.endorserDid && (
                        <p className="break-all font-mono text-[11px] text-muted">
                          {endorsement.endorserDid}
                        </p>
                      )}
                    </div>
                    <Badge variant={statusBadgeVariant(endorsement.status)}>
                      {endorsement.valid ? "VERIFIED" : endorsement.status}
                    </Badge>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-fg">Verification Checks</h3>
            <ul className="divide-y divide-border rounded-xl border border-border">
              {result.checks.map((check, idx) => (
                <li key={`${check.name}-${idx}`} className="flex items-start gap-3 p-3 text-xs">
                  {check.passed ? (
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-success"
                      aria-hidden="true"
                    />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
                  )}
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-fg">
                        {formatVerificationCheckLabel(check.name)}
                      </span>
                      <code className="rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-[11px] text-muted">
                        {check.name}
                      </code>
                    </div>
                    <div className="text-muted">{check.detail}</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}

export default function VerifyPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading verifier…</p>}>
      <VerifyPageContent />
    </Suspense>
  );
}
