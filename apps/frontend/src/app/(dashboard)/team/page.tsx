"use client";

import { type FormEvent, useState } from "react";
import { Check, Copy, Lock, MailPlus, Trash2, UserPlus, Users } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  DataTable,
  Dialog,
  EmptyState,
  Input,
  Select,
  addWorkspaceMember,
  createOrgInvite,
  removeOrgMember,
  removeWorkspaceMember,
  revokeOrgInvite,
  updateOrgMemberRole,
  useOrgInvites,
  useOrgMembers,
  useToast,
  useVariables,
  useWorkspaceMembers,
  type OrgInviteDto,
  type OrgMemberDto,
  type SystemRoleKey,
  type WorkspaceMemberDto,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";

const ALL_ROLE_OPTIONS: ReadonlyArray<{ value: SystemRoleKey; label: string }> = [
  { value: "OWNER", label: "Owner" },
  { value: "ADMIN", label: "Admin" },
  { value: "MEMBER", label: "Member" },
  { value: "VIEWER", label: "Viewer" },
];

const ADMIN_ASSIGNABLE_ROLE_OPTIONS: ReadonlyArray<{ value: SystemRoleKey; label: string }> = [
  { value: "ADMIN", label: "Admin" },
  { value: "MEMBER", label: "Member" },
  { value: "VIEWER", label: "Viewer" },
];

export default function TeamPage() {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();
  const { user, activeOrg, activeWorkspace } = useTenant();

  const isOrgOwner = activeOrg.role === "OWNER";
  const isOrgAdmin = activeOrg.role === "OWNER" || activeOrg.role === "ADMIN";
  const canReadOrgMembers = activeOrg.role !== "VIEWER";
  const isWorkspaceAdmin =
    activeWorkspace.role === "OWNER" || activeWorkspace.role === "ADMIN" || isOrgAdmin;

  const {
    data: orgMembers,
    isLoading: loadingOrgMembers,
    mutate: mutateOrgMembers,
  } = useOrgMembers(activeOrg.id, canReadOrgMembers);

  const {
    data: orgInvites,
    isLoading: loadingInvites,
    mutate: mutateInvites,
  } = useOrgInvites(activeOrg.id, isOrgAdmin);

  const {
    data: wsMembers,
    isLoading: loadingWsMembers,
    mutate: mutateWsMembers,
  } = useWorkspaceMembers(activeOrg.id, activeWorkspace.id);

  // Invite dialog state
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<SystemRoleKey>("MEMBER");
  const [inviteWorkspaceId, setInviteWorkspaceId] = useState<string>("");
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [lastCreatedInviteUrl, setLastCreatedInviteUrl] = useState<string | null>(null);
  const [copiedInviteUrl, setCopiedInviteUrl] = useState(false);

  // Add workspace member dialog state
  const [addWsMemberOpen, setAddWsMemberOpen] = useState(false);
  const [selectedOrgUserId, setSelectedOrgUserId] = useState("");
  const [wsMemberRole, setWsMemberRole] = useState<string>("");
  const [wsMemberError, setWsMemberError] = useState<string | null>(null);
  const [addingWsMember, setAddingWsMember] = useState(false);

  const assignableRoles = isOrgOwner ? ALL_ROLE_OPTIONS : ADMIN_ASSIGNABLE_ROLE_OPTIONS;

  async function handleRoleChange(member: OrgMemberDto, nextRole: SystemRoleKey) {
    try {
      await updateOrgMemberRole(activeOrg.id, member.userId, nextRole, apiBaseUrl);
      await mutateOrgMembers();
      toast({
        title: `Updated ${member.user.name}'s role to ${nextRole}`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Role update failed",
        description: err instanceof ApiError ? err.message : "Unable to update member role.",
        variant: "error",
      });
    }
  }

  async function handleRemoveOrgMember(member: OrgMemberDto) {
    try {
      await removeOrgMember(activeOrg.id, member.userId, apiBaseUrl);
      await Promise.all([mutateOrgMembers(), mutateWsMembers()]);
      toast({ title: `Removed ${member.user.name} from ${activeOrg.name}`, variant: "success" });
    } catch (err) {
      toast({
        title: "Unable to remove member",
        description: err instanceof ApiError ? err.message : "Failed to remove member.",
        variant: "error",
      });
    }
  }

  async function handleCreateInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setInviteError(null);
    setCreatingInvite(true);

    try {
      const created = await createOrgInvite(
        activeOrg.id,
        {
          email: inviteEmail.trim(),
          roleKey: inviteRole,
          ...(inviteWorkspaceId ? { workspaceId: inviteWorkspaceId } : {}),
        },
        apiBaseUrl,
      );
      setLastCreatedInviteUrl(created.inviteUrl);
      setCopiedInviteUrl(false);
      setInviteEmail("");
      await mutateInvites();
      toast({
        title: `Invitation created for ${created.invite.email}`,
        description: "Copy the one-time invite link below if SMTP is not configured.",
        variant: "success",
      });
    } catch (err) {
      setInviteError(err instanceof ApiError ? err.message : "Failed to create invitation.");
    } finally {
      setCreatingInvite(false);
    }
  }

  async function handleCopyInviteUrl() {
    if (!lastCreatedInviteUrl) return;
    try {
      await navigator.clipboard.writeText(lastCreatedInviteUrl);
      setCopiedInviteUrl(true);
      toast({ title: "Invite link copied to clipboard", variant: "info" });
    } catch {
      toast({ title: "Select and copy the invite link manually", variant: "info" });
    }
  }

  async function handleRevokeInvite(invite: OrgInviteDto) {
    try {
      await revokeOrgInvite(activeOrg.id, invite.id, apiBaseUrl);
      await mutateInvites();
      toast({ title: `Revoked invite for ${invite.email}`, variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to revoke invite",
        description: err instanceof ApiError ? err.message : "Unable to revoke invite.",
        variant: "error",
      });
    }
  }

  async function handleAddWsMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedOrgUserId) {
      setWsMemberError("Select an organization member.");
      return;
    }

    setWsMemberError(null);
    setAddingWsMember(true);
    try {
      await addWorkspaceMember(
        activeOrg.id,
        activeWorkspace.id,
        {
          userId: selectedOrgUserId,
          ...(wsMemberRole ? { roleKey: wsMemberRole as SystemRoleKey } : {}),
        },
        apiBaseUrl,
      );
      await mutateWsMembers();
      setAddWsMemberOpen(false);
      setSelectedOrgUserId("");
      setWsMemberRole("");
      toast({ title: "Workspace member updated", variant: "success" });
    } catch (err) {
      setWsMemberError(err instanceof ApiError ? err.message : "Failed to add workspace member.");
    } finally {
      setAddingWsMember(false);
    }
  }

  async function handleRemoveWsMember(member: WorkspaceMemberDto) {
    try {
      await removeWorkspaceMember(activeOrg.id, activeWorkspace.id, member.userId, apiBaseUrl);
      await mutateWsMembers();
      toast({
        title: `Removed ${member.user.name} from ${activeWorkspace.name}`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Unable to remove workspace member",
        description: err instanceof ApiError ? err.message : "Removal failed.",
        variant: "error",
      });
    }
  }

  const ownerCount = (orgMembers ?? []).filter((m) => m.role.key === "OWNER").length;

  const orgMemberColumns = [
    {
      key: "member",
      header: "Member",
      cell: (row: OrgMemberDto) => (
        <div>
          <p className="font-medium text-fg">
            {row.user.name}{" "}
            {row.userId === user.id ? <span className="text-xs text-muted">(You)</span> : null}
          </p>
          <p className="text-xs text-muted">{row.user.email}</p>
        </div>
      ),
    },
    {
      key: "role",
      header: "Role",
      cell: (row: OrgMemberDto) => {
        const isSoleOwner = row.role.key === "OWNER" && ownerCount <= 1;
        const canEditTarget =
          !isSoleOwner && (isOrgOwner || (isOrgAdmin && row.role.key !== "OWNER"));
        if (!canEditTarget) {
          return <Badge variant="neutral">{row.role.key}</Badge>;
        }
        return (
          <div className="w-36">
            <Select
              aria-label={`Role for ${row.user.email}`}
              value={row.role.key}
              onChange={(e) => handleRoleChange(row, e.target.value as SystemRoleKey)}
              options={assignableRoles}
            />
          </div>
        );
      },
    },
    {
      key: "actions",
      header: "Actions",
      align: "right" as const,
      cell: (row: OrgMemberDto) => {
        const isSoleOwner = row.role.key === "OWNER" && ownerCount <= 1;
        const canRemoveTarget =
          !isSoleOwner && (isOrgOwner || (isOrgAdmin && row.role.key !== "OWNER"));
        if (!canRemoveTarget) {
          return null;
        }
        return (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => handleRemoveOrgMember(row)}
            aria-label={`Remove ${row.user.email}`}
          >
            <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
            <span>Remove</span>
          </Button>
        );
      },
    },
  ];

  const inviteColumns = [
    {
      key: "email",
      header: "Invited Email",
      cell: (row: OrgInviteDto) => (
        <div>
          <p className="font-medium text-fg">{row.email}</p>
          {row.workspace && <p className="text-xs text-muted">Workspace: {row.workspace.name}</p>}
        </div>
      ),
    },
    {
      key: "role",
      header: "Role",
      cell: (row: OrgInviteDto) => <Badge variant="brand">{row.role.key}</Badge>,
    },
    {
      key: "expires",
      header: "Expires",
      cell: (row: OrgInviteDto) => (
        <span className="text-xs text-muted">{new Date(row.expiresAt).toLocaleDateString()}</span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      align: "right" as const,
      cell: (row: OrgInviteDto) => (
        <Button variant="ghost" size="sm" onClick={() => handleRevokeInvite(row)}>
          Revoke
        </Button>
      ),
    },
  ];

  const wsMemberColumns = [
    {
      key: "member",
      header: "Member",
      cell: (row: WorkspaceMemberDto) => (
        <div>
          <p className="font-medium text-fg">{row.user.name}</p>
          <p className="text-xs text-muted">{row.user.email}</p>
        </div>
      ),
    },
    {
      key: "role",
      header: "Effective Workspace Role",
      cell: (row: WorkspaceMemberDto) => <Badge variant="neutral">{row.effectiveRoleKey}</Badge>,
    },
    {
      key: "actions",
      header: "Actions",
      align: "right" as const,
      cell: (row: WorkspaceMemberDto) =>
        isWorkspaceAdmin ? (
          <Button variant="ghost" size="sm" onClick={() => handleRemoveWsMember(row)}>
            Remove
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Team &amp; Access</h1>
          <p className="mt-1 text-sm text-muted">
            Manage organization memberships, pending invitations, and workspace access for{" "}
            <strong>{activeOrg.name}</strong>.
          </p>
        </div>

        {isOrgAdmin && (
          <Button
            onClick={() => {
              setInviteError(null);
              setLastCreatedInviteUrl(null);
              setInviteOpen(true);
            }}
          >
            <MailPlus className="h-4 w-4" aria-hidden="true" />
            Invite Member
          </Button>
        )}
      </div>

      {/* Organization Members */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-fg">Organization Members</h2>
        {canReadOrgMembers ? (
          <>
            {/* Mobile stacked cards (< sm) prevent horizontal table clipping */}
            <div className="space-y-3 sm:hidden">
              {loadingOrgMembers ? (
                Array.from({ length: 2 }, (_, idx) => (
                  <div
                    key={`mobile-member-skeleton-${idx}`}
                    className="h-24 animate-pulse rounded-xl border border-border bg-surface p-4"
                  />
                ))
              ) : (orgMembers ?? []).length === 0 ? (
                <EmptyState
                  icon={<Users className="h-5 w-5" aria-hidden="true" />}
                  title="No organization members"
                  description="Invite colleagues to collaborate on credentials and workspaces."
                />
              ) : (
                (orgMembers ?? []).map((row) => {
                  const isSoleOwner = row.role.key === "OWNER" && ownerCount <= 1;
                  const canEditTarget =
                    !isSoleOwner && (isOrgOwner || (isOrgAdmin && row.role.key !== "OWNER"));
                  const canRemoveTarget = canEditTarget;
                  return (
                    <div
                      key={row.id}
                      className="rounded-xl border border-border bg-surface p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate font-medium text-fg">
                            {row.user.name}{" "}
                            {row.userId === user.id ? (
                              <span className="text-xs text-muted">(You)</span>
                            ) : null}
                          </p>
                          <p className="truncate text-xs text-muted">{row.user.email}</p>
                        </div>
                        {!canEditTarget ? <Badge variant="neutral">{row.role.key}</Badge> : null}
                      </div>

                      {(canEditTarget || canRemoveTarget) && (
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
                          {canEditTarget ? (
                            <div className="min-w-[140px] flex-1">
                              <Select
                                aria-label={`Role for ${row.user.email}`}
                                value={row.role.key}
                                onChange={(e) =>
                                  handleRoleChange(row, e.target.value as SystemRoleKey)
                                }
                                options={assignableRoles}
                              />
                            </div>
                          ) : null}
                          {canRemoveTarget ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleRemoveOrgMember(row)}
                              aria-label={`Remove ${row.user.email}`}
                            >
                              <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                              <span>Remove</span>
                            </Button>
                          ) : null}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Desktop table (>= sm) */}
            <div className="hidden sm:block">
              <DataTable
                columns={orgMemberColumns}
                data={orgMembers ?? []}
                rowKey={(row) => row.id}
                loading={loadingOrgMembers}
                emptyState={
                  <EmptyState
                    icon={<Users className="h-5 w-5" aria-hidden="true" />}
                    title="No organization members"
                    description="Invite colleagues to collaborate on credentials and workspaces."
                  />
                }
              />
            </div>
          </>
        ) : (
          <EmptyState
            icon={<Lock className="h-5 w-5" aria-hidden="true" />}
            title="Organization directory restricted"
            description="Your VIEWER role grants read-only access to assigned workspaces below, not the full organization member directory."
          />
        )}
      </section>

      {/* Pending Invites (OWNER / ADMIN) */}
      {isOrgAdmin && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-fg">Pending Invitations</h2>
          <DataTable
            columns={inviteColumns}
            data={orgInvites ?? []}
            rowKey={(row) => row.id}
            loading={loadingInvites}
            emptyState={
              <EmptyState
                icon={<MailPlus className="h-5 w-5" aria-hidden="true" />}
                title="No pending invitations"
                description="Send an invite to generate a one-time link (and email when SMTP/Resend/SES is configured)."
              />
            }
          />
        </section>
      )}

      {/* Workspace Members (Visible to all roles including VIEWER) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-fg">
              Workspace Members — {activeWorkspace.name}
            </h2>
            <p className="text-xs text-muted">
              Explicit member assignments and role overrides scoped to this workspace.
            </p>
          </div>
          {isWorkspaceAdmin && canReadOrgMembers && (orgMembers?.length ?? 0) > 0 && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setWsMemberError(null);
                setSelectedOrgUserId(orgMembers?.[0]?.userId ?? "");
                setAddWsMemberOpen(true);
              }}
            >
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              Assign Member
            </Button>
          )}
        </div>

        <DataTable
          columns={wsMemberColumns}
          data={wsMembers ?? []}
          rowKey={(row) => row.id}
          loading={loadingWsMembers}
          emptyState={
            <EmptyState
              icon={<Users className="h-5 w-5" aria-hidden="true" />}
              title="No explicit workspace members"
              description="Organization Owners and Admins automatically have full access to all workspaces."
            />
          }
        />
      </section>

      {/* Invite Member Dialog */}
      <Dialog
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title="Invite Member"
        description="Generate a one-time invitation link for a teammate to join this organization."
      >
        <div className="space-y-4">
          {lastCreatedInviteUrl && (
            <div className="space-y-2 rounded-xl border border-success/40 bg-success/10 p-3.5">
              <p className="text-xs font-semibold text-fg">
                One-time invite URL (copy now — shown once for SMTP-free self-hosting):
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  aria-label="Generated invite URL"
                  value={lastCreatedInviteUrl}
                  className="w-full rounded-md border border-border bg-surface px-2.5 py-1.5 font-mono text-xs text-fg"
                />
                <Button variant="secondary" size="sm" onClick={handleCopyInviteUrl}>
                  {copiedInviteUrl ? (
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{copiedInviteUrl ? "Copied" : "Copy"}</span>
                </Button>
              </div>
            </div>
          )}

          <form onSubmit={handleCreateInvite} className="space-y-4">
            {inviteError && (
              <div
                role="alert"
                className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
              >
                {inviteError}
              </div>
            )}

            <Input
              label="Teammate email"
              type="email"
              required
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="colleague@organization.edu"
            />

            <Select
              label="Organization role"
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as SystemRoleKey)}
              options={assignableRoles}
            />

            <Select
              label="Initial workspace (optional)"
              value={inviteWorkspaceId}
              onChange={(e) => setInviteWorkspaceId(e.target.value)}
              options={[
                { value: "", label: "Default workspace" },
                ...activeOrg.workspaces.map((ws) => ({
                  value: ws.id,
                  label: ws.name,
                })),
              ]}
            />

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setInviteOpen(false)}>
                Close
              </Button>
              <Button type="submit" loading={creatingInvite}>
                Send invite
              </Button>
            </div>
          </form>
        </div>
      </Dialog>

      {/* Assign Workspace Member Dialog */}
      <Dialog
        open={addWsMemberOpen}
        onClose={() => setAddWsMemberOpen(false)}
        title={`Assign Member to ${activeWorkspace.name}`}
      >
        <form onSubmit={handleAddWsMember} className="space-y-4">
          {wsMemberError && (
            <div
              role="alert"
              className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
            >
              {wsMemberError}
            </div>
          )}

          <Select
            label="Organization member"
            value={selectedOrgUserId}
            onChange={(e) => setSelectedOrgUserId(e.target.value)}
            options={(orgMembers ?? []).map((m) => ({
              value: m.userId,
              label: `${m.user.name} (${m.user.email})`,
            }))}
          />

          <Select
            label="Workspace role override (optional)"
            value={wsMemberRole}
            onChange={(e) => setWsMemberRole(e.target.value)}
            options={[{ value: "", label: "Inherit organization role" }, ...assignableRoles]}
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setAddWsMemberOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={addingWsMember}>
              Save assignment
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
