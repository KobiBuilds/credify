"use client";

import { type FormEvent, useState } from "react";
import { Copy, GraduationCap, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Input,
  Select,
  createLmsCourseRule,
  createLmsRegistration,
  deleteLmsCourseRule,
  deleteLmsRegistration,
  rotateLmsCourseRuleSecret,
  useAchievements,
  useLmsCourseRules,
  useLmsIssuanceEvents,
  useLmsRegistrations,
  useToast,
  useVariables,
  type DataTableColumn,
  type LmsCourseRuleDto,
  type LmsIssuanceEventDto,
  type LmsRegistrationDto,
} from "@credify/react-shared";
import { useTenant } from "../../../../context/tenant-context";

type ActiveTab = "registrations" | "rules" | "events";

function eventStatusVariant(
  status: LmsIssuanceEventDto["status"],
): "success" | "danger" | "warning" | "neutral" {
  if (status === "ISSUED") return "success";
  if (status === "FAILED") return "danger";
  if (status === "SKIPPED_SCORE") return "warning";
  return "neutral";
}

export default function LmsIntegrationsPage() {
  const { activeOrg, activeWorkspace } = useTenant();
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const effectiveRole = activeWorkspace?.role ?? activeOrg?.role ?? "VIEWER";
  const canManage = effectiveRole === "OWNER" || effectiveRole === "ADMIN";

  const [activeTab, setActiveTab] = useState<ActiveTab>("registrations");
  const [selectedRegFilter, setSelectedRegFilter] = useState<string>("");

  const regsQuery = useLmsRegistrations(activeOrg?.id, activeWorkspace?.id, true);
  const rulesQuery = useLmsCourseRules(
    activeOrg?.id,
    activeWorkspace?.id,
    selectedRegFilter || null,
    true,
  );
  const eventsQuery = useLmsIssuanceEvents(
    activeOrg?.id,
    activeWorkspace?.id,
    { page: 1, limit: 25 },
    true,
  );
  const achievementsQuery = useAchievements(activeOrg?.id, activeWorkspace?.id, true);

  const registrations = regsQuery.data?.items ?? [];
  const rules = rulesQuery.data?.items ?? [];
  const events = eventsQuery.data?.items ?? [];
  const achievements = achievementsQuery.data?.items ?? [];

  // Registration creation form state
  const [regModalOpen, setRegModalOpen] = useState(false);
  const [regName, setRegName] = useState("");
  const [regIssuer, setRegIssuer] = useState("");
  const [regClientId, setRegClientId] = useState("");
  const [regDeploymentId, setRegDeploymentId] = useState("");
  const [regAuthLoginUrl, setRegAuthLoginUrl] = useState("");
  const [regAuthTokenUrl, setRegAuthTokenUrl] = useState("");
  const [regJwksUrl, setRegJwksUrl] = useState("");
  const [regPlatformOrigin, setRegPlatformOrigin] = useState("");
  const [savingReg, setSavingReg] = useState(false);

  // Course rule creation form state
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [ruleRegistrationId, setRuleRegistrationId] = useState("");
  const [ruleAchievementId, setRuleAchievementId] = useState("");
  const [ruleContextId, setRuleContextId] = useState("");
  const [ruleContextTitle, setRuleContextTitle] = useState("");
  const [ruleMinScore, setRuleMinScore] = useState("");
  const [ruleAgsUrl, setRuleAgsUrl] = useState("");
  const [savingRule, setSavingRule] = useState(false);

  // One-time webhook secret reveal dialog
  const [revealedSecret, setRevealedSecret] = useState<{
    webhookUrl: string;
    webhookSecret: string;
  } | null>(null);

  async function copyText(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: `${label} copied`, variant: "success" });
    } catch {
      toast({ title: `Unable to copy ${label}`, variant: "error" });
    }
  }

  async function handleCreateRegistration(e: FormEvent) {
    e.preventDefault();
    if (!activeOrg || !activeWorkspace) return;
    setSavingReg(true);
    try {
      await createLmsRegistration(
        activeOrg.id,
        activeWorkspace.id,
        {
          provider: "lti-1.3",
          name: regName.trim(),
          issuer: regIssuer.trim(),
          clientId: regClientId.trim(),
          deploymentId: regDeploymentId.trim() || null,
          authLoginUrl: regAuthLoginUrl.trim(),
          authTokenUrl: regAuthTokenUrl.trim(),
          jwksUrl: regJwksUrl.trim(),
          platformInstanceOrigin: regPlatformOrigin.trim() || null,
        },
        apiBaseUrl,
      );
      toast({
        title: "LMS registration created",
        description: "Copy the generated LTI 1.3 tool URLs into your LMS developer key setup.",
        variant: "success",
      });
      setRegModalOpen(false);
      setRegName("");
      setRegIssuer("");
      setRegClientId("");
      setRegDeploymentId("");
      setRegAuthLoginUrl("");
      setRegAuthTokenUrl("");
      setRegJwksUrl("");
      setRegPlatformOrigin("");
      await regsQuery.mutate();
    } catch (err) {
      toast({
        title: "Failed to create LMS registration",
        description: err instanceof ApiError ? err.message : "Unexpected error.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setSavingReg(false);
    }
  }

  async function handleDeleteRegistration(reg: LmsRegistrationDto) {
    if (!activeOrg || !activeWorkspace) return;
    try {
      await deleteLmsRegistration(activeOrg.id, activeWorkspace.id, reg.id, apiBaseUrl);
      toast({ title: `Deleted ${reg.name}`, variant: "success" });
      await Promise.all([regsQuery.mutate(), rulesQuery.mutate()]);
    } catch (err) {
      toast({
        title: "Failed to delete registration",
        description: err instanceof ApiError ? err.message : "Unexpected error.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    }
  }

  async function handleCreateRule(e: FormEvent) {
    e.preventDefault();
    if (!activeOrg || !activeWorkspace) return;
    const regId = ruleRegistrationId || registrations[0]?.id || "";
    const achId = ruleAchievementId || achievements[0]?.id || "";
    if (!regId || !achId) {
      toast({
        title: "Select a registration and credential",
        variant: "error",
      });
      return;
    }

    setSavingRule(true);
    try {
      const parsedMinScore =
        ruleMinScore.trim().length > 0 ? Number.parseInt(ruleMinScore.trim(), 10) : null;
      const res = await createLmsCourseRule(
        activeOrg.id,
        activeWorkspace.id,
        {
          registrationId: regId,
          achievementId: achId,
          contextId: ruleContextId.trim(),
          contextTitle: ruleContextTitle.trim() || null,
          minimumScorePct: Number.isNaN(parsedMinScore ?? NaN) ? null : parsedMinScore,
          agsLineItemUrl: ruleAgsUrl.trim() || null,
        },
        apiBaseUrl,
      );
      setRuleModalOpen(false);
      setRuleContextId("");
      setRuleContextTitle("");
      setRuleMinScore("");
      setRuleAgsUrl("");
      setRevealedSecret({ webhookUrl: res.webhookUrl, webhookSecret: res.webhookSecret });
      await rulesQuery.mutate();
    } catch (err) {
      toast({
        title: "Failed to create course rule",
        description: err instanceof ApiError ? err.message : "Unexpected error.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setSavingRule(false);
    }
  }

  async function handleRotateRuleSecret(rule: LmsCourseRuleDto) {
    if (!activeOrg || !activeWorkspace) return;
    try {
      const res = await rotateLmsCourseRuleSecret(
        activeOrg.id,
        activeWorkspace.id,
        rule.id,
        apiBaseUrl,
      );
      setRevealedSecret({ webhookUrl: res.webhookUrl, webhookSecret: res.webhookSecret });
      toast({ title: "Webhook signing secret rotated", variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to rotate secret",
        description: err instanceof ApiError ? err.message : "Unexpected error.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    }
  }

  async function handleDeleteRule(rule: LmsCourseRuleDto) {
    if (!activeOrg || !activeWorkspace) return;
    try {
      await deleteLmsCourseRule(activeOrg.id, activeWorkspace.id, rule.id, apiBaseUrl);
      toast({ title: "Course rule deleted", variant: "success" });
      await rulesQuery.mutate();
    } catch (err) {
      toast({
        title: "Failed to delete rule",
        description: err instanceof ApiError ? err.message : "Unexpected error.",
        variant: "error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    }
  }

  const eventColumns: DataTableColumn<LmsIssuanceEventDto>[] = [
    {
      key: "recipient",
      header: "Learner",
      cell: (row) => (
        <div>
          <p className="font-medium text-fg">{row.recipientName}</p>
          <p className="text-xs text-muted">{row.recipientEmail}</p>
        </div>
      ),
    },
    {
      key: "source",
      header: "Source",
      cell: (row) => <Badge variant="neutral">{row.triggerSource}</Badge>,
    },
    {
      key: "score",
      header: "Score",
      cell: (row) => (
        <span className="text-xs font-mono text-fg">
          {row.scorePct !== null ? `${row.scorePct.toFixed(1)}%` : "—"}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant={eventStatusVariant(row.status)}>{row.status}</Badge>,
    },
    {
      key: "detail",
      header: "Credential / Detail",
      cell: (row) =>
        row.credentialId ? (
          <a
            href={`/c/${encodeURIComponent(row.credentialId)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-mono text-brand hover:underline"
          >
            {row.credentialId.slice(0, 8)}…
          </a>
        ) : (
          <span className="text-xs text-muted">{row.errorMessage || "—"}</span>
        ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">LMS Integrations (LTI 1.3)</h1>
          <p className="mt-1 text-sm text-muted">
            Connect Canvas, Moodle, or Open edX via 1EdTech LTI 1.3 Advantage & completion webhooks.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void regsQuery.mutate();
              void rulesQuery.mutate();
              void eventsQuery.mutate();
            }}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Refresh
          </Button>
          {canManage ? (
            <>
              <Button size="sm" variant="secondary" onClick={() => setRuleModalOpen(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add Course Rule
              </Button>
              <Button size="sm" onClick={() => setRegModalOpen(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add LMS Registration
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {/* Native Tab Bar */}
      <div role="tablist" aria-label="LMS sections" className="flex gap-2 border-b border-border">
        {(
          [
            { id: "registrations", label: `Platform Registrations (${registrations.length})` },
            { id: "rules", label: `Course Auto-Issuance Rules (${rules.length})` },
            { id: "events", label: `Issuance & Callback Log (${eventsQuery.data?.total ?? 0})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
              activeTab === tab.id
                ? "border-brand text-brand"
                : "border-transparent text-muted hover:text-fg"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab 1: Platform Registrations */}
      {activeTab === "registrations" ? (
        registrations.length === 0 ? (
          <EmptyState
            icon={<GraduationCap className="h-6 w-6" aria-hidden="true" />}
            title="No LMS platform registrations yet"
            description="Register Canvas, Moodle, or Open edX as an LTI 1.3 platform to auto-issue credentials on course completion."
            action={
              canManage ? (
                <Button onClick={() => setRegModalOpen(true)}>Add LMS Registration</Button>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-4">
            {registrations.map((reg) => (
              <div
                key={reg.id}
                className="rounded-xl border border-border bg-surface p-5 shadow-sm space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-base font-semibold text-fg">{reg.name}</h2>
                      <Badge variant={reg.isActive ? "success" : "neutral"}>
                        {reg.isActive ? "Active" : "Paused"}
                      </Badge>
                      <Badge variant="neutral">{reg.provider}</Badge>
                    </div>
                    <p className="mt-1 text-xs font-mono text-muted">
                      Issuer: {reg.issuer} · Client ID: {reg.clientId}
                      {reg.deploymentId
                        ? ` · Deployment: ${reg.deploymentId}`
                        : " · Deployment: Auto-pin"}
                    </p>
                  </div>
                  {canManage ? (
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => handleDeleteRegistration(reg)}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Delete
                    </Button>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-surface-elevated p-3 text-xs sm:grid-cols-2">
                  {(
                    [
                      ["OIDC Login URL", reg.toolUrls.oidcLoginUrl],
                      ["Target Launch URL", reg.toolUrls.launchUrl],
                      ["Deep Linking URL", reg.toolUrls.deepLinkUrl],
                      ["Tool Public JWKS URL", reg.toolUrls.jwksUrl],
                    ] as const
                  ).map(([label, url]) => (
                    <div key={label} className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-muted">{label}</p>
                        <p className="truncate font-mono text-fg">{url}</p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void copyText(url, label)}
                        aria-label={`Copy ${label}`}
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )
      ) : null}

      {/* Tab 2: Course Auto-Issuance Rules */}
      {activeTab === "rules" ? (
        <div className="space-y-4">
          {registrations.length > 0 ? (
            <div className="max-w-xs">
              <Select
                label="Filter by LMS Registration"
                value={selectedRegFilter}
                onChange={(e) => setSelectedRegFilter(e.target.value)}
                options={[
                  { value: "", label: "All Registrations" },
                  ...registrations.map((r) => ({ value: r.id, label: r.name })),
                ]}
              />
            </div>
          ) : null}

          {rules.length === 0 ? (
            <EmptyState
              icon={<GraduationCap className="h-6 w-6" aria-hidden="true" />}
              title="No course auto-issuance rules"
              description="Create a course rule manually or use LTI Deep Linking 2.0 directly inside your LMS course."
              action={
                canManage && registrations.length > 0 ? (
                  <Button onClick={() => setRuleModalOpen(true)}>Add Course Rule</Button>
                ) : undefined
              }
            />
          ) : (
            <div className="space-y-3">
              {rules.map((rule) => (
                <div
                  key={rule.id}
                  className="rounded-xl border border-border bg-surface p-4 shadow-sm space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="font-semibold text-fg">
                          {rule.contextTitle || rule.contextId}
                        </p>
                        <Badge variant={rule.isActive ? "success" : "neutral"}>
                          {rule.isActive ? "Active" : "Disabled"}
                        </Badge>
                        {rule.minimumScorePct !== null ? (
                          <Badge variant="warning">Min Score ≥ {rule.minimumScorePct}%</Badge>
                        ) : null}
                      </div>
                      <p className="text-xs font-mono text-muted">
                        Course Context: {rule.contextId} · Webhook: {rule.webhookUrl}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void copyText(rule.webhookUrl, "Webhook URL")}
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        Copy Webhook URL
                      </Button>
                      {canManage ? (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => void handleRotateRuleSecret(rule)}
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            Rotate Secret
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => void handleDeleteRule(rule)}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {/* Tab 3: Issuance & Callback Log */}
      {activeTab === "events" ? (
        <DataTable
          columns={eventColumns}
          data={events}
          rowKey={(row) => row.id}
          emptyState={
            <EmptyState
              title="No LMS issuance events yet"
              description="No LTI launches or completion webhooks recorded yet."
            />
          }
        />
      ) : null}

      {/* Create LMS Registration Dialog */}
      <Dialog
        open={regModalOpen}
        onClose={() => setRegModalOpen(false)}
        title="Add LTI 1.3 LMS Platform Registration"
      >
        <form onSubmit={handleCreateRegistration} className="space-y-4">
          <Input
            label="Registration Name"
            placeholder="Stanford Canvas Production"
            value={regName}
            onChange={(e) => setRegName(e.target.value)}
            required
          />
          <Input
            label="Platform Issuer URL (iss)"
            placeholder="https://canvas.instructure.com"
            value={regIssuer}
            onChange={(e) => setRegIssuer(e.target.value)}
            required
          />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label="Client ID"
              placeholder="10000000000001"
              value={regClientId}
              onChange={(e) => setRegClientId(e.target.value)}
              required
            />
            <Input
              label="Deployment ID (Optional)"
              placeholder="Auto-pinned on first launch"
              value={regDeploymentId}
              onChange={(e) => setRegDeploymentId(e.target.value)}
            />
          </div>
          <Input
            label="OIDC Auth Login URL"
            placeholder="https://sso.canvaslms.com/api/lti/authorize_redirect"
            value={regAuthLoginUrl}
            onChange={(e) => setRegAuthLoginUrl(e.target.value)}
            required
          />
          <Input
            label="OAuth2 Token URL (AGS)"
            placeholder="https://sso.canvaslms.com/login/oauth2/token"
            value={regAuthTokenUrl}
            onChange={(e) => setRegAuthTokenUrl(e.target.value)}
            required
          />
          <Input
            label="Platform Public JWKS URL"
            placeholder="https://sso.canvaslms.com/api/lti/security/jwks"
            value={regJwksUrl}
            onChange={(e) => setRegJwksUrl(e.target.value)}
            required
          />
          <Input
            label="Platform Instance Origin (Optional)"
            placeholder="https://school.instructure.com"
            value={regPlatformOrigin}
            onChange={(e) => setRegPlatformOrigin(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setRegModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={savingReg}>
              Create Registration
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Create Course Rule Dialog */}
      <Dialog
        open={ruleModalOpen}
        onClose={() => setRuleModalOpen(false)}
        title="Add Course Auto-Issuance Rule"
      >
        <form onSubmit={handleCreateRule} className="space-y-4">
          <Select
            label="LMS Registration"
            value={ruleRegistrationId || registrations[0]?.id || ""}
            onChange={(e) => setRuleRegistrationId(e.target.value)}
            options={registrations.map((r) => ({ value: r.id, label: r.name }))}
          />
          <Select
            label="Credential"
            value={ruleAchievementId || achievements[0]?.id || ""}
            onChange={(e) => setRuleAchievementId(e.target.value)}
            options={achievements.map((a) => ({ value: a.id, label: a.name }))}
          />
          <Input
            label="LMS Course Context ID"
            placeholder="course-cs101"
            value={ruleContextId}
            onChange={(e) => setRuleContextId(e.target.value)}
            required
          />
          <Input
            label="Course Title (Optional)"
            placeholder="CS101 Distributed Systems"
            value={ruleContextTitle}
            onChange={(e) => setRuleContextTitle(e.target.value)}
          />
          <Input
            label="Minimum Score % (Optional, 0-100)"
            type="number"
            min={0}
            max={100}
            placeholder="80"
            value={ruleMinScore}
            onChange={(e) => setRuleMinScore(e.target.value)}
          />
          <Input
            label="AGS Lineitem URL (Optional)"
            placeholder="https://lms.example.edu/api/lti/courses/1/line_items/10"
            value={ruleAgsUrl}
            onChange={(e) => setRuleAgsUrl(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setRuleModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={savingRule}>
              Create Course Rule
            </Button>
          </div>
        </form>
      </Dialog>

      {/* One-time Webhook Secret Reveal Dialog */}
      <Dialog
        open={revealedSecret !== null}
        onClose={() => setRevealedSecret(null)}
        title="Course Completion Webhook Secret (Shown Once)"
      >
        {revealedSecret ? (
          <div className="space-y-4 text-sm">
            <p className="text-muted">
              Store this HMAC-SHA256 signing secret safely. Sign completion webhooks with{" "}
              <code className="font-mono">
                X-Credify-Lms-Signature: t=&lt;unix&gt;,v1=&lt;hmac&gt;
              </code>{" "}
              over <code className="font-mono">{`\${t}.\${rawBody}`}</code>.
            </p>
            <div className="space-y-2 rounded-lg border border-border bg-surface-elevated p-3 font-mono text-xs">
              <div>
                <p className="text-muted">Webhook URL</p>
                <p className="break-all text-fg">{revealedSecret.webhookUrl}</p>
              </div>
              <div>
                <p className="text-muted">HMAC Secret</p>
                <p className="break-all font-semibold text-fg">{revealedSecret.webhookSecret}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => void copyText(revealedSecret.webhookSecret, "Webhook secret")}
              >
                <Copy className="h-4 w-4" aria-hidden="true" />
                Copy Secret
              </Button>
              <Button onClick={() => setRevealedSecret(null)}>Done</Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
