// Contexts
export {
  VariableContextComponent,
  useVariables,
  loadVars,
  type CredifyRuntimeVars,
} from "./context/variable-context.js";
export {
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
  ThemeProvider,
  useTheme,
  type ResolvedTheme,
  type ThemeContextValue,
  type ThemePreference,
} from "./context/theme-context.js";

// API Client, Types & Mutations
export {
  ApiError,
  CREDIFY_API_VERSION,
  apiFetch,
  setTenantForbiddenObserver,
  type ApiFetchOptions,
  type TenantForbiddenContext,
} from "./api/api-client.js";
export {
  SLUG_REGEX,
  type AcceptOrgInviteResultDto,
  type AuthMeOrgSummary,
  type AuthMeResponseDto,
  type AuthMeWorkspaceSummary,
  type AuthProviderId,
  type AuthProviderInfo,
  type AuthProvidersResponse,
  type AuthSessionResponse,
  type BillingCheckoutResponseDto,
  type BillingPortalResponseDto,
  type BillingSummaryDto,
  type CreateOrgInviteResponseDto,
  type CreateOrgResponseDto,
  type CredentialStandardKey,
  type Ed25519PublicJwk,
  type InspectOrgInviteResultDto,
  type OrgInviteDto,
  type OrgKeyOriginKey,
  type OrgKeyStatusKey,
  type OrgMemberDto,
  type OrganizationContextDto,
  type OrganizationDidSummaryDto,
  type OrganizationDto,
  type PaidPlanTierKey,
  type PlanLimitKey,
  type PlanLimitsMap,
  type PlanTierKey,
  type PlanUsageMap,
  type PublicOrganizationKeyDto,
  type PublicUserDto,
  type RoleDto,
  type SystemRoleKey,
  type UserOrgSummaryDto,
  type VisibleWorkspaceDto,
  type WorkspaceContextDto,
  type WorkspaceDto,
  type WorkspaceMemberDto,
} from "./api/types.js";
export {
  acceptInvite,
  addWorkspaceMember,
  createBillingCheckout,
  createBillingPortal,
  createOrgInvite,
  createOrganization,
  createWorkspace,
  deleteOrganization,
  deleteWorkspace,
  forgotPassword,
  importOrgSigningKey,
  inspectInvite,
  login,
  logout,
  register,
  removeOrgMember,
  removeWorkspaceMember,
  resetPassword,
  revokeOrgInvite,
  revokeOrgSigningKey,
  rotateOrgSigningKey,
  updateOrgMemberRole,
  updateOrganization,
  updateWorkspace,
} from "./api/mutations.js";

// Strict 1-Endpoint-Per-Hook SWR Wrappers
export { useAuthMe, useAuthProviders } from "./hooks/auth.hooks.js";
export {
  useCurrentOrganization,
  useOrgBilling,
  useOrgInvites,
  useOrgMembers,
  useOrgSigningKeys,
  useOrganizations,
} from "./hooks/organizations.hooks.js";
export {
  useCurrentWorkspace,
  useWorkspaceMembers,
  useWorkspaces,
} from "./hooks/workspaces.hooks.js";

// Owned Native UI Primitives (Zero Third-Party UI Widget Libraries)
export {
  Button,
  type ButtonProps,
  type ButtonSize,
  type ButtonVariant,
} from "./components/button.js";
export { Input, type InputProps } from "./components/input.js";
export { Select, type SelectOption, type SelectProps } from "./components/select.js";
export { Dialog, type DialogProps } from "./components/dialog.js";
export {
  ToastProvider,
  useToast,
  type ToastContextValue,
  type ToastInput,
  type ToastItem,
  type ToastVariant,
} from "./components/toast.js";
export { Badge, type BadgeProps, type BadgeVariant } from "./components/badge.js";
export { DataTable, type DataTableColumn, type DataTableProps } from "./components/data-table.js";
export { EmptyState, type EmptyStateProps } from "./components/empty-state.js";
