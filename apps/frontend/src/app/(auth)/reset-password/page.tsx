"use client";

import { type FormEvent, Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ApiError, Button, Input, resetPassword, useVariables } from "@credify/react-shared";

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const { apiBaseUrl } = useVariables();
  const token = searchParams.get("token") ?? "";

  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [completed, setCompleted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    if (!token) {
      setErrorMessage("Missing password reset token.");
      return;
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      setErrorMessage("Password must be between 8 and 128 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMessage("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      await resetPassword({ token, newPassword }, apiBaseUrl);
      setCompleted(true);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError
          ? err.message
          : "Unable to reset password. Your link may have expired.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight text-fg">Choose a new password</h1>
        <p className="text-sm text-muted">
          Enter a strong password between 8 and 128 characters.
        </p>
      </div>

      {completed ? (
        <div
          role="status"
          className="space-y-3 rounded-xl border border-success/40 bg-success/10 p-4 text-sm text-fg"
        >
          <p className="font-medium">Password updated</p>
          <p className="text-muted">You can now sign in with your new password.</p>
          <Link href="/login" className="inline-block font-medium text-brand hover:underline">
            Sign in now
          </Link>
        </div>
      ) : !token ? (
        <div
          role="alert"
          className="rounded-lg border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
        >
          Password reset token is missing. Request a fresh link from{" "}
          <Link href="/forgot-password" className="underline">
            Forgot password
          </Link>
          .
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
            label="New password"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={128}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="At least 8 characters"
          />

          <Input
            label="Confirm new password"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={128}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Re-enter password"
          />

          <Button type="submit" loading={submitting} className="w-full">
            Update password
          </Button>
        </form>
      )}

      <div className="border-t border-border pt-4 text-center text-sm text-muted">
        <Link href="/login" className="font-medium text-brand hover:underline">
          Return to sign in
        </Link>
      </div>
    </div>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading...</p>}>
      <ResetPasswordForm />
    </Suspense>
  );
}
