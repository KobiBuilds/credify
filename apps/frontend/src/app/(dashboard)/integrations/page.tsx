"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Blocks,
  Bot,
  Code2,
  Copy,
  Download,
  GraduationCap,
  KeyRound,
  Play,
  Webhook,
} from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  CREDIFY_API_VERSION,
  Input,
  Select,
  dryRunV1Credential,
  useAchievements,
  useToast,
  useVariables,
  type DryRunCredentialResponseDto,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";
import {
  NOCODE_RECIPES,
  buildCredentialsEndpointUrl,
  buildMakeBlueprintJson,
  buildN8nWorkflowJson,
  buildZapierWebhookRecipe,
  type NoCodeRecipeId,
} from "../../../lib/nocode-blueprints";

function triggerJsonDownload(filename: string, payload: Record<string, unknown>) {
  const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function IntegrationsHubPage() {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();
  const { user, activeOrg, activeWorkspace } = useTenant();

  const effectiveWorkspaceRole = activeWorkspace.role ?? activeOrg.role;
  const canRunDryRun =
    activeOrg.role === "OWNER" ||
    activeOrg.role === "ADMIN" ||
    effectiveWorkspaceRole === "OWNER" ||
    effectiveWorkspaceRole === "ADMIN" ||
    effectiveWorkspaceRole === "MEMBER";

  const achievementsQuery = useAchievements(activeOrg.id, activeWorkspace.id, true);
  const achievements = useMemo(
    () => achievementsQuery.data?.items ?? [],
    [achievementsQuery.data?.items],
  );

  const [selectedAchievementId, setSelectedAchievementId] = useState("");
  const [sampleRecipientName, setSampleRecipientName] = useState(user.name || "Ada Lovelace");
  const [sampleRecipientEmail, setSampleRecipientEmail] = useState(user.email || "ada@example.org");
  const [runningDryRun, setRunningDryRun] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<DryRunCredentialResponseDto | null>(null);
  const [dryRunError, setDryRunError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedAchievementId("");
    setDryRunResult(null);
    setDryRunError(null);
  }, [activeOrg.id, activeWorkspace.id]);

  useEffect(() => {
    if (achievements.length === 0) {
      setSelectedAchievementId("");
    } else if (!achievements.some((a) => a.id === selectedAchievementId)) {
      setSelectedAchievementId(achievements[0]!.id);
    }
  }, [achievements, selectedAchievementId]);

  const selectedAchievement = useMemo(
    () => achievements.find((a) => a.id === selectedAchievementId) ?? null,
    [achievements, selectedAchievementId],
  );

  const endpointUrl = buildCredentialsEndpointUrl(apiBaseUrl);
  const zapierRecipe = useMemo(
    () =>
      buildZapierWebhookRecipe({
        apiBaseUrl,
        achievementId: selectedAchievementId,
        recipientName: sampleRecipientName,
        recipientEmail: sampleRecipientEmail,
      }),
    [apiBaseUrl, sampleRecipientEmail, sampleRecipientName, selectedAchievementId],
  );

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: `${label} copied`, variant: "success" });
    } catch {
      toast({ title: `Unable to copy ${label}`, variant: "error" });
    }
  }

  function handleDownloadBlueprint(recipeId: NoCodeRecipeId, platform: "n8n" | "make") {
    const input = {
      recipeId,
      apiBaseUrl,
      achievementId: selectedAchievementId,
      achievementName: selectedAchievement?.name,
    };
    const json = platform === "n8n" ? buildN8nWorkflowJson(input) : buildMakeBlueprintJson(input);
    const filename = `credify-${recipeId}-${platform}-blueprint.json`;
    triggerJsonDownload(filename, json);
    toast({
      title: `Downloaded ${platform === "n8n" ? "n8n workflow" : "Make blueprint"}`,
      description: `Replace YOUR_CREDIFY_API_KEY in ${platform === "n8n" ? "n8n" : "Make"} with an API key from API Keys.`,
      variant: "success",
    });
  }

  async function handleRunDryRun() {
    if (!canRunDryRun) return;
    setRunningDryRun(true);
    setDryRunError(null);
    setDryRunResult(null);
    try {
      const payload = selectedAchievementId
        ? {
            achievementId: selectedAchievementId,
            recipientName: sampleRecipientName.trim() || "Ada Lovelace",
            recipientEmail: sampleRecipientEmail.trim() || "ada@example.org",
            sendRecipientEmail: false,
          }
        : {
            achievementName: "No-Code Automation Preview",
            achievementDescription: "Dry-run validation from Credify Integrations Hub.",
            recipientName: sampleRecipientName.trim() || "Ada Lovelace",
            recipientEmail: sampleRecipientEmail.trim() || "ada@example.org",
            sendRecipientEmail: false,
          };
      const res = await dryRunV1Credential(activeOrg.id, activeWorkspace.id, payload, apiBaseUrl);
      setDryRunResult(res);
      toast({
        title: "Dry-run payload validated",
        description: "Zero credentials were persisted or emailed.",
        variant: "success",
      });
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "Dry-run validation failed.";
      setDryRunError(message);
      toast({ title: "Dry-run failed", description: message, variant: "error" });
    } finally {
      setRunningDryRun(false);
    }
  }

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-brand">
          <Blocks className="h-4 w-4" aria-hidden="true" />
          <span>Automation &amp; Ecosystem</span>
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-fg">Integrations Hub</h1>
        <p className="text-sm text-muted">
          Automate Open Badges 3.0 credential issuance from no-code tools (n8n, Make, Zapier), LTI
          1.3 LMS platforms, AI agents via MCP, or our typed B2B REST API &amp; SDKs.
        </p>
      </div>

      {/* Connected Ecosystem Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Link
          href="/integrations/lms"
          className="group rounded-2xl border border-border bg-surface p-5 transition-colors hover:border-brand/50"
        >
          <div className="flex items-center justify-between">
            <GraduationCap className="h-5 w-5 text-brand" aria-hidden="true" />
            <ArrowRight
              className="h-4 w-4 text-muted transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
          <h2 className="mt-3 text-sm font-semibold text-fg">LMS (LTI 1.3)</h2>
          <p className="mt-1 text-xs text-muted">
            Connect Canvas, Moodle, Blackboard, or Brightspace for automatic grade-triggered
            issuance.
          </p>
        </Link>

        <Link
          href="/api-keys"
          className="group rounded-2xl border border-border bg-surface p-5 transition-colors hover:border-brand/50"
        >
          <div className="flex items-center justify-between">
            <Bot className="h-5 w-5 text-brand" aria-hidden="true" />
            <ArrowRight
              className="h-4 w-4 text-muted transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
          <h2 className="mt-3 text-sm font-semibold text-fg">MCP Server &amp; API Keys</h2>
          <p className="mt-1 text-xs text-muted">
            Create scoped TEST or LIVE API keys for n8n/Make/Zapier or connect OAuth 2.1 MCP
            clients.
          </p>
        </Link>

        <Link
          href="/webhooks"
          className="group rounded-2xl border border-border bg-surface p-5 transition-colors hover:border-brand/50"
        >
          <div className="flex items-center justify-between">
            <Code2 className="h-5 w-5 text-brand" aria-hidden="true" />
            <ArrowRight
              className="h-4 w-4 text-muted transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
          <h2 className="mt-3 text-sm font-semibold text-fg">B2B API, Webhooks &amp; SDKs</h2>
          <p className="mt-1 text-xs text-muted">
            Subscribe to HMAC-signed lifecycle webhooks and integrate with <code>@credify/sdk</code>{" "}
            and <code>@credify/cli</code>.
          </p>
        </Link>
      </div>

      {/* No-Code Automation Configurator (F037 §4.4) */}
      <section
        aria-label="No-Code Automation Blueprints"
        data-testid="nocode-automation-section"
        className="rounded-2xl border border-border bg-surface p-6 space-y-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-fg">
              No-Code Automation (n8n, Make &amp; Zapier)
            </h2>
            <p className="mt-1 text-xs text-muted">
              Select a workspace Achievement below to parameterize downloadable workflow templates.
              Blueprints use a <code>YOUR_CREDIFY_API_KEY</code> placeholder and never embed live
              secrets.
            </p>
          </div>
          <Badge variant="brand">Credify-Version: {CREDIFY_API_VERSION}</Badge>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <Select
              label="Target Achievement (ach_...)"
              value={selectedAchievementId}
              onChange={(e) => setSelectedAchievementId(e.target.value)}
              data-testid="integrations-achievement-select"
              options={
                achievements.length > 0
                  ? achievements.map((ach) => ({
                      value: ach.id,
                      label: `${ach.name} (${ach.id})`,
                    }))
                  : [{ value: "", label: "No achievements yet — uses placeholder ID" }]
              }
            />
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-medium text-fg">Issuance Endpoint</p>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-elevated px-3 py-2 font-mono text-xs text-fg">
              <span className="truncate" data-testid="integrations-endpoint-url">
                POST {endpointUrl}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void copyText(endpointUrl, "Endpoint URL")}
                aria-label="Copy endpoint URL"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
            <p className="text-xs text-muted">
              Authenticate with{" "}
              <Link href="/api-keys" className="text-brand underline">
                API Keys
              </Link>{" "}
              using <code>Authorization: Bearer YOUR_CREDIFY_API_KEY</code>.
            </p>
          </div>
        </div>

        {/* 4 Downloadable n8n & Make Blueprint Cards */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {NOCODE_RECIPES.map((recipe) => (
            <div
              key={recipe.id}
              data-testid={`nocode-recipe-${recipe.id}`}
              className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-surface-elevated/40 p-4"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-fg">{recipe.title}</h3>
                  <Badge variant="neutral">{recipe.sourceApp}</Badge>
                </div>
                <p className="text-xs text-muted">{recipe.description}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => handleDownloadBlueprint(recipe.id, "n8n")}
                  data-testid={`download-n8n-${recipe.id}`}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download n8n JSON
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => handleDownloadBlueprint(recipe.id, "make")}
                  data-testid={`download-make-${recipe.id}`}
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download Make JSON
                </Button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Zapier Webhooks / OpenAPI Recipe + Signed-In Dry-Run Payload Tester */}
      <section
        aria-label="Zapier Webhooks and Dry-Run Payload Tester"
        data-testid="zapier-dry-run-section"
        className="rounded-2xl border border-border bg-surface p-6 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Webhook className="h-4 w-4 text-brand" aria-hidden="true" />
              <h2 className="text-lg font-semibold text-fg">
                Zapier Webhooks Recipe &amp; Dry-Run Payload Tester
              </h2>
            </div>
            <p className="text-xs text-muted">
              Configure a Zapier &ldquo;Webhooks by Zapier → Custom Request (POST)&rdquo; action or
              import our OpenAPI 3.1 spec. Test your payload below using your active dashboard
              session — never paste API keys into your browser.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              void copyText(JSON.stringify(zapierRecipe, null, 2), "Zapier Webhooks JSON recipe")
            }
            data-testid="copy-zapier-recipe-button"
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            Copy Zapier Recipe
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            label="Sample recipient name"
            value={sampleRecipientName}
            onChange={(e) => setSampleRecipientName(e.target.value)}
            placeholder="Ada Lovelace"
          />
          <Input
            label="Sample recipient email"
            type="email"
            value={sampleRecipientEmail}
            onChange={(e) => setSampleRecipientEmail(e.target.value)}
            placeholder="ada@example.org"
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">
              Client-Side Request Preview (Secret-Free)
            </p>
            <span className="inline-flex items-center gap-1 text-xs text-muted">
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              Uses placeholder <code>YOUR_CREDIFY_API_KEY</code>
            </span>
          </div>
          <pre
            tabIndex={0}
            aria-label="Zapier Webhooks JSON request preview"
            data-testid="zapier-payload-preview"
            className="max-h-72 overflow-auto rounded-xl border border-border bg-bg p-4 font-mono text-xs text-fg focus:outline-none focus:ring-2 focus:ring-brand/40"
          >
            {JSON.stringify(zapierRecipe, null, 2)}
          </pre>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          {canRunDryRun ? (
            <Button
              type="button"
              loading={runningDryRun}
              onClick={() => void handleRunDryRun()}
              data-testid="run-dry-run-button"
            >
              <Play className="h-4 w-4" aria-hidden="true" />
              Run Signed-In Dry Run (/v1/credentials/dry-run)
            </Button>
          ) : (
            <div
              data-testid="dry-run-viewer-disabled"
              className="flex items-center gap-2 text-xs text-muted"
            >
              <Button type="button" disabled>
                <Play className="h-4 w-4" aria-hidden="true" />
                Run Signed-In Dry Run (/v1/credentials/dry-run)
              </Button>
              <span>Requires Member or Admin role (workspace:credentials:write).</span>
            </div>
          )}
        </div>

        {dryRunError ? (
          <div
            role="alert"
            data-testid="dry-run-error"
            className="rounded-xl border border-danger/40 bg-danger/10 p-3.5 text-sm text-danger"
          >
            {dryRunError}
          </div>
        ) : null}

        {dryRunResult ? (
          <div
            role="status"
            data-testid="dry-run-result"
            className="space-y-2 rounded-xl border border-success/40 bg-success/10 p-4"
          >
            <p className="text-sm font-semibold text-success">
              Dry-run passed — valid OB 3.0 payload (nothing persisted)
            </p>
            <pre
              tabIndex={0}
              aria-label="Signed-in dry-run validation response"
              className="max-h-64 overflow-auto rounded-lg border border-border bg-bg p-3 font-mono text-xs text-fg focus:outline-none focus:ring-2 focus:ring-brand/40"
            >
              {JSON.stringify(dryRunResult, null, 2)}
            </pre>
          </div>
        ) : null}
      </section>
    </div>
  );
}
