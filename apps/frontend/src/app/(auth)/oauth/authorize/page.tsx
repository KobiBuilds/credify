"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Bot, ShieldAlert, ShieldCheck } from "lucide-react";
import {
  ALL_API_KEY_SCOPES,
  ApiError,
  Badge,
  Button,
  Select,
  submitMcpAuthorizeDecision,
  useAuthMe,
  useMcpAuthorizeContext,
  useVariables,
  type ApiKeyModeValue,
  type ApiKeyScope,
} from "@credify/react-shared";
import { safeNavigateExternal } from "../../../../lib/navigation";

function extractCallbackBadgeLabel(redirectUri: string): string {
  try {
    const parsed = new URL(redirectUri);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return `${parsed.protocol}//${parsed.host}`;
    }
    return `${parsed.protocol}//${parsed.host || parsed.pathname}`;
  } catch {
    return "Unrecognized callback";
  }
}

function OAuthAuthorizeContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiBaseUrl } = useVariables();

  const rawQueryString = searchParams.toString();
  const meQuery = useAuthMe(true);

  const isUnauthenticated =
    !meQuery.isLoading && (!meQuery.data?.user || meQuery.error?.statusCode === 401);

  useEffect(() => {
    if (isUnauthenticated) {
      const returnPath = rawQueryString ? `/oauth/authorize?${rawQueryString}` : "/oauth/authorize";
      router.replace(`/login?returnTo=${encodeURIComponent(returnPath)}`);
    }
  }, [isUnauthenticated, rawQueryString, router]);

  const contextQuery = useMcpAuthorizeContext(
    rawQueryString,
    Boolean(meQuery.data?.user && rawQueryString.length > 0),
  );

  const ctx = contextQuery.data;

  const [selectedOrgId, setSelectedOrgId] = useState<string>("");
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>("");
  const [mode, setMode] = useState<ApiKeyModeValue>("TEST");
  const [selectedScopes, setSelectedScopes] = useState<ApiKeyScope[]>([]);
  const [submitting, setSubmitting] = useState<"approve" | "deny" | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const effectiveOrg = useMemo(() => {
    if (!ctx || ctx.eligibleTargets.length === 0) return null;
    return (
      ctx.eligibleTargets.find((o) => o.organizationId === selectedOrgId) ?? ctx.eligibleTargets[0]
    );
  }, [ctx, selectedOrgId]);

  const effectiveWorkspace = useMemo(() => {
    if (!effectiveOrg || effectiveOrg.workspaces.length === 0) return null;
    return (
      effectiveOrg.workspaces.find((w) => w.workspaceId === selectedWorkspaceId) ??
      effectiveOrg.workspaces[0]
    );
  }, [effectiveOrg, selectedWorkspaceId]);

  useEffect(() => {
    if (!ctx || !effectiveOrg || !effectiveWorkspace) return;
    if (!selectedOrgId) {
      setSelectedOrgId(effectiveOrg.organizationId);
    }
    if (
      !selectedWorkspaceId ||
      !effectiveOrg.workspaces.some((w) => w.workspaceId === selectedWorkspaceId)
    ) {
      setSelectedWorkspaceId(effectiveWorkspace.workspaceId);
    }
    const allowedSet = new Set(effectiveWorkspace.allowedScopes);
    const defaultScopes = ctx.requestedScopes.filter((s) => allowedSet.has(s));
    setSelectedScopes(defaultScopes.length > 0 ? defaultScopes : effectiveWorkspace.allowedScopes);
  }, [ctx, effectiveOrg, effectiveWorkspace, selectedOrgId, selectedWorkspaceId]);

  function toggleScope(scope: ApiKeyScope) {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((item) => item !== scope) : [...prev, scope],
    );
  }

  async function handleDecision(decision: "approve" | "deny") {
    if (!ctx) return;
    setSubmitError(null);
    setSubmitting(decision);
    try {
      const res = await submitMcpAuthorizeDecision(
        {
          clientId: ctx.client.clientId,
          redirectUri: ctx.redirectUri,
          ...(ctx.state ? { state: ctx.state } : {}),
          codeChallenge: ctx.codeChallenge,
          codeChallengeMethod: "S256",
          ...(ctx.resource ? { resource: ctx.resource } : {}),
          decision,
          ...(decision === "approve"
            ? {
                organizationId: effectiveOrg?.organizationId,
                workspaceId: effectiveWorkspace?.workspaceId,
                mode,
                scopes: selectedScopes,
              }
            : {}),
        },
        apiBaseUrl,
      );
      if (
        !safeNavigateExternal(res.redirectTo, {
          allowNativeSchemes: ["cursor:", "claude:"],
        })
      ) {
        setSubmitError("OAuth callback redirect URL failed safety validation.");
        setSubmitting(null);
      }
    } catch (err) {
      setSubmitError(
        err instanceof ApiError ? err.message : "Failed to complete authorization decision.",
      );
      setSubmitting(null);
    }
  }

  if (meQuery.isLoading || isUnauthenticated) {
    return (
      <div className="space-y-3 text-center">
        <p className="text-sm text-muted">Checking your Credify session…</p>
      </div>
    );
  }

  if (!rawQueryString) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-danger">
          <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          <h1 className="text-lg font-semibold">Invalid authorization request</h1>
        </div>
        <p className="text-sm text-muted">
          Required OAuth 2.1 parameters (<code>client_id</code>, <code>redirect_uri</code>,{" "}
          <code>code_challenge</code>) are missing.
        </p>
      </div>
    );
  }

  if (contextQuery.isLoading) {
    return <p className="text-sm text-muted">Loading AI agent authorization request…</p>;
  }

  if (contextQuery.error || !ctx) {
    return (
      <div className="space-y-4" role="alert">
        <div className="flex items-center gap-2 text-danger">
          <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          <h1 className="text-lg font-semibold">Authorization request rejected</h1>
        </div>
        <p className="text-sm text-muted">
          {contextQuery.error?.message || "Unable to verify OAuth client registration."}
        </p>
      </div>
    );
  }

  const allowedSet = new Set<ApiKeyScope>(effectiveWorkspace?.allowedScopes ?? []);
  const callbackLabel = extractCallbackBadgeLabel(ctx.redirectUri);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-brand/15 text-brand">
            <Bot className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-fg">Authorize AI Agent (MCP)</h1>
            <p className="text-xs text-muted">
              Signed in as <strong className="text-fg">{meQuery.data?.user.email}</strong>
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-surface-elevated p-3.5 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-fg">{ctx.client.clientName}</span>
            <Badge variant="neutral">{callbackLabel}</Badge>
          </div>
          <p className="text-xs text-muted">
            This client will only receive access to the single Organization, Workspace, environment
            mode, and scopes you approve below.
          </p>
        </div>
      </div>

      {submitError && (
        <div
          role="alert"
          className="rounded-lg border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
        >
          {submitError}
        </div>
      )}

      {ctx.eligibleTargets.length === 0 ? (
        <div
          role="alert"
          className="rounded-xl border border-warning/40 bg-warning/10 p-4 text-sm text-fg"
        >
          You do not currently belong to any organization workspace eligible for MCP authorization.
        </div>
      ) : (
        <div className="space-y-4">
          <Select
            label="Organization"
            value={effectiveOrg?.organizationId ?? ""}
            onChange={(e) => {
              const nextOrgId = e.target.value;
              setSelectedOrgId(nextOrgId);
              const nextOrg = ctx.eligibleTargets.find((o) => o.organizationId === nextOrgId);
              setSelectedWorkspaceId(nextOrg?.workspaces[0]?.workspaceId ?? "");
            }}
            options={ctx.eligibleTargets.map((org) => ({
              value: org.organizationId,
              label: `${org.organizationName} (${org.organizationSlug})`,
            }))}
          />

          <Select
            label="Workspace"
            value={effectiveWorkspace?.workspaceId ?? ""}
            onChange={(e) => setSelectedWorkspaceId(e.target.value)}
            options={(effectiveOrg?.workspaces ?? []).map((ws) => ({
              value: ws.workspaceId,
              label: `${ws.workspaceName} (${ws.workspaceSlug})`,
            }))}
          />

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-fg">Environment Mode</legend>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                aria-pressed={mode === "TEST"}
                onClick={() => setMode("TEST")}
                className={`rounded-xl border px-3 py-2.5 text-left text-xs transition-colors ${
                  mode === "TEST"
                    ? "border-brand bg-brand/10 text-fg"
                    : "border-border bg-surface text-muted hover:text-fg"
                }`}
              >
                <div className="font-semibold">TEST Sandbox</div>
                <div className="mt-0.5 text-[11px] opacity-80">Zero quota, watermarked</div>
              </button>
              <button
                type="button"
                aria-pressed={mode === "LIVE"}
                onClick={() => setMode("LIVE")}
                className={`rounded-xl border px-3 py-2.5 text-left text-xs transition-colors ${
                  mode === "LIVE"
                    ? "border-brand bg-brand/10 text-fg"
                    : "border-border bg-surface text-muted hover:text-fg"
                }`}
              >
                <div className="font-semibold">LIVE Production</div>
                <div className="mt-0.5 text-[11px] opacity-80">Real credentials & emails</div>
              </button>
            </div>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-fg">Granted Scopes</legend>
            <div className="grid grid-cols-2 gap-2">
              {ALL_API_KEY_SCOPES.map((scope) => {
                const permitted = allowedSet.has(scope);
                const checked = permitted && selectedScopes.includes(scope);
                return (
                  <label
                    key={scope}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                      permitted
                        ? "border-border text-fg"
                        : "cursor-not-allowed border-border/50 bg-surface-elevated/40 text-muted opacity-60"
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={!permitted}
                      checked={checked}
                      onChange={() => toggleScope(scope)}
                    />
                    <span className="font-mono">{scope}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        </div>
      )}

      <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
        <Button
          type="button"
          variant="secondary"
          disabled={submitting !== null}
          loading={submitting === "deny"}
          onClick={() => handleDecision("deny")}
        >
          Deny
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={submitting !== null || !effectiveWorkspace || selectedScopes.length === 0}
          loading={submitting === "approve"}
          onClick={() => handleDecision("approve")}
        >
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          Approve Access
        </Button>
      </div>
    </div>
  );
}

export default function OAuthAuthorizePage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading authorization…</p>}>
      <OAuthAuthorizeContent />
    </Suspense>
  );
}
