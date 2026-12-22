"use client";

import { type FormEvent, useState } from "react";
import { Copy, Plus, RefreshCw, RotateCcw, Trash2, Webhook } from "lucide-react";
import {
  ALL_WEBHOOK_EVENTS,
  ApiError,
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Input,
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  replayWebhookDelivery,
  rotateWebhookSecret,
  useToast,
  useVariables,
  useWebhookDeliveries,
  useWebhookEndpoints,
  type DataTableColumn,
  type WebhookDeliveryDto,
  type WebhookEndpointDto,
  type WebhookEventType,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";

function deliveryStatusVariant(
  status: WebhookDeliveryDto["status"],
): "success" | "danger" | "warning" {
  if (status === "SUCCEEDED") return "success";
  if (status === "FAILED") return "danger";
  return "warning";
}

export default function WebhooksPage() {
  const { activeOrg, activeWorkspace } = useTenant();
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const effectiveRole = activeWorkspace?.role ?? activeOrg?.role ?? "VIEWER";
  const canRead =
    effectiveRole === "OWNER" || effectiveRole === "ADMIN" || effectiveRole === "MEMBER";
  const canManage = effectiveRole === "OWNER" || effectiveRole === "ADMIN";

  const endpointsQuery = useWebhookEndpoints(activeOrg?.id, activeWorkspace?.id, canRead);
  const endpoints = endpointsQuery.data?.items ?? [];

  const [selectedEndpointId, setSelectedEndpointId] = useState<string | null>(null);
  const activeEndpointId = selectedEndpointId ?? endpoints[0]?.id ?? null;

  const deliveriesQuery = useWebhookDeliveries(
    activeOrg?.id,
    activeWorkspace?.id,
    activeEndpointId,
    { page: 1, limit: 25, refreshInterval: 2500 },
    canRead && activeEndpointId !== null,
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<WebhookEventType[]>([
    "credential.issued",
    "credential.revoked",
    "batch.completed",
  ]);
  const [creating, setCreating] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<WebhookEndpointDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [replayingId, setReplayingId] = useState<string | null>(null);

  function toggleEvent(ev: WebhookEventType) {
    setEvents((prev) => (prev.includes(ev) ? prev.filter((item) => item !== ev) : [...prev, ev]));
  }

  async function handleCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!activeOrg || !activeWorkspace || events.length === 0) return;
    setCreating(true);
    try {
      const res = await createWebhookEndpoint(
        activeOrg.id,
        activeWorkspace.id,
        {
          url: url.trim(),
          description: description.trim() || undefined,
          events,
        },
        apiBaseUrl,
      );
      setRevealedSecret(res.secret);
      setSelectedEndpointId(res.endpoint.id);
      setUrl("");
      setDescription("");
      await endpointsQuery.mutate();
      toast({ variant: "success", title: "Webhook endpoint added" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to add webhook endpoint",
        description: err instanceof ApiError ? err.message : "Unexpected error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setCreating(false);
    }
  }

  async function handleRotateSecret(endpoint: WebhookEndpointDto) {
    if (!activeOrg || !activeWorkspace) return;
    try {
      const res = await rotateWebhookSecret(
        activeOrg.id,
        activeWorkspace.id,
        endpoint.id,
        apiBaseUrl,
      );
      setRevealedSecret(res.secret);
      setCreateOpen(true);
      toast({ variant: "success", title: "Signing secret rotated" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to rotate secret",
        description: err instanceof ApiError ? err.message : "Unexpected error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    }
  }

  async function handleDelete() {
    if (!activeOrg || !activeWorkspace || !deleteTarget) return;
    setDeleting(true);
    try {
      await deleteWebhookEndpoint(activeOrg.id, activeWorkspace.id, deleteTarget.id, apiBaseUrl);
      if (selectedEndpointId === deleteTarget.id) {
        setSelectedEndpointId(null);
      }
      setDeleteTarget(null);
      await endpointsQuery.mutate();
      toast({ variant: "success", title: "Webhook endpoint deleted" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to delete endpoint",
        description: err instanceof ApiError ? err.message : "Unexpected error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setDeleting(false);
    }
  }

  async function handleReplay(delivery: WebhookDeliveryDto) {
    if (!activeOrg || !activeWorkspace) return;
    setReplayingId(delivery.id);
    try {
      await replayWebhookDelivery(activeOrg.id, activeWorkspace.id, delivery.id, apiBaseUrl);
      await deliveriesQuery.mutate();
      toast({ variant: "success", title: "Webhook delivery queued for replay" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Replay failed",
        description: err instanceof ApiError ? err.message : "Unexpected error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setReplayingId(null);
    }
  }

  async function handleCopy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast({ variant: "success", title: "Signing secret copied" });
    } catch {
      toast({ variant: "info", title: "Select and copy the secret manually" });
    }
  }

  if (!canRead) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Webhooks</h1>
          <p className="mt-1 text-sm text-muted">
            Subscribe to HMAC-SHA256 signed credential lifecycle events.
          </p>
        </div>
        <EmptyState
          icon={<Webhook className="h-6 w-6" aria-hidden="true" />}
          title="Webhook access restricted"
          description="Only Organization Owners, Admins, and Workspace Members can inspect webhook endpoints."
        />
      </div>
    );
  }

  const endpointColumns: DataTableColumn<WebhookEndpointDto>[] = [
    {
      key: "url",
      header: "Endpoint URL",
      cell: (row) => (
        <button
          type="button"
          onClick={() => setSelectedEndpointId(row.id)}
          className={`text-left font-mono text-xs ${
            row.id === activeEndpointId ? "font-semibold text-brand" : "text-fg hover:underline"
          }`}
        >
          {row.url}
        </button>
      ),
    },
    {
      key: "events",
      header: "Events",
      cell: (row) => (
        <div className="flex flex-wrap gap-1">
          {row.events.map((ev) => (
            <Badge key={ev} variant="neutral">
              {ev}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => (
        <Badge variant={row.isActive ? "success" : "neutral"}>
          {row.isActive ? "Active" : "Paused"}
        </Badge>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      cell: (row) =>
        canManage ? (
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Rotate secret for ${row.url}`}
              onClick={() => handleRotateSecret(row)}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Delete ${row.url}`}
              onClick={() => setDeleteTarget(row)}
            >
              <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
            </Button>
          </div>
        ) : null,
    },
  ];

  const deliveryColumns: DataTableColumn<WebhookDeliveryDto>[] = [
    {
      key: "eventType",
      header: "Event",
      cell: (row) => (
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs text-fg">{row.eventType}</span>
          {row.isTest && <Badge variant="warning">TEST</Badge>}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => <Badge variant={deliveryStatusVariant(row.status)}>{row.status}</Badge>,
    },
    {
      key: "httpStatus",
      header: "HTTP",
      cell: (row) => <span className="font-mono text-xs text-muted">{row.httpStatus ?? "—"}</span>,
    },
    {
      key: "attempts",
      header: "Attempts",
      cell: (row) => <span className="text-xs text-muted">{row.attemptCount}</span>,
    },
    {
      key: "preview",
      header: "Response / Error",
      cell: (row) => (
        <span className="block max-w-xs truncate font-mono text-xs text-muted">
          {row.errorMessage ?? row.responseBodyPreview ?? "—"}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Replay",
      cell: (row) =>
        canManage ? (
          <Button
            variant="secondary"
            size="sm"
            loading={replayingId === row.id}
            onClick={() => handleReplay(row)}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Replay
          </Button>
        ) : null,
    },
  ];

  const deliveries = deliveriesQuery.data?.items ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Webhooks</h1>
          <p className="mt-1 text-sm text-muted">
            Receive HMAC-SHA256 signed <code>X-Credify-Signature</code> deliveries and replay any
            event in one click.
          </p>
        </div>

        {canManage && (
          <Button
            onClick={() => {
              setRevealedSecret(null);
              setCreateOpen(true);
            }}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add Endpoint
          </Button>
        )}
      </div>

      {endpointsQuery.isLoading ? (
        <p className="text-sm text-muted">Loading webhook endpoints…</p>
      ) : endpointsQuery.error ? (
        <div
          role="alert"
          className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger"
        >
          {endpointsQuery.error.message}
        </div>
      ) : endpoints.length === 0 ? (
        <EmptyState
          icon={<Webhook className="h-6 w-6" aria-hidden="true" />}
          title="No webhook endpoints configured"
          description="Register an HTTPS receiver to be notified when credentials are issued, rendered, updated, revoked, or when batches complete."
          action={
            canManage ? (
              <Button
                onClick={() => {
                  setRevealedSecret(null);
                  setCreateOpen(true);
                }}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add your first endpoint
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-6">
          <DataTable columns={endpointColumns} data={endpoints} rowKey={(row) => row.id} />

          {activeEndpointId && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-fg">Recent Deliveries</h2>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    void deliveriesQuery.mutate();
                  }}
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  Refresh
                </Button>
              </div>
              {deliveriesQuery.error ? (
                <div
                  role="alert"
                  className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger"
                >
                  {deliveriesQuery.error.message}
                </div>
              ) : deliveries.length === 0 ? (
                <p className="rounded-xl border border-border bg-surface p-4 text-sm text-muted">
                  No deliveries recorded for this endpoint yet.
                </p>
              ) : (
                <DataTable columns={deliveryColumns} data={deliveries} rowKey={(row) => row.id} />
              )}
            </section>
          )}
        </div>
      )}

      <Dialog
        open={createOpen}
        onClose={() => {
          setRevealedSecret(null);
          setCreateOpen(false);
        }}
        title={revealedSecret ? "Webhook Signing Secret" : "Add Webhook Endpoint"}
        description="Verify incoming requests using HMAC-SHA256 over `${timestamp}.${rawBody}`."
      >
        {revealedSecret ? (
          <div className="space-y-4">
            <div
              role="status"
              className="rounded-xl border border-success/40 bg-success/10 p-4 space-y-2"
            >
              <p className="text-sm font-semibold text-fg">
                Copy this signing secret now — it will not be shown again
              </p>
              <div className="flex items-center gap-2">
                <input
                  aria-label="Webhook signing secret"
                  readOnly
                  value={revealedSecret}
                  className="w-full rounded-lg border border-border bg-bg px-3 py-2 font-mono text-xs text-fg"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => handleCopy(revealedSecret)}
                >
                  <Copy className="h-4 w-4" aria-hidden="true" />
                  Copy
                </Button>
              </div>
            </div>
            <div className="flex justify-end">
              <Button
                onClick={() => {
                  setRevealedSecret(null);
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
              label="Endpoint URL"
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://hooks.acme.edu/credify"
            />
            <Input
              label="Description (optional)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Primary LMS event receiver"
            />

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-fg">Subscribed Events</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {ALL_WEBHOOK_EVENTS.map((ev) => (
                  <label
                    key={ev}
                    className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs text-fg"
                  >
                    <input
                      type="checkbox"
                      checked={events.includes(ev)}
                      onChange={() => toggleEvent(ev)}
                    />
                    <span className="font-mono">{ev}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={creating} disabled={events.length === 0}>
                Add endpoint
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="Delete Webhook Endpoint"
        description={deleteTarget ? `Stop delivering events to ${deleteTarget.url}?` : undefined}
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={() => setDeleteTarget(null)}>
            Cancel
          </Button>
          <Button variant="danger" loading={deleting} onClick={handleDelete}>
            Delete endpoint
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
