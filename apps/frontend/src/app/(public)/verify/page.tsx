"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  fetchPublicCredential,
  useVariables,
  verifyCredentialJson,
  type VerificationResultDto,
} from "@credify/react-shared";

function statusBadgeVariant(
  status: VerificationResultDto["status"],
): "success" | "danger" | "warning" | "neutral" {
  if (status === "VALID") return "success";
  if (status === "EXPIRED") return "warning";
  return "danger";
}

function VerifyPageContent() {
  const { apiBaseUrl } = useVariables();
  const searchParams = useSearchParams();
  const prefillId = searchParams.get("id");

  const [jsonInput, setJsonInput] = useState("");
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
        setJsonInput(JSON.stringify(credential.signedPayloadJson, null, 2));
        const verification = await verifyCredentialJson(credential.signedPayloadJson, apiBaseUrl);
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

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonInput);
    } catch {
      setErrorMessage("Please paste a valid JSON-LD Verifiable Credential document.");
      return;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      setErrorMessage("Credential payload must be a JSON object.");
      return;
    }

    setLoading(true);
    try {
      const verification = await verifyCredentialJson(
        parsed as Record<string, unknown>,
        apiBaseUrl,
      );
      setResult(verification);
    } catch (err) {
      setErrorMessage(err instanceof ApiError ? err.message : "Verification request failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-fg">
          Verify Open Badges 3.0 Credential
        </h1>
        <p className="mt-1 text-sm text-muted">
          Inspect cryptographic DataIntegrityProof signatures, did:web keys, W3C Bitstring Status
          List revocation state, and expiration windows.
        </p>
      </div>

      <section className="rounded-2xl border border-border bg-surface p-6 space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="verify-json-textarea" className="block text-sm font-medium text-fg">
            Signed Credential JSON-LD
          </label>
          <textarea
            id="verify-json-textarea"
            rows={10}
            value={jsonInput}
            onChange={(e) => setJsonInput(e.target.value)}
            placeholder='{"@context":["https://www.w3.org/ns/credentials/v2",...],"type":["VerifiableCredential","OpenBadgeCredential"],...}'
            className="w-full rounded-xl border border-border bg-bg p-3 font-mono text-xs text-fg focus:border-brand focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-end gap-3">
          <Button
            variant="secondary"
            onClick={() => {
              setJsonInput("");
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
                <h2 className="text-lg font-semibold text-fg">
                  Verification Result: {result.status}
                </h2>
                <p className="text-xs text-muted">
                  {result.achievementName ?? "Verifiable Credential"}
                  {result.subjectName ? ` · Recipient: ${result.subjectName}` : ""}
                </p>
              </div>
            </div>
            <Badge variant={statusBadgeVariant(result.status)}>{result.status}</Badge>
          </div>

          {result.status === "REVOKED" && (
            <div
              role="alert"
              className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger space-y-1"
            >
              <p className="font-semibold">This credential has been revoked by the issuer.</p>
              {result.revocationReason && <p>Reason: {result.revocationReason}</p>}
              {result.revokedAt && (
                <p className="text-xs">Revoked at: {new Date(result.revokedAt).toLocaleString()}</p>
              )}
            </div>
          )}

          <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
            <div>
              <dt className="font-medium text-muted">Standard</dt>
              <dd className="mt-0.5 text-fg">{result.standardType ?? "Unknown"}</dd>
            </div>
            <div>
              <dt className="font-medium text-muted">Issuer DID</dt>
              <dd className="mt-0.5 break-all font-mono text-fg">{result.issuerDid ?? "—"}</dd>
            </div>
            <div>
              <dt className="font-medium text-muted">Issued At</dt>
              <dd className="mt-0.5 text-fg">
                {result.issuedAt ? new Date(result.issuedAt).toLocaleString() : "—"}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-muted">Expires At</dt>
              <dd className="mt-0.5 text-fg">
                {result.expiresAt ? new Date(result.expiresAt).toLocaleString() : "Does not expire"}
              </dd>
            </div>
          </dl>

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
                    <div className="font-mono font-medium text-fg">{check.name}</div>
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
