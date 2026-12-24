"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, ExternalLink, KeyRound, Mail, ShieldAlert, ShieldCheck } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  Input,
  OBV3_OAUTH_SCOPES,
  TurnstileWidget,
  fetchObv3AuthorizeContext,
  requestLearnerMagicLink,
  submitObv3AuthorizeDecision,
  useToast,
  useVariables,
  type Obv3AuthorizeContextDto,
  type Obv3OAuthScope,
} from "@credify/react-shared";
import { safeNavigateExternal, sanitizeExternalUrl } from "../../../../../lib/navigation";

const SCOPE_LABELS: Record<Obv3OAuthScope, { title: string; detail: string }> = {
  [OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY]: {
    title: "View & export credentials",
    detail: "Read your verified Open Badges 3.0 credentials stored in your Credify Backpack.",
  },
  [OBV3_OAUTH_SCOPES.CREDENTIAL_UPSERT]: {
    title: "Add or update credentials",
    detail: "Import verified Open Badges 3.0 credentials into your Credify Backpack.",
  },
  [OBV3_OAUTH_SCOPES.PROFILE_READONLY]: {
    title: "View learner profile",
    detail: "Read your Open Badges 3.0 profile (name, email, website, and optional DID).",
  },
  [OBV3_OAUTH_SCOPES.PROFILE_UPDATE]: {
    title: "Update learner profile",
    detail: "Update mutable profile fields (your login email remains immutable).",
  },
  [OBV3_OAUTH_SCOPES.OFFLINE_ACCESS]: {
    title: "Offline refresh access",
    detail: "Maintain access with refresh tokens when you are not actively signed in.",
  },
};

function extractOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return rawUrl;
  }
}

function Obv3OAuthAuthorizeInner() {
  const { apiBaseUrl, turnstileSiteKey } = useVariables();
  const { toast } = useToast();
  const searchParams = useSearchParams();

  const oauthParams = useMemo(
    () => ({
      client_id: searchParams.get("client_id")?.trim() ?? "",
      redirect_uri: searchParams.get("redirect_uri")?.trim() ?? "",
      response_type: searchParams.get("response_type")?.trim() ?? "",
      scope: searchParams.get("scope")?.trim() ?? "",
      state: searchParams.get("state")?.trim() || undefined,
      code_challenge: searchParams.get("code_challenge")?.trim() || undefined,
      code_challenge_method: searchParams.get("code_challenge_method")?.trim() || undefined,
    }),
    [searchParams],
  );

  const returnTo = useMemo(() => {
    const qs = searchParams.toString();
    return qs ? `/backpack/oauth/authorize?${qs}` : "/backpack/oauth/authorize";
  }, [searchParams]);

  const [loading, setLoading] = useState(true);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [context, setContext] = useState<Obv3AuthorizeContextDto | null>(null);
  const [submitting, setSubmitting] = useState<"approve" | "deny" | null>(null);

  // Integrated magic-link sign-in state
  const [emailInput, setEmailInput] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaResetSignal, setCaptchaResetSignal] = useState(0);
  const [sendingLink, setSendingLink] = useState(false);
  const [magicLinkSentMessage, setMagicLinkSentMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErrorMessage(null);
    setNeedsSignIn(false);

    if (!oauthParams.client_id || !oauthParams.redirect_uri) {
      setErrorMessage("Missing required OAuth authorization parameters (client_id, redirect_uri).");
      setLoading(false);
      return;
    }

    fetchObv3AuthorizeContext(oauthParams, apiBaseUrl)
      .then((res) => {
        if (!cancelled) {
          setContext(res);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.statusCode === 401) {
          setNeedsSignIn(true);
        } else {
          setErrorMessage(
            err instanceof Error ? err.message : "Invalid Open Badges 3.0 authorization request.",
          );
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
  }, [apiBaseUrl, oauthParams]);

  async function handleRequestMagicLink(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = emailInput.trim();
    if (!trimmed) {
      toast({
        title: "Email required",
        description: "Enter your email address to receive a one-time sign-in link.",
        variant: "error",
      });
      return;
    }

    setSendingLink(true);
    try {
      const res = await requestLearnerMagicLink(
        {
          email: trimmed,
          ...(oauthParams.client_id ? { oauthClientId: oauthParams.client_id } : {}),
          ...(returnTo.startsWith("/backpack/oauth/authorize?") ? { returnTo } : {}),
          ...(captchaToken ? { captchaToken } : {}),
        },
        apiBaseUrl,
      );
      setMagicLinkSentMessage(res.message);
      toast({ title: "Magic sign-in link sent", description: res.message, variant: "success" });
    } catch (err) {
      toast({
        title: "Unable to send sign-in link",
        description: err instanceof Error ? err.message : "Please try again shortly.",
        variant: "error",
      });
    } finally {
      if (turnstileSiteKey) {
        setCaptchaToken(null);
        setCaptchaResetSignal((prev) => prev + 1);
      }
      setSendingLink(false);
    }
  }

  async function handleDecision(approved: boolean) {
    if (!context) return;
    setSubmitting(approved ? "approve" : "deny");
    try {
      const res = await submitObv3AuthorizeDecision(
        {
          client_id: context.client.clientId,
          redirect_uri: context.redirectUri,
          response_type: "code",
          scope: context.requestedScopes.join(" "),
          ...(context.state ? { state: context.state } : {}),
          ...(context.codeChallenge ? { code_challenge: context.codeChallenge } : {}),
          ...(context.codeChallengeMethod
            ? { code_challenge_method: context.codeChallengeMethod }
            : {}),
          approved,
        },
        apiBaseUrl,
      );
      if (!safeNavigateExternal(res.redirectUrl)) {
        toast({
          title: approved ? "Authorization failed" : "Denial failed",
          description: "OAuth callback redirect URL failed safety validation.",
          variant: "error",
        });
        setSubmitting(null);
      }
    } catch (err) {
      toast({
        title: approved ? "Authorization failed" : "Denial failed",
        description: err instanceof Error ? err.message : "Unable to complete OAuth request.",
        variant: "error",
      });
      setSubmitting(null);
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-lg py-12">
        <div className="h-64 animate-pulse rounded-2xl border border-border bg-surface" />
      </div>
    );
  }

  if (needsSignIn) {
    return (
      <div className="mx-auto max-w-lg py-10">
        <div className="rounded-2xl border border-border bg-surface p-8 shadow-sm space-y-6">
          <div className="space-y-2 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-brand/10 text-brand">
              <KeyRound className="h-6 w-6" aria-hidden="true" />
            </div>
            <h1 className="text-xl font-bold tracking-tight text-fg">
              Sign in to connect your Credify Backpack
            </h1>
            <p className="text-sm text-muted">
              An Open Badges 3.0 application requested access to your Learner Backpack. Sign in with
              a one-time email link to review and approve permissions.
            </p>
          </div>

          {magicLinkSentMessage ? (
            <div
              role="status"
              data-testid="obv3-oauth-magic-link-sent"
              className="rounded-xl border border-success/40 bg-success/10 p-4 text-sm text-fg space-y-2"
            >
              <p className="font-semibold text-success">Check your email</p>
              <p>{magicLinkSentMessage}</p>
              <p className="text-xs text-muted">
                Opening the link will return you straight back to this authorization prompt.
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setMagicLinkSentMessage(null);
                  setEmailInput("");
                }}
              >
                Use a different email
              </Button>
            </div>
          ) : (
            <form onSubmit={handleRequestMagicLink} className="space-y-4">
              <Input
                label="Email address"
                type="email"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="learner@example.com"
                hint="Works for existing and new Credify Backpack accounts."
              />
              <TurnstileWidget
                siteKey={turnstileSiteKey}
                onToken={setCaptchaToken}
                resetSignal={captchaResetSignal}
              />
              <Button type="submit" variant="primary" loading={sendingLink} className="w-full">
                <Mail className="h-4 w-4" aria-hidden="true" />
                Send magic sign-in link
              </Button>
            </form>
          )}
        </div>
      </div>
    );
  }

  if (errorMessage || !context) {
    return (
      <div className="mx-auto max-w-lg py-12">
        <div
          role="alert"
          className="rounded-2xl border border-danger/40 bg-surface p-8 text-center space-y-3"
        >
          <ShieldAlert className="mx-auto h-8 w-8 text-danger" aria-hidden="true" />
          <h1 className="text-lg font-semibold text-fg">Authorization request invalid</h1>
          <p className="text-sm text-muted">{errorMessage ?? "Unable to load OAuth client."}</p>
        </div>
      </div>
    );
  }

  const safeLogoUrl = sanitizeExternalUrl(context.client.logoUri);
  const safeTosUrl = sanitizeExternalUrl(context.client.tosUri);
  const safePolicyUrl = sanitizeExternalUrl(context.client.policyUri);

  return (
    <div className="mx-auto max-w-lg py-10">
      <section
        data-testid="obv3-oauth-consent-card"
        className="rounded-2xl border border-border bg-surface p-8 shadow-sm space-y-6"
      >
        <div className="space-y-3 text-center">
          {safeLogoUrl ? (
            <img
              src={safeLogoUrl}
              alt={`${context.client.clientName} logo`}
              className="mx-auto h-12 w-12 rounded-xl border border-border object-contain bg-bg p-1"
            />
          ) : (
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-brand/10 text-brand">
              <ShieldCheck className="h-6 w-6" aria-hidden="true" />
            </div>
          )}
          <div className="space-y-1">
            <Badge variant="neutral">Open Badges 3.0 Host OAuth</Badge>
            <h1 className="text-xl font-bold tracking-tight text-fg">
              Authorize {context.client.clientName}
            </h1>
            <p className="text-xs text-muted">
              Origin:{" "}
              <code className="font-mono text-fg">{extractOrigin(context.client.clientUri)}</code>
            </p>
          </div>
          <p className="text-xs text-muted">
            Signed in as <span className="font-medium text-fg">{context.learner.email}</span>
          </p>
        </div>

        <div className="space-y-2.5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
            Requested Permissions ({context.requestedScopes.length})
          </h2>
          <ul className="divide-y divide-border rounded-xl border border-border bg-bg">
            {context.requestedScopes.map((scope) => {
              const info = SCOPE_LABELS[scope];
              return (
                <li key={scope} className="flex items-start gap-2.5 p-3 text-xs">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold text-fg">{info?.title ?? scope}</div>
                    <div className="text-muted">{info?.detail ?? scope}</div>
                    <div className="break-all font-mono text-[11px] text-muted">{scope}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>

        {(safeTosUrl || safePolicyUrl) && (
          <div className="flex flex-wrap justify-center gap-4 text-xs text-muted">
            {safeTosUrl && (
              <a
                href={safeTosUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:text-brand hover:underline"
              >
                Terms of Service
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
            {safePolicyUrl && (
              <a
                href={safePolicyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 hover:text-brand hover:underline"
              >
                Privacy Policy
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
          </div>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="secondary"
            loading={submitting === "deny"}
            disabled={submitting !== null}
            onClick={() => handleDecision(false)}
          >
            Deny
          </Button>
          <Button
            type="button"
            variant="primary"
            loading={submitting === "approve"}
            disabled={submitting !== null}
            onClick={() => handleDecision(true)}
          >
            Approve Access
          </Button>
        </div>
      </section>
    </div>
  );
}

export default function Obv3OAuthAuthorizePage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-lg py-12">
          <div className="h-64 animate-pulse rounded-2xl border border-border bg-surface" />
        </div>
      }
    >
      <Obv3OAuthAuthorizeInner />
    </Suspense>
  );
}
