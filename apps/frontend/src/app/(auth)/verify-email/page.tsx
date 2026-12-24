"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useSWRConfig } from "swr";
import { CheckCircle2, ShieldAlert } from "lucide-react";
import { ApiError, useVariables, verifyEmail } from "@credify/react-shared";

const MAX_VERIFICATION_CACHE_ENTRIES = 16;
const verificationPromiseCache = new Map<string, ReturnType<typeof verifyEmail>>();

function verifyEmailOnce(token: string, apiBaseUrl: string): ReturnType<typeof verifyEmail> {
  const key = `${apiBaseUrl}::${token}`;
  const existing = verificationPromiseCache.get(key);
  if (existing) {
    return existing;
  }
  if (verificationPromiseCache.size >= MAX_VERIFICATION_CACHE_ENTRIES) {
    const oldest = verificationPromiseCache.keys().next().value;
    if (oldest !== undefined) {
      verificationPromiseCache.delete(oldest);
    }
  }
  const promise = verifyEmail({ token }, apiBaseUrl);
  verificationPromiseCache.set(key, promise);
  return promise;
}

function VerifyEmailContent() {
  const searchParams = useSearchParams();
  const { apiBaseUrl } = useVariables();
  const { mutate: globalMutate } = useSWRConfig();
  const token = searchParams.get("token")?.trim() ?? "";

  const [status, setStatus] = useState<"verifying" | "verified" | "error">(
    token ? "verifying" : "error",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(
    token ? null : "Email verification token is missing.",
  );

  useEffect(() => {
    if (!token) {
      setStatus("error");
      setErrorMessage("Email verification token is missing.");
      return;
    }

    let cancelled = false;
    setStatus("verifying");
    setErrorMessage(null);

    verifyEmailOnce(token, apiBaseUrl)
      .then(async () => {
        if (cancelled) return;
        await globalMutate(["/auth/me", apiBaseUrl]);
        if (!cancelled) {
          setStatus("verified");
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setStatus("error");
        setErrorMessage(
          err instanceof ApiError
            ? err.message
            : "This verification link is invalid, expired, or has already been used.",
        );
      });

    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl, globalMutate, token]);

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight text-fg">Email verification</h1>
        <p className="text-sm text-muted">
          Confirming your email address unlocks live external credential delivery, team invites, and
          LIVE API keys.
        </p>
      </div>

      {status === "verifying" ? (
        <div
          role="status"
          data-testid="verify-email-loading"
          className="rounded-xl border border-border bg-surface-elevated p-4 text-sm text-muted"
        >
          Verifying your email address...
        </div>
      ) : status === "verified" ? (
        <div
          role="status"
          data-testid="verify-email-success"
          className="space-y-3 rounded-xl border border-success/40 bg-success/10 p-4 text-sm text-fg"
        >
          <div className="flex items-center gap-2 font-semibold text-success">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Email address verified</span>
          </div>
          <p className="text-muted">
            Your account is now verified. You can issue live credentials to external recipients,
            invite teammates, and create LIVE API keys.
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <Link
              href="/"
              className="inline-flex h-9 items-center justify-center rounded-lg bg-brand px-4 text-sm font-medium text-white transition-colors hover:bg-brand-hover"
            >
              Open dashboard
            </Link>
            <Link
              href="/login"
              className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-surface px-4 text-sm font-medium text-fg transition-colors hover:bg-surface-elevated"
            >
              Sign in
            </Link>
          </div>
        </div>
      ) : (
        <div
          role="alert"
          data-testid="verify-email-error"
          className="space-y-3 rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger"
        >
          <div className="flex items-center gap-2 font-semibold">
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Verification failed</span>
          </div>
          <p>{errorMessage ?? "Unable to verify your email address."}</p>
          <p className="text-xs text-muted">
            Sign in to your dashboard and click &ldquo;Resend verification email&rdquo; from the
            verification banner to request a fresh 24-hour link.
          </p>
        </div>
      )}

      <div className="border-t border-border pt-4 text-center text-sm text-muted">
        <Link href="/login" className="font-medium text-brand hover:underline">
          Return to sign in
        </Link>
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading verification...</p>}>
      <VerifyEmailContent />
    </Suspense>
  );
}
