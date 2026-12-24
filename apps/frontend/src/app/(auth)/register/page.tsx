"use client";

import { type FormEvent, Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useSWRConfig } from "swr";
import {
  ApiError,
  Badge,
  Button,
  Input,
  TurnstileWidget,
  inspectInvite,
  register,
  useAuthProviders,
  useVariables,
  type InspectOrgInviteResultDto,
} from "@credify/react-shared";
import { persistActiveTenantSelection } from "../../../context/tenant-context";

function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { mutate: globalMutate } = useSWRConfig();
  const { apiBaseUrl, disableRegistration, turnstileSiteKey } = useVariables();
  const { data: providersData } = useAuthProviders();

  const inviteToken = searchParams.get("inviteToken");
  const fromTry = searchParams.get("from") === "try";
  const registrationEnabled = providersData?.registrationEnabled ?? !disableRegistration;
  const loginHref = (() => {
    const qs = new URLSearchParams();
    if (inviteToken) qs.set("inviteToken", inviteToken);
    if (fromTry) {
      qs.set("from", "try");
      qs.set("returnTo", "/designs?from=try");
    }
    const query = qs.toString();
    return query ? `/login?${query}` : "/login";
  })();

  const [inviteInfo, setInviteInfo] = useState<InspectOrgInviteResultDto | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [loadingInvite, setLoadingInvite] = useState(Boolean(inviteToken));

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaResetSignal, setCaptchaResetSignal] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!inviteToken) {
      setLoadingInvite(false);
      return;
    }

    let cancelled = false;
    setLoadingInvite(true);
    setInviteError(null);

    inspectInvite({ token: inviteToken }, apiBaseUrl)
      .then((info) => {
        if (cancelled) return;
        setInviteInfo(info);
        setEmail(info.invitedEmail);
      })
      .catch((err) => {
        if (cancelled) return;
        setInviteError(
          err instanceof ApiError
            ? err.message
            : "This invitation link is invalid, expired, or has already been used.",
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingInvite(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl, inviteToken]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    if (password.length < 8 || password.length > 128) {
      setErrorMessage("Password must be between 8 and 128 characters.");
      return;
    }

    setSubmitting(true);
    try {
      const result = await register(
        {
          name: name.trim(),
          email: email.trim(),
          password,
          ...(inviteToken ? { inviteToken } : {}),
          ...(captchaToken ? { captchaToken } : {}),
        },
        apiBaseUrl,
      );

      if (result.organizationId) {
        persistActiveTenantSelection(result.organizationId);
      }
      await globalMutate(["/auth/me", apiBaseUrl]);
      if (result.organizationId) {
        router.replace(fromTry ? "/designs?from=try" : "/");
      } else {
        router.replace(fromTry ? "/onboarding?from=try" : "/onboarding");
      }
    } catch (err) {
      if (turnstileSiteKey) {
        setCaptchaResetSignal((prev) => prev + 1);
      }
      if (err instanceof ApiError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage("Unable to create your account right now.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (loadingInvite) {
    return <p className="text-sm text-muted">Validating invitation...</p>;
  }

  if (inviteToken && inviteError) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold text-fg">Invitation unavailable</h1>
        <p className="text-sm text-danger">{inviteError}</p>
        <Link href="/login" className="inline-block text-sm font-medium text-brand hover:underline">
          Return to sign in
        </Link>
      </div>
    );
  }

  if (!registrationEnabled && !inviteToken) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold text-fg">Registration disabled</h1>
        <p className="text-sm text-muted">
          Public registration is disabled on this Credify instance (
          <code>DISABLE_REGISTRATION=true</code>). Ask an organization administrator for an
          invitation link, or sign in with an existing account
          {fromTry ? " to save your playground design." : "."}
        </p>
        <Link
          href={loginHref}
          className="inline-block text-sm font-medium text-brand hover:underline"
        >
          Go to sign in
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight text-fg">Create your account</h1>
        <p className="text-sm text-muted">
          {inviteInfo
            ? `Join ${inviteInfo.organizationName} on Credify.`
            : fromTry
              ? "Your playground design is saved — create your free account to customize and issue it."
              : "Start issuing verifiable Open Badges 3.0 credentials."}
        </p>
      </div>

      {inviteInfo && (
        <div className="rounded-xl border border-brand/30 bg-brand/10 p-3.5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-fg">{inviteInfo.organizationName}</span>
            <Badge variant="brand">{inviteInfo.roleKey}</Badge>
            {inviteInfo.workspaceName && (
              <Badge variant="neutral">{inviteInfo.workspaceName}</Badge>
            )}
          </div>
          <p className="mt-1 text-xs text-muted">
            Invitation bound to <strong>{inviteInfo.invitedEmail}</strong>.
          </p>
        </div>
      )}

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
          label="Full name"
          name="name"
          type="text"
          autoComplete="name"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Ada Lovelace"
        />

        <Input
          label="Email address"
          name="email"
          type="email"
          autoComplete="email"
          required
          readOnly={Boolean(inviteInfo)}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@organization.edu"
          hint={inviteInfo ? "Locked to the invited email address." : undefined}
        />

        <Input
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="At least 8 characters"
          hint="Use between 8 and 128 characters."
        />

        <TurnstileWidget
          siteKey={turnstileSiteKey}
          onToken={setCaptchaToken}
          resetSignal={captchaResetSignal}
        />

        <Button type="submit" loading={submitting} className="w-full">
          {inviteInfo ? "Create account & join organization" : "Create account"}
        </Button>
      </form>

      <div className="border-t border-border pt-4 text-center text-sm text-muted">
        Already have an account?{" "}
        <Link href={loginHref} className="font-medium text-brand hover:underline">
          Sign in
        </Link>
      </div>
    </div>
  );
}

export default function RegisterPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading registration...</p>}>
      <RegisterForm />
    </Suspense>
  );
}
