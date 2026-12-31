"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useSWRConfig } from "swr";
import {
  ApiError,
  Badge,
  Button,
  acceptInvite,
  clearClientSessionHint,
  fetchAuthMe,
  inspectInvite,
  logout,
  setClientSessionHint,
  useAuthMe,
  useAuthProviders,
  useVariables,
  type InspectOrgInviteResultDto,
} from "@credify/react-shared";
import { persistActiveTenantSelection } from "../../../../context/tenant-context";
import { buildOAuthStartUrl } from "../../../../lib/navigation";

function AcceptInviteContent({ hasSessionCookie }: { hasSessionCookie: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { mutate: globalMutate } = useSWRConfig();
  const { apiBaseUrl } = useVariables();
  const { data: providersData } = useAuthProviders();
  const { data: me, error: meError, isLoading: loadingMe } = useAuthMe(hasSessionCookie);

  const token = searchParams.get("token") ?? "";
  const [inviteInfo, setInviteInfo] = useState<InspectOrgInviteResultDto | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [loadingInspect, setLoadingInspect] = useState(Boolean(token));

  const [acceptError, setAcceptError] = useState<{ statusCode: number; message: string } | null>(
    null,
  );
  const [accepting, setAccepting] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const acceptAttemptedRef = useRef(false);

  useEffect(() => {
    if (meError?.statusCode === 401) {
      clearClientSessionHint();
    }
  }, [meError?.statusCode]);

  useEffect(() => {
    if (!token) {
      setLoadingInspect(false);
      return;
    }

    let cancelled = false;
    setLoadingInspect(true);
    setInspectError(null);

    inspectInvite({ token }, apiBaseUrl)
      .then((info) => {
        if (!cancelled) {
          setInviteInfo(info);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setInspectError(
            err instanceof ApiError
              ? err.message
              : "This organization invite is invalid, expired, or has already been accepted.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingInspect(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [apiBaseUrl, token]);

  useEffect(() => {
    if (!token || !inviteInfo || loadingMe || !me?.user || acceptAttemptedRef.current) {
      return;
    }

    acceptAttemptedRef.current = true;
    setAccepting(true);
    setAcceptError(null);

    acceptInvite({ token }, apiBaseUrl)
      .then(async (result) => {
        persistActiveTenantSelection(result.organizationId, result.workspaceId);
        setClientSessionHint();
        await globalMutate(["/auth/me", apiBaseUrl], fetchAuthMe(apiBaseUrl), {
          revalidate: false,
        });
        router.replace("/");
      })
      .catch((err) => {
        if (err instanceof ApiError) {
          setAcceptError({ statusCode: err.statusCode, message: err.message });
        } else {
          setAcceptError({ statusCode: 500, message: "Unable to accept invitation." });
        }
      })
      .finally(() => {
        setAccepting(false);
      });
  }, [apiBaseUrl, globalMutate, inviteInfo, loadingMe, me?.user, router, token]);

  async function handleSwitchAccount() {
    setSwitchingAccount(true);
    try {
      await logout(apiBaseUrl);
      await globalMutate(() => true, undefined, { revalidate: false });
      router.replace(`/login?inviteToken=${encodeURIComponent(token)}`);
    } finally {
      setSwitchingAccount(false);
    }
  }

  if (!token) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold text-fg">Missing invite token</h1>
        <p className="text-sm text-muted">
          This invitation link is incomplete. Please request a fresh invite link from your
          administrator.
        </p>
        <Link href="/login" className="inline-block text-sm font-medium text-brand hover:underline">
          Go to sign in
        </Link>
      </div>
    );
  }

  if (loadingInspect || loadingMe) {
    return <p className="text-sm text-muted">Checking invitation details...</p>;
  }

  if (inspectError || !inviteInfo) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold text-fg">Invitation unavailable</h1>
        <p className="text-sm text-danger">
          {inspectError ?? "This organization invite is expired, revoked, or already accepted."}
        </p>
        <Link href="/login" className="inline-block text-sm font-medium text-brand hover:underline">
          Return to sign in
        </Link>
      </div>
    );
  }

  if (me?.user) {
    if (accepting && !acceptError) {
      return (
        <p className="text-sm text-muted">
          Accepting invitation to {inviteInfo.organizationName}...
        </p>
      );
    }

    if (acceptError) {
      const isMismatch = acceptError.statusCode === 403;
      return (
        <div className="space-y-5">
          <div className="space-y-1.5">
            <h1 className="text-xl font-bold text-fg">
              {isMismatch ? "Account email mismatch" : "Unable to accept invitation"}
            </h1>
            <p className="text-sm text-danger">{acceptError.message}</p>
          </div>

          {isMismatch && (
            <div className="rounded-xl border border-border bg-surface-elevated p-4 text-sm space-y-1">
              <p className="text-muted">
                Signed in as: <strong className="text-fg">{me.user.email}</strong>
              </p>
              <p className="text-muted">
                Invitation sent to: <strong className="text-fg">{inviteInfo.invitedEmail}</strong>
              </p>
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            {isMismatch && (
              <Button onClick={handleSwitchAccount} loading={switchingAccount}>
                Switch account
              </Button>
            )}
            <Link
              href="/"
              className="inline-flex items-center justify-center rounded-lg border border-border bg-surface-elevated px-4 py-2 text-sm font-medium text-fg hover:bg-surface"
            >
              Go to dashboard
            </Link>
          </div>
        </div>
      );
    }
  }

  const oauthProviders = (providersData?.providers ?? []).filter((p) => p.kind === "oauth");

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight text-fg">You&apos;re invited!</h1>
        <p className="text-sm text-muted">
          Accept your invitation to join <strong>{inviteInfo.organizationName}</strong> on Credify.
        </p>
      </div>

      <div className="rounded-xl border border-border bg-surface-elevated p-4 space-y-2 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-fg">{inviteInfo.organizationName}</span>
          <Badge variant="brand">{inviteInfo.roleKey}</Badge>
        </div>
        {inviteInfo.workspaceName && (
          <p className="text-xs text-muted">Workspace: {inviteInfo.workspaceName}</p>
        )}
        <p className="text-xs text-muted">
          Invited email: <strong className="text-fg">{inviteInfo.invitedEmail}</strong>
        </p>
      </div>

      <div className="flex flex-col gap-2.5">
        <Link
          href={`/register?inviteToken=${encodeURIComponent(token)}`}
          className="inline-flex w-full items-center justify-center rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-hover"
        >
          Create account to accept
        </Link>
        <Link
          href={`/login?inviteToken=${encodeURIComponent(token)}`}
          className="inline-flex w-full items-center justify-center rounded-lg border border-border bg-surface-elevated px-4 py-2 text-sm font-medium text-fg transition-colors hover:bg-surface"
        >
          Sign in with existing account
        </Link>
      </div>

      {oauthProviders.length > 0 && (
        <div className="space-y-2.5 pt-2 border-t border-border">
          <p className="text-center text-xs uppercase tracking-wider text-muted">
            Or accept with SSO
          </p>
          {oauthProviders.map((provider) => (
            <a
              key={provider.id}
              href={buildOAuthStartUrl(apiBaseUrl, provider.id, {
                inviteToken: token,
                returnTo: "/",
              })}
              className="inline-flex w-full items-center justify-center rounded-lg border border-border bg-surface-elevated px-4 py-2 text-sm font-medium text-fg transition-colors hover:bg-surface"
            >
              Continue with {provider.displayName}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export function AcceptInviteClient({ hasSessionCookie }: { hasSessionCookie: boolean }) {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading invitation...</p>}>
      <AcceptInviteContent hasSessionCookie={hasSessionCookie} />
    </Suspense>
  );
}
