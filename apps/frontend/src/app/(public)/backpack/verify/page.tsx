"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { CheckCircle2, Loader2, ShieldAlert } from "lucide-react";
import { useVariables, verifyLearnerMagicLink } from "@credify/react-shared";

function isSafeOAuthReturnTo(value: string): boolean {
  return (
    value.startsWith("/backpack/oauth/authorize?") &&
    !value.includes("://") &&
    !value.startsWith("//") &&
    !/[\r\n]/.test(value)
  );
}

function VerifyMagicLinkInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiBaseUrl } = useVariables();
  const token = searchParams.get("token")?.trim() ?? "";
  const rawReturnTo = searchParams.get("returnTo")?.trim() ?? "";
  const safeDestination = isSafeOAuthReturnTo(rawReturnTo) ? rawReturnTo : "/backpack";

  const [status, setStatus] = useState<"verifying" | "success" | "error">("verifying");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    if (!token) {
      setStatus("error");
      setErrorMessage("Missing magic-link token. Please request a fresh sign-in link.");
      return;
    }

    void verifyLearnerMagicLink(token, apiBaseUrl)
      .then(() => {
        setStatus("success");
        router.replace(safeDestination);
      })
      .catch((err) => {
        setStatus("error");
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "This sign-in link is invalid or has expired. Please request a new one.",
        );
      });
  }, [apiBaseUrl, router, safeDestination, token]);

  return (
    <div className="mx-auto max-w-md py-16">
      <div className="rounded-2xl border border-border bg-surface p-8 text-center shadow-sm space-y-4">
        {status === "verifying" ? (
          <>
            <Loader2 className="mx-auto h-8 w-8 animate-spin text-brand" aria-hidden="true" />
            <h1 className="text-lg font-semibold text-fg">Verifying your magic link…</h1>
            <p className="text-sm text-muted">Signing you into your Learner Backpack securely.</p>
          </>
        ) : status === "success" ? (
          <>
            <CheckCircle2 className="mx-auto h-8 w-8 text-success" aria-hidden="true" />
            <h1 className="text-lg font-semibold text-fg">Signed in!</h1>
            <p className="text-sm text-muted">
              {safeDestination.startsWith("/backpack/oauth/authorize?")
                ? "Returning you to the application authorization screen…"
                : "Redirecting to your Learner Backpack…"}
            </p>
          </>
        ) : (
          <>
            <ShieldAlert className="mx-auto h-8 w-8 text-danger" aria-hidden="true" />
            <h1 className="text-lg font-semibold text-fg">Sign-in link unavailable</h1>
            <p className="text-sm text-muted">{errorMessage}</p>
            <div className="pt-2">
              <Link
                href="/backpack"
                className="inline-flex h-10 items-center justify-center rounded-lg bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover"
              >
                Request a new sign-in link
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function VerifyLearnerMagicLinkPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-md py-16">
          <div className="h-44 animate-pulse rounded-2xl border border-border bg-surface" />
        </div>
      }
    >
      <VerifyMagicLinkInner />
    </Suspense>
  );
}
