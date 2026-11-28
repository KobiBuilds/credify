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
  type CredentialEvidenceItem,
  type CredentialStandardKey,
  type CredentialStatusKey,
  type CredentialTemplateDto,
  type Ed25519PublicJwk,
  type InspectOrgInviteResultDto,
  type IssuedCredentialDto,
  type OrgInviteDto,
  type OrgKeyOriginKey,
  type OrgKeyStatusKey,
  type OrgMemberDto,
  type OrganizationContextDto,
  type OrganizationDidSummaryDto,
  type OrganizationDto,
  type PaginatedCredentialsDto,
  type PaidPlanTierKey,
  type PlanLimitKey,
  type PlanLimitsMap,
  type PlanTierKey,
  type PlanUsageMap,
  type PublicCredentialResponseDto,
  type PublicOrganizationKeyDto,
  type PublicUserDto,
  type RenderWarningDto,
  type RoleDto,
  type SystemRoleKey,
  type TemplateElementAlign,
  type TemplateFontFamily,
  type TemplateFormatValue,
  type TemplateImageElement,
  type TemplateOverlayElement,
  type TemplatePreviewResponseDto,
  type TemplateQrElement,
  type TemplateTextElement,
  type UserOrgSummaryDto,
  type VerificationResultDto,
  type VerificationStatusKey,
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
  createCredential,
  createOrgInvite,
  createOrganization,
  createTemplate,
  createWorkspace,
  deleteOrganization,
  deleteTemplate,
  deleteWorkspace,
  fetchPublicCredential,
  forgotPassword,
  importOrgSigningKey,
  inspectInvite,
  login,
  logout,
  patchCredential,
  previewTemplate,
  register,
  removeOrgMember,
  removeWorkspaceMember,
  resetPassword,
  revokeCredential,
  revokeOrgInvite,
  revokeOrgSigningKey,
  rotateOrgSigningKey,
  updateOrgMemberRole,
  updateOrganization,
  updateTemplate,
  updateWorkspace,
  verifyCredentialFile,
  verifyCredentialJson,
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
export {
  useCredential,
  useCredentials,
  type UseCredentialsParams,
} from "./hooks/credentials.hooks.js";
export { useTemplate, useTemplates } from "./hooks/templates.hooks.js";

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
