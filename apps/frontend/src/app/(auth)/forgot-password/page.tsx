"use client";

import { type FormEvent, useState } from "react";
import Link from "next/link";
import {
  ApiError,
  Button,
  Input,
  TurnstileWidget,
  forgotPassword,
  useVariables,
} from "@credify/react-shared";

export default function ForgotPasswordPage() {
  const { apiBaseUrl, turnstileSiteKey } = useVariables();
  const [email, setEmail] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaResetSignal, setCaptchaResetSignal] = useState(0);
  const [submitted, setSubmitted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    try {
      await forgotPassword(
        {
          email: email.trim(),
          ...(captchaToken ? { captchaToken } : {}),
        },
        apiBaseUrl,
      );
      setSubmitted(true);
    } catch (err) {
      if (turnstileSiteKey) {
        setCaptchaResetSignal((prev) => prev + 1);
      }
      setErrorMessage(
        err instanceof ApiError
          ? err.message
          : "Unable to process password reset request right now.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight text-fg">Reset your password</h1>
        <p className="text-sm text-muted">
          Enter your account email and we will send password reset instructions if an account
          exists.
        </p>
      </div>

      {submitted ? (
        <div
          role="status"
          className="space-y-3 rounded-xl border border-success/40 bg-success/10 p-4 text-sm text-fg"
        >
          <p className="font-medium">Check your inbox</p>
          <p className="text-muted">
            If an account exists for <strong>{email}</strong>, a password reset link has been sent.
          </p>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {errorMessage && (
            <div
              role="alert"
              className="rounded-lg border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
            >
              {errorMessage}
            </div>
          )}

          <Input
            label="Email address"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@organization.edu"
          />

          <TurnstileWidget
            siteKey={turnstileSiteKey}
            onToken={setCaptchaToken}
            resetSignal={captchaResetSignal}
          />

          <Button type="submit" loading={submitting} className="w-full">
            Send reset instructions
          </Button>
        </form>
      )}

      <div className="border-t border-border pt-4 text-center text-sm text-muted">
        <Link href="/login" className="font-medium text-brand hover:underline">
          Back to sign in
        </Link>
      </div>
    </div>
  );
}
