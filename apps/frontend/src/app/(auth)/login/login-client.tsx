"use client";

import { type FormEvent, Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useSWRConfig } from "swr";
import {
  ApiError,
  Button,
  Input,
  PasswordInput,
  clearClientSessionHint,
  fetchAuthMe,
  login,
  setClientSessionHint,
  useAuthMe,
  useAuthProviders,
  useVariables,
  type AuthProvidersResponse,
} from "@credify/react-shared";
import { buildOAuthStartUrl, sanitizeClientReturnTo } from "../../../lib/navigation";

function LoginForm({
  hasSessionCookie,
  initialProviders,
}: {
  hasSessionCookie: boolean;
  initialProviders?: AuthProvidersResponse;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { mutate: globalMutate } = useSWRConfig();
  const { apiBaseUrl, disableRegistration } = useVariables();
  const { data: providersData } = useAuthProviders(initialProviders);
  const { data: me, error: meError } = useAuthMe(hasSessionCookie);

  const inviteToken = searchParams.get("inviteToken");
  const fromTry = searchParams.get("from") === "try";
  const returnToParam = searchParams.get("returnTo");
  const defaultTarget = fromTry ? "/designs?from=try" : "/";
  const postLoginTarget = inviteToken
    ? `/invites/accept?token=${encodeURIComponent(inviteToken)}`
    : sanitizeClientReturnTo(returnToParam, defaultTarget);

  const registerHref = (() => {
    const qs = new URLSearchParams();
    if (inviteToken) qs.set("inviteToken", inviteToken);
    if (fromTry) qs.set("from", "try");
    const q = qs.toString();
    return q ? `/register?${q}` : "/register";
  })();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (meError?.statusCode === 401) {
      clearClientSessionHint();
    }
  }, [meError?.statusCode]);

  useEffect(() => {
    if (me?.user) {
      setClientSessionHint();
      router.replace(postLoginTarget);
    }
  }, [me?.user, postLoginTarget, router]);

  const oauthProviders = (providersData?.providers ?? []).filter((p) => p.kind === "oauth");
  const registrationEnabled = providersData?.registrationEnabled ?? !disableRegistration;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    try {
      await login({ email: email.trim(), password }, apiBaseUrl);
      setClientSessionHint();
      await globalMutate(["/auth/me", apiBaseUrl], fetchAuthMe(apiBaseUrl), {
        revalidate: false,
      });
      router.replace(postLoginTarget);
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage("Unable to sign in right now. Please try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight text-fg">Sign in to Credify</h1>
        <p className="text-sm text-muted">
          {inviteToken
            ? "Sign in with your existing account to accept your organization invitation."
            : fromTry
              ? "Sign in to save your playground design straight into your workspace."
              : "Manage digital credentials, workspaces, and team roles."}
        </p>
      </div>

      {fromTry && !registrationEnabled && !inviteToken ? (
        <div
          role="status"
          data-testid="login-try-invite-only-notice"
          className="rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-fg"
        >
          Public self-registration is disabled on this instance. Sign in with an existing account to
          continue saving your playground design.
        </div>
      ) : null}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-lg border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
        >
          {errorMessage}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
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

        <div className="space-y-1">
          <PasswordInput
            label="Password"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
          />
          <div className="flex justify-end">
            <Link
              href="/forgot-password"
              className="text-xs font-medium text-brand hover:underline"
            >
              Forgot password?
            </Link>
          </div>
        </div>

        <Button type="submit" loading={submitting} className="w-full">
          Sign in
        </Button>
      </form>

      {oauthProviders.length > 0 && (
        <div className="space-y-3">
          <div className="relative flex items-center py-1">
            <div className="flex-1 border-t border-border" />
            <span className="px-3 text-xs uppercase tracking-wider text-muted">
              Or continue with
            </span>
            <div className="flex-1 border-t border-border" />
          </div>

          <div className="flex flex-col gap-2">
            {oauthProviders.map((provider) => {
              const href = buildOAuthStartUrl(apiBaseUrl, provider.id, {
                inviteToken,
                returnTo: inviteToken ? "/" : sanitizeClientReturnTo(returnToParam, defaultTarget),
              });
              return (
                <a
                  key={provider.id}
                  href={href}
                  className="inline-flex w-full items-center justify-center rounded-lg border border-border bg-surface-elevated px-4 py-2 text-sm font-medium text-fg transition-colors hover:bg-surface"
                >
                  Continue with {provider.displayName}
                </a>
              );
            })}
          </div>
        </div>
      )}

      <div className="border-t border-border pt-4 text-center text-sm text-muted">
        {registrationEnabled || inviteToken ? (
          <>
            Need an account?{" "}
            <Link href={registerHref} className="font-medium text-brand hover:underline">
              Create an account
            </Link>
          </>
        ) : (
          <span>Registration is invite-only on this instance.</span>
        )}
      </div>
    </div>
  );
}

export function LoginClient({
  hasSessionCookie,
  initialProviders,
}: {
  hasSessionCookie: boolean;
  initialProviders?: AuthProvidersResponse;
}) {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading sign in...</p>}>
      <LoginForm hasSessionCookie={hasSessionCookie} initialProviders={initialProviders} />
    </Suspense>
  );
}
