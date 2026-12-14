"use client";

import { type FormEvent, useEffect, useState } from "react";
import { AlertTriangle, Trash2 } from "lucide-react";
import {
  ApiError,
  Button,
  Dialog,
  Input,
  SLUG_REGEX,
  deleteOrganization,
  deleteWorkspace,
  updateOrganization,
  updateWorkspace,
  useToast,
  useVariables,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";
import { EndorsementsSettingsSection } from "../../../components/endorsements-settings-section";
import { RuntimeStatusCard } from "../../../components/runtime-status-card";
import { SigningKeysSection } from "../../../components/signing-keys-section";

export default function SettingsPage() {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();
  const { activeOrg, activeWorkspace, refreshSession } = useTenant();

  const isOrgOwner = activeOrg.role === "OWNER";
  const isOrgAdmin = activeOrg.role === "OWNER" || activeOrg.role === "ADMIN";
  const isWorkspaceAdmin =
    isOrgAdmin || activeWorkspace.role === "OWNER" || activeWorkspace.role === "ADMIN";
  const effectiveWorkspaceRole = activeWorkspace.role ?? activeOrg.role;
  const canIssueEndorsements =
    isOrgAdmin ||
    effectiveWorkspaceRole === "OWNER" ||
    effectiveWorkspaceRole === "ADMIN" ||
    effectiveWorkspaceRole === "MEMBER";
  const isLastWorkspace = activeOrg.workspaces.length <= 1;

  // Organization Profile state
  const [orgName, setOrgName] = useState(activeOrg.name);
  const [orgSlug, setOrgSlug] = useState(activeOrg.slug);
  const [orgLogoUrl, setOrgLogoUrl] = useState(activeOrg.logoUrl ?? "");
  const [savingOrg, setSavingOrg] = useState(false);

  // Workspace Settings state
  const [wsName, setWsName] = useState(activeWorkspace.name);
  const [wsSlug, setWsSlug] = useState(activeWorkspace.slug);
  const [savingWs, setSavingWs] = useState(false);

  // Delete Workspace modal
  const [deleteWsOpen, setDeleteWsOpen] = useState(false);
  const [deletingWs, setDeletingWs] = useState(false);

  // Delete Organization modal (OWNER-only)
  const [deleteOrgOpen, setDeleteOrgOpen] = useState(false);
  const [confirmOrgSlug, setConfirmOrgSlug] = useState("");
  const [deletingOrg, setDeletingOrg] = useState(false);

  useEffect(() => {
    setOrgName(activeOrg.name);
    setOrgSlug(activeOrg.slug);
    setOrgLogoUrl(activeOrg.logoUrl ?? "");
  }, [activeOrg]);

  useEffect(() => {
    setWsName(activeWorkspace.name);
    setWsSlug(activeWorkspace.slug);
  }, [activeWorkspace]);

  async function handleSaveOrg(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedSlug = orgSlug.trim().toLowerCase();
    if (!SLUG_REGEX.test(normalizedSlug)) {
      toast({
        title: "Invalid organization slug",
        description: "Slug must be 3-63 lowercase letters, numbers, or hyphens.",
        variant: "error",
      });
      return;
    }

    setSavingOrg(true);
    try {
      await updateOrganization(
        activeOrg.id,
        {
          name: orgName.trim(),
          slug: normalizedSlug,
          ...(orgLogoUrl.trim() ? { logoUrl: orgLogoUrl.trim() } : {}),
        },
        apiBaseUrl,
      );
      await refreshSession();
      toast({ title: "Organization profile saved", variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to save organization",
        description: err instanceof ApiError ? err.message : "Update failed.",
        variant: "error",
      });
    } finally {
      setSavingOrg(false);
    }
  }

  async function handleSaveWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedSlug = wsSlug.trim().toLowerCase();
    if (!SLUG_REGEX.test(normalizedSlug)) {
      toast({
        title: "Invalid workspace slug",
        description: "Slug must be 3-63 lowercase letters, numbers, or hyphens.",
        variant: "error",
      });
      return;
    }

    setSavingWs(true);
    try {
      await updateWorkspace(
        activeOrg.id,
        activeWorkspace.id,
        {
          name: wsName.trim(),
          slug: normalizedSlug,
        },
        apiBaseUrl,
      );
      await refreshSession();
      toast({ title: "Workspace settings saved", variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to save workspace",
        description: err instanceof ApiError ? err.message : "Update failed.",
        variant: "error",
      });
    } finally {
      setSavingWs(false);
    }
  }

  async function handleDeleteWorkspace() {
    setDeletingWs(true);
    try {
      await deleteWorkspace(activeOrg.id, activeWorkspace.id, apiBaseUrl);
      setDeleteWsOpen(false);
      await refreshSession();
      toast({ title: `Deleted workspace "${activeWorkspace.name}"`, variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to delete workspace",
        description: err instanceof ApiError ? err.message : "Delete failed.",
        variant: "error",
      });
    } finally {
      setDeletingWs(false);
    }
  }

  async function handleDeleteOrg() {
    setDeletingOrg(true);
    try {
      await deleteOrganization(activeOrg.id, apiBaseUrl);
      setDeleteOrgOpen(false);
      setConfirmOrgSlug("");
      await refreshSession();
      toast({ title: `Deleted organization "${activeOrg.name}"`, variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to delete organization",
        description: err instanceof ApiError ? err.message : "Delete failed.",
        variant: "error",
      });
    } finally {
      setDeletingOrg(false);
    }
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-fg">Settings</h1>
        <p className="mt-1 text-sm text-muted">
          Manage organization profile, workspace configuration, and runtime diagnostics.
        </p>
      </div>

      {/* Organization Profile */}
      <section className="rounded-2xl border border-border bg-surface p-6 space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-fg">Organization Profile</h2>
          <p className="text-xs text-muted">
            {isOrgAdmin
              ? "Update your organization display name, slug, and logo URL."
              : "Read-only view. Organization Owners and Admins can edit these fields."}
          </p>
        </div>

        <form onSubmit={handleSaveOrg} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            label="Organization name"
            required
            disabled={!isOrgAdmin}
            value={orgName}
            onChange={(e) => setOrgName(e.target.value)}
          />
          <Input
            label="Organization slug"
            required
            disabled={!isOrgAdmin}
            value={orgSlug}
            onChange={(e) => setOrgSlug(e.target.value.toLowerCase())}
          />
          <div className="sm:col-span-2">
            <Input
              label="Logo URL (optional)"
              type="url"
              disabled={!isOrgAdmin}
              value={orgLogoUrl}
              onChange={(e) => setOrgLogoUrl(e.target.value)}
              placeholder="https://example.org/logo.png"
            />
          </div>
          {isOrgAdmin && (
            <div className="sm:col-span-2 flex justify-end">
              <Button type="submit" loading={savingOrg}>
                Save organization
              </Button>
            </div>
          )}
        </form>
      </section>

      {/* Active Workspace Settings */}
      <section className="rounded-2xl border border-border bg-surface p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-fg">
              Workspace Settings — {activeWorkspace.name}
            </h2>
            <p className="text-xs text-muted">
              Update or archive the active workspace within {activeOrg.name}.
            </p>
          </div>
          {isWorkspaceAdmin && (
            <Button
              variant="danger"
              size="sm"
              disabled={isLastWorkspace}
              title={
                isLastWorkspace
                  ? "Cannot delete the last active workspace in an organization."
                  : "Delete workspace"
              }
              onClick={() => setDeleteWsOpen(true)}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Delete Workspace
            </Button>
          )}
        </div>

        {isLastWorkspace && isWorkspaceAdmin && (
          <p className="text-xs text-muted">
            Every organization must keep at least one active workspace.
          </p>
        )}

        <form onSubmit={handleSaveWorkspace} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            label="Workspace name"
            required
            disabled={!isWorkspaceAdmin}
            value={wsName}
            onChange={(e) => setWsName(e.target.value)}
          />
          <Input
            label="Workspace slug"
            required
            disabled={!isWorkspaceAdmin}
            value={wsSlug}
            onChange={(e) => setWsSlug(e.target.value.toLowerCase())}
          />
          {isWorkspaceAdmin && (
            <div className="sm:col-span-2 flex justify-end">
              <Button type="submit" loading={savingWs}>
                Save workspace
              </Button>
            </div>
          )}
        </form>
      </section>

      {/* Signing Keys & did:web Identity (F005) */}
      <SigningKeysSection orgId={activeOrg.id} orgRole={activeOrg.role} />

      {/* OB 3.0 Endorsements (F027) */}
      <EndorsementsSettingsSection
        orgId={activeOrg.id}
        workspaceId={activeWorkspace.id}
        isOrgAdmin={isOrgAdmin}
        canIssue={canIssueEndorsements}
        canRevoke={canIssueEndorsements}
      />

      {/* Runtime Diagnostics */}
      <RuntimeStatusCard />

      {/* Danger Zone (OWNER-only) */}
      {isOrgOwner && (
        <section className="rounded-2xl border border-danger/40 bg-danger/5 p-6 space-y-3">
          <div className="flex items-center gap-2 text-danger">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            <h2 className="text-lg font-semibold">Danger Zone</h2>
          </div>
          <p className="text-sm text-muted">
            Soft-deleting <strong>{activeOrg.name}</strong> archives the organization and all of its
            workspaces immediately. Only organization Owners can perform this action.
          </p>
          <div>
            <Button
              variant="danger"
              onClick={() => {
                setConfirmOrgSlug("");
                setDeleteOrgOpen(true);
              }}
            >
              Delete Organization
            </Button>
          </div>
        </section>
      )}

      {/* Delete Workspace Confirmation Dialog */}
      <Dialog
        open={deleteWsOpen}
        onClose={() => setDeleteWsOpen(false)}
        title={`Delete "${activeWorkspace.name}"?`}
        description="This workspace will be soft-deleted and removed from active switchers."
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteWsOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={deletingWs} onClick={handleDeleteWorkspace}>
              Confirm delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          Are you sure you want to delete workspace <strong>{activeWorkspace.name}</strong> (
          <code>{activeWorkspace.slug}</code>)?
        </p>
      </Dialog>

      {/* Delete Organization Confirmation Dialog */}
      <Dialog
        open={deleteOrgOpen}
        onClose={() => setDeleteOrgOpen(false)}
        title={`Delete organization "${activeOrg.name}"?`}
        description={`Type "${activeOrg.slug}" below to confirm soft-deletion.`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteOrgOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={confirmOrgSlug !== activeOrg.slug}
              loading={deletingOrg}
              onClick={handleDeleteOrg}
            >
              Delete Organization
            </Button>
          </>
        }
      >
        <Input
          label={`Confirm slug (${activeOrg.slug})`}
          value={confirmOrgSlug}
          onChange={(e) => setConfirmOrgSlug(e.target.value)}
          placeholder={activeOrg.slug}
        />
      </Dialog>
    </div>
  );
}
