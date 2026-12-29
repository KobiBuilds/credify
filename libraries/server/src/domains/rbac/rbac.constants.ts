export type SystemRoleKey = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";

export type Permission =
  | "org:read"
  | "org:update"
  | "org:delete"
  | "org:members:read"
  | "org:members:manage"
  | "org:invites:manage"
  | "org:billing:read"
  | "org:billing:manage"
  | "org:keys:read"
  | "org:keys:manage"
  | "org:domains:read"
  | "org:domains:manage"
  | "org:email:read"
  | "org:email:manage"
  | "org:audit:read"
  | "org:privacy:manage"
  | "workspace:create"
  | "workspace:read"
  | "workspace:update"
  | "workspace:delete"
  | "workspace:members:manage"
  | "workspace:credentials:read"
  | "workspace:credentials:write"
  | "workspace:credentials:revoke"
  | "workspace:designs:read"
  | "workspace:designs:manage"
  | "workspace:achievements:read"
  | "workspace:achievements:manage"
  | "workspace:api-keys:read"
  | "workspace:api-keys:manage"
  | "workspace:webhooks:read"
  | "workspace:webhooks:manage"
  | "workspace:analytics:read"
  | "workspace:integrations:read"
  | "workspace:integrations:manage"
  | "workspace:jobs:read"
  | "workspace:jobs:manage";

export interface SystemRoleDefinition {
  key: SystemRoleKey;
  displayName: string;
  description: string;
  permissions: readonly Permission[];
  isSystem: true;
}

export const SYSTEM_ROLE_KEYS: readonly SystemRoleKey[] = [
  "OWNER",
  "ADMIN",
  "MEMBER",
  "VIEWER",
] as const;

export const SYSTEM_ROLES: Record<SystemRoleKey, SystemRoleDefinition> = {
  OWNER: {
    key: "OWNER",
    displayName: "Owner",
    description: "Full administrative control over the organization and all workspaces.",
    permissions: [
      "org:read",
      "org:update",
      "org:delete",
      "org:members:read",
      "org:members:manage",
      "org:invites:manage",
      "org:billing:read",
      "org:billing:manage",
      "org:keys:read",
      "org:keys:manage",
      "org:domains:read",
      "org:domains:manage",
      "org:email:read",
      "org:email:manage",
      "org:audit:read",
      "org:privacy:manage",
      "workspace:create",
      "workspace:read",
      "workspace:update",
      "workspace:delete",
      "workspace:members:manage",
      "workspace:credentials:read",
      "workspace:credentials:write",
      "workspace:credentials:revoke",
      "workspace:designs:read",
      "workspace:designs:manage",
      "workspace:achievements:read",
      "workspace:achievements:manage",
      "workspace:api-keys:read",
      "workspace:api-keys:manage",
      "workspace:webhooks:read",
      "workspace:webhooks:manage",
      "workspace:analytics:read",
      "workspace:integrations:read",
      "workspace:integrations:manage",
      "workspace:jobs:read",
      "workspace:jobs:manage",
    ],
    isSystem: true,
  },
  ADMIN: {
    key: "ADMIN",
    displayName: "Admin",
    description:
      "Administrative control over organization members, invites, and all workspaces, excluding owner management and org deletion.",
    permissions: [
      "org:read",
      "org:update",
      "org:members:read",
      "org:members:manage",
      "org:invites:manage",
      "org:billing:read",
      "org:billing:manage",
      "org:keys:read",
      "org:keys:manage",
      "org:domains:read",
      "org:domains:manage",
      "org:email:read",
      "org:email:manage",
      "org:audit:read",
      "org:privacy:manage",
      "workspace:create",
      "workspace:read",
      "workspace:update",
      "workspace:delete",
      "workspace:members:manage",
      "workspace:credentials:read",
      "workspace:credentials:write",
      "workspace:credentials:revoke",
      "workspace:designs:read",
      "workspace:designs:manage",
      "workspace:achievements:read",
      "workspace:achievements:manage",
      "workspace:api-keys:read",
      "workspace:api-keys:manage",
      "workspace:webhooks:read",
      "workspace:webhooks:manage",
      "workspace:analytics:read",
      "workspace:integrations:read",
      "workspace:integrations:manage",
      "workspace:jobs:read",
      "workspace:jobs:manage",
    ],
    isSystem: true,
  },
  MEMBER: {
    key: "MEMBER",
    displayName: "Member",
    description: "Standard organization member with access to assigned workspaces.",
    permissions: [
      "org:read",
      "org:members:read",
      "org:keys:read",
      "org:domains:read",
      "org:email:read",
      "workspace:read",
      "workspace:credentials:read",
      "workspace:credentials:write",
      "workspace:credentials:revoke",
      "workspace:designs:read",
      "workspace:designs:manage",
      "workspace:achievements:read",
      "workspace:achievements:manage",
      "workspace:api-keys:read",
      "workspace:webhooks:read",
      "workspace:analytics:read",
      "workspace:integrations:read",
      "workspace:jobs:read",
      "workspace:jobs:manage",
    ],
    isSystem: true,
  },
  VIEWER: {
    key: "VIEWER",
    displayName: "Viewer",
    description: "Read-only access to assigned workspaces.",
    permissions: [
      "org:read",
      "org:domains:read",
      "workspace:read",
      "workspace:credentials:read",
      "workspace:designs:read",
      "workspace:achievements:read",
      "workspace:analytics:read",
      "workspace:integrations:read",
      "workspace:jobs:read",
    ],
    isSystem: true,
  },
};

export function hasImplicitAllWorkspaceAccess(permissions: readonly string[]): boolean {
  return permissions.includes("workspace:create");
}

export function isOrgAdminRole(roleKey: string): boolean {
  return roleKey === "OWNER" || roleKey === "ADMIN";
}

export function isSystemRoleKey(value: string): value is SystemRoleKey {
  return (SYSTEM_ROLE_KEYS as readonly string[]).includes(value);
}
