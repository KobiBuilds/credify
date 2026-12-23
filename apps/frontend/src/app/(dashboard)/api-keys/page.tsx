"use client";

import { type FormEvent, useState } from "react";
import { Ban, Bot, Copy, KeyRound, Plus } from "lucide-react";
import { trimTrailingSlashes } from "@credify/helpers";
import {
  ALL_API_KEY_SCOPES,
  ApiError,
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Input,
  Select,
  createApiKey,
  revokeApiKey,
  revokeMcpGrant,
  useApiKeys,
  useMcpGrants,
  useToast,
  useVariables,
  type ApiKeyDto,
  type ApiKeyModeValue,
  type ApiKeyScope,
  type DataTableColumn,
  type McpConnectedGrantDto,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";

export default function ApiKeysPage() {
  const { activeOrg, activeWorkspace } = useTenant();
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const effectiveRole = activeWorkspace?.role ?? activeOrg?.role ?? "VIEWER";
  const canRead =
    effectiveRole === "OWNER" || effectiveRole === "ADMIN" || effectiveRole === "MEMBER";
  const canManage = effectiveRole === "OWNER" || effectiveRole === "ADMIN";

  const keysQuery = useApiKeys(activeOrg?.id, activeWorkspace?.id, canRead);
  const grantsQuery = useMcpGrants(activeOrg?.id, activeWorkspace?.id, canRead);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [mode, setMode] = useState<ApiKeyModeValue>("LIVE");
  const [scopes, setScopes] = useState<ApiKeyScope[]>([
    "credentials:read",
    "credentials:write",
    "designs:read",
    "achievements:read",
  ]);
  const [creating, setCreating] = useState(false);
  const [createdRawKey, setCreatedRawKey] = useState<string | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<ApiKeyDto | null>(null);
  const [revoking, setRevoking] = useState(false);

  const [revokeGrantTarget, setRevokeGrantTarget] = useState<McpConnectedGrantDto | null>(null);
  const [revokingGrant, setRevokingGrant] = useState(false);

  const mcpServerUrl = `${trimTrailingSlashes(apiBaseUrl)}/mcp`;
  const mcpConfigSnippet = JSON.stringify(
    {
      mcpServers: {
        credify: {
          url: mcpServerUrl,
          headers: {
            Authorization: "Bearer <YOUR_CREDIFY_API_KEY>",
          },
        },
      },
    },
    null,
    2,
  );

  function toggleScope(scope: ApiKeyScope) {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((item) => item !== scope) : [...prev, scope],
    );
  }

  async function handleCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeOrg || !activeWorkspace || scopes.length === 0) return;
    setCreating(true);
    try {
      const res = await createApiKey(
        activeOrg.id,
        activeWorkspace.id,
        {
          name: name.trim(),
          mode,
          scopes,
        },
        apiBaseUrl,
      );
      setCreatedRawKey(res.rawKey);
      setName("");
      await keysQuery.mutate();
      toast({ variant: "success", title: "API key created" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to create API key",
        description: err instanceof ApiError ? err.message : "Unexpected error",
      });
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke() {
    if (!activeOrg || !activeWorkspace || !revokeTarget) return;
    setRevoking(true);
    try {
      await revokeApiKey(activeOrg.id, activeWorkspace.id, revokeTarget.id, apiBaseUrl);
      await keysQuery.mutate();
      setRevokeTarget(null);
      toast({ variant: "success", title: "API key revoked" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to revoke API key",
        description: err instanceof ApiError ? err.message : "Unexpected error",
      });
    } finally {
      setRevoking(false);
    }
  }

  async function handleRevokeGrant() {
    if (!activeOrg || !activeWorkspace || !revokeGrantTarget) return;
    setRevokingGrant(true);
    try {
      await revokeMcpGrant(
        activeOrg.id,
        activeWorkspace.id,
        revokeGrantTarget.familyId,
        apiBaseUrl,
      );
      await grantsQuery.mutate();
      setRevokeGrantTarget(null);
      toast({ variant: "success", title: "Connected AI agent revoked" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to revoke connected AI agent",
        description: err instanceof ApiError ? err.message : "Unexpected error",
      });
    } finally {
      setRevokingGrant(false);
    }
  }

  async function handleCopyText(value: string, successTitle = "Copied to clipboard") {
    try {
      await navigator.clipboard.writeText(value);
      toast({ variant: "success", title: successTitle });
    } catch {
      toast({ variant: "info", title: "Select and copy the value manually" });
    }
  }

  if (!canRead) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">API Keys</h1>
          <p className="mt-1 text-sm text-muted">
            Manage workspace-scoped B2B credentials for /api/v1/* and MCP agents.
          </p>
        </div>
        <EmptyState
          icon={<KeyRound className="h-6 w-6" aria-hidden="true" />}
          title="API key access restricted"
          description="Only Organization Owners, Admins, and Workspace Members can view API keys."
        />
      </div>
    );
  }

  const columns: DataTableColumn<ApiKeyDto>[] = [
    {
      key: "name",
      header: "Key Name",
      cell: (row) => (
        <div className="space-y-0.5">
          <div className="font-medium text-fg">{row.name}</div>
          <div className="font-mono text-xs text-muted">{row.keyPrefix}…</div>
        </div>
      ),
    },
    {
      key: "mode",
      header: "Mode",
      cell: (row) => (
        <Badge variant={row.mode === "TEST" ? "warning" : "success"}>{row.mode}</Badge>
      ),
    },
    {
      key: "scopes",
      header: "Scopes",
      cell: (row) => (
        <div className="flex flex-wrap gap-1">
          {row.scopes.map((scope) => (
            <Badge key={scope} variant="neutral">
              {scope}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      key: "apiVersion",
      header: "API Version",
      cell: (row) => <span className="font-mono text-xs text-muted">{row.apiVersion}</span>,
    },
    {
      key: "status",
      header: "Status",
      cell: (row) =>
        row.revokedAt ? (
          <Badge variant="danger">Revoked</Badge>
        ) : (
          <Badge variant="success">Active</Badge>
        ),
    },
    {
      key: "lastUsedAt",
      header: "Last Used",
      cell: (row) => (
        <span className="text-xs text-muted">
          {row.lastUsedAt ? new Date(row.lastUsedAt).toLocaleString() : "Never"}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      cell: (row) =>
        canManage && !row.revokedAt ? (
          <Button variant="ghost" size="sm" onClick={() => setRevokeTarget(row)}>
            <Ban className="h-4 w-4 text-danger" aria-hidden="true" />
            Revoke
          </Button>
        ) : null,
    },
  ];

  const grantColumns: DataTableColumn<McpConnectedGrantDto>[] = [
    {
      key: "clientName",
      header: "AI Agent",
      cell: (row) => (
        <div className="space-y-0.5">
          <div className="font-medium text-fg">{row.clientName}</div>
          <div className="font-mono text-xs text-muted">{row.accessTokenPrefix}…</div>
        </div>
      ),
    },
    {
      key: "userEmail",
      header: "Authorized By",
      cell: (row) => <span className="text-xs text-muted">{row.userEmail}</span>,
    },
    {
      key: "mode",
      header: "Mode",
      cell: (row) => (
        <Badge variant={row.mode === "TEST" ? "warning" : "success"}>{row.mode}</Badge>
      ),
    },
    {
      key: "scopes",
      header: "Scopes",
      cell: (row) => (
        <div className="flex flex-wrap gap-1">
          {row.scopes.map((scope) => (
            <Badge key={scope} variant="neutral">
              {scope}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      key: "lastUsedAt",
      header: "Last Used",
      cell: (row) => (
        <span className="text-xs text-muted">
          {row.lastUsedAt ? new Date(row.lastUsedAt).toLocaleString() : "Never"}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      cell: (row) =>
        canManage ? (
          <Button variant="ghost" size="sm" onClick={() => setRevokeGrantTarget(row)}>
            <Ban className="h-4 w-4 text-danger" aria-hidden="true" />
            Revoke
          </Button>
        ) : null,
    },
  ];

  const items = keysQuery.data?.items ?? [];
  const grantItems = grantsQuery.data?.items ?? [];

  return (
    <div className="space-y-8">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-fg">API Keys</h1>
            <p className="mt-1 text-sm text-muted">
              Issue workspace-scoped <code>cred_live_*</code> and zero-quota sandbox{" "}
              <code>cred_test_*</code> keys pinned to <code>Credify-Version</code>.
            </p>
          </div>

          {canManage && (
            <Button
              onClick={() => {
                setCreatedRawKey(null);
                setCreateOpen(true);
              }}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Create API Key
            </Button>
          )}
        </div>

        {keysQuery.isLoading ? (
          <p className="text-sm text-muted">Loading API keys…</p>
        ) : keysQuery.error ? (
          <div
            role="alert"
            className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger"
          >
            {keysQuery.error.message}
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<KeyRound className="h-6 w-6" aria-hidden="true" />}
            title="No API keys in this workspace"
            description="Create a scoped live or sandbox API key to integrate Credify's idempotent /api/v1/* endpoints."
            action={
              canManage ? (
                <Button
                  onClick={() => {
                    setCreatedRawKey(null);
                    setCreateOpen(true);
                  }}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Create your first API key
                </Button>
              ) : undefined
            }
          />
        ) : (
          <DataTable columns={columns} data={items} rowKey={(row) => row.id} />
        )}
      </div>

      {/* Connected AI Agents (MCP) Section — F013 §4.5 */}
      <section className="rounded-2xl border border-border bg-surface p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand/15 text-brand">
              <Bot className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-fg">Connected AI Agents (MCP)</h2>
              <p className="mt-1 text-sm text-muted">
                Connect Claude, ChatGPT, or Cursor via OAuth 2.1 Dynamic Client Registration or a
                scoped API key.
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => handleCopyText(mcpConfigSnippet, "MCP config snippet copied")}
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            Copy Claude / Cursor Config
          </Button>
        </div>

        <div className="space-y-2">
          <label htmlFor="mcp-server-url" className="block text-xs font-medium text-muted">
            MCP Server URL (Streamable HTTP)
          </label>
          <div className="flex items-center gap-2">
            <input
              id="mcp-server-url"
              readOnly
              value={mcpServerUrl}
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 font-mono text-xs text-fg"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => handleCopyText(mcpServerUrl, "MCP Server URL copied")}
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              Copy URL
            </Button>
          </div>
        </div>

        {grantsQuery.isLoading ? (
          <p className="text-sm text-muted">Loading connected AI agents…</p>
        ) : grantsQuery.error ? (
          <div
            role="alert"
            className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-xs text-danger"
          >
            {grantsQuery.error.message}
          </div>
        ) : grantItems.length === 0 ? (
          <p className="rounded-xl border border-border bg-surface-elevated/60 px-4 py-3 text-xs text-muted">
            No OAuth 2.1 AI agents are connected to this workspace yet. Point Claude or Cursor at{" "}
            <code>{mcpServerUrl}</code> to authorize via OAuth 2.1.
          </p>
        ) : (
          <DataTable columns={grantColumns} data={grantItems} rowKey={(row) => row.familyId} />
        )}
      </section>

      <Dialog
        open={createOpen}
        onClose={() => {
          setCreatedRawKey(null);
          setCreateOpen(false);
        }}
        title="Create Scoped API Key"
        description="Raw API keys are displayed only once at creation time."
      >
        {createdRawKey ? (
          <div className="space-y-4">
            <div
              role="status"
              className="rounded-xl border border-success/40 bg-success/10 p-4 space-y-2"
            >
              <p className="text-sm font-semibold text-fg">
                Copy your API key now — it will not be shown again
              </p>
              <div className="flex items-center gap-2">
                <input
                  aria-label="Generated API key"
                  readOnly
                  value={createdRawKey}
                  className="w-full rounded-lg border border-border bg-bg px-3 py-2 font-mono text-xs text-fg"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => handleCopyText(createdRawKey)}
                >
                  <Copy className="h-4 w-4" aria-hidden="true" />
                  Copy
                </Button>
              </div>
            </div>
            <div className="flex justify-end">
              <Button
                onClick={() => {
                  setCreatedRawKey(null);
                  setCreateOpen(false);
                }}
              >
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreate} className="space-y-4">
            <Input
              label="Key name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Production LMS Sync"
            />

            <Select
              label="Mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as ApiKeyModeValue)}
              options={[
                { value: "LIVE", label: "LIVE (Production issuance & quota)" },
                { value: "TEST", label: "TEST (Sandbox mode — zero quota, watermarked)" },
              ]}
            />

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-fg">Granted Scopes</legend>
              <div className="grid grid-cols-2 gap-2">
                {ALL_API_KEY_SCOPES.map((scope) => (
                  <label
                    key={scope}
                    className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs text-fg"
                  >
                    <input
                      type="checkbox"
                      checked={scopes.includes(scope)}
                      onChange={() => toggleScope(scope)}
                    />
                    <span className="font-mono">{scope}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={creating} disabled={scopes.length === 0}>
                Create key
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog
        open={revokeTarget !== null}
        onClose={() => setRevokeTarget(null)}
        title="Revoke API Key"
        description={
          revokeTarget
            ? `Immediately revoke "${revokeTarget.name}" (${revokeTarget.keyPrefix}…)? Any integrations using this key will receive 401 Unauthorized.`
            : undefined
        }
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={() => setRevokeTarget(null)}>
            Cancel
          </Button>
          <Button variant="danger" loading={revoking} onClick={handleRevoke}>
            Revoke key
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={revokeGrantTarget !== null}
        onClose={() => setRevokeGrantTarget(null)}
        title="Revoke Connected AI Agent"
        description={
          revokeGrantTarget
            ? `Immediately disconnect "${revokeGrantTarget.clientName}" (${revokeGrantTarget.accessTokenPrefix}…)? Active MCP sessions and refresh tokens will be invalidated.`
            : undefined
        }
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={() => setRevokeGrantTarget(null)}>
            Cancel
          </Button>
          <Button variant="danger" loading={revokingGrant} onClick={handleRevokeGrant}>
            Revoke agent
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
