import { DEFAULT_APP_VERSION, resolveAppVersion } from "@credify/helpers";

export { DEFAULT_APP_VERSION, resolveAppVersion };
export const SERVER_VERSION = resolveAppVersion();

export { PrismaService } from "./database/prisma.service.js";
export { DatabaseModule } from "./database/database.module.js";
export {
  REDIS_CLIENT_OPTIONS,
  RedisClientService,
  type RedisClientFactory,
  type RedisClientServiceOptions,
  type RedisSubscriptionHandle,
} from "./common/redis-client.service.js";
export { ServerModule } from "./server.module.js";

// RBAC
export {
  SYSTEM_ROLE_KEYS,
  SYSTEM_ROLES,
  isOrgAdminRole,
  isSystemRoleKey,
  type Permission,
  type SystemRoleDefinition,
  type SystemRoleKey,
} from "./domains/rbac/rbac.constants.js";
export { RolesService } from "./domains/rbac/roles.service.js";

// Repositories & Projections
export {
  RoleRepository,
  ROLE_PUBLIC_SELECT,
  type RoleRecord,
} from "./database/repositories/role.repository.js";
export {
  UserRepository,
  USER_PUBLIC_SELECT,
  type PublicUser,
  type AuthUserCredentials,
} from "./database/repositories/user.repository.js";
export {
  OAuthIdentityRepository,
  type OAuthIdentityWithUser,
} from "./database/repositories/oauth-identity.repository.js";
export {
  RefreshTokenRepository,
  REFRESH_TOKEN_SAFE_SELECT,
  type RefreshTokenRecord,
} from "./database/repositories/refresh-token.repository.js";
export {
  PasswordResetTokenRepository,
  PASSWORD_RESET_TOKEN_SAFE_SELECT,
  type PasswordResetTokenRecord,
} from "./database/repositories/password-reset-token.repository.js";
export {
  OrganizationRepository,
  ORGANIZATION_PUBLIC_SELECT,
  ORGANIZATION_BILLING_SELECT,
  type OrganizationRecord,
  type OrganizationBillingRecord,
  type UserOrganizationSummary,
} from "./database/repositories/organization.repository.js";
export {
  BillingWebhookEventRepository,
  BILLING_WEBHOOK_EVENT_SELECT,
  sanitizeWebhookErrorMessage,
  type BillingWebhookEventRecord,
  type BillingWebhookStatusKey,
} from "./database/repositories/billing-webhook-event.repository.js";
export {
  OrgMemberRepository,
  type OrgMemberWithRole,
  type OrgMemberWithUserAndRole,
  type OrgMembershipContextRecord,
} from "./database/repositories/org-member.repository.js";
export {
  OrgInviteRepository,
  ORG_INVITE_PUBLIC_SELECT,
  type PublicOrgInvite,
  type OrgInviteWithOrganization,
} from "./database/repositories/org-invite.repository.js";
export {
  WorkspaceRepository,
  WORKSPACE_PUBLIC_SELECT,
  type WorkspaceRecord,
  type WorkspaceWithOptionalMemberRole,
} from "./database/repositories/workspace.repository.js";
export {
  WorkspaceMemberRepository,
  type WorkspaceMemberRecord,
  type WorkspaceMemberWithUser,
} from "./database/repositories/workspace-member.repository.js";

// Pluggable Auth Providers & Mailer Port
export type {
  AuthProvider,
  AuthProviderId,
  ExternalUserProfile,
  OAuthAuthorizationRequest,
  OAuthCallbackParams,
  PublicAuthProviderInfo,
} from "./providers/auth/auth-provider.interface.js";
export { LocalScryptProvider } from "./providers/auth/local-scrypt.provider.js";
export { GoogleOidcProvider } from "./providers/auth/google-oidc.provider.js";
export { GitHubOAuthProvider } from "./providers/auth/github-oauth.provider.js";
export { GenericOidcProvider } from "./providers/auth/generic-oidc.provider.js";
export { AuthProviderManager } from "./providers/auth/auth-provider.manager.js";
export {
  AUTH_MAILER_PORT,
  type AuthMailerPort,
  type OrgInviteEmailInput,
  type PasswordChangedEmailInput,
  type PasswordResetEmailInput,
} from "./providers/mail/auth-mailer.port.js";
export { ConsoleAuthMailer } from "./providers/mail/console-auth.mailer.js";
export type {
  EmailAttachment,
  EmailDeliveryResult,
  EmailProvider,
  EmailProviderId,
  ResolvedEmailMessage,
  SendEmailInput,
} from "./providers/mail/email-provider.interface.js";
export { ConsoleEmailProvider } from "./providers/mail/console-email.provider.js";
export { NodemailerSmtpProvider } from "./providers/mail/nodemailer-smtp.provider.js";
export { ResendEmailProvider } from "./providers/mail/resend-email.provider.js";
export { AwsSesV2DkimProvider } from "./providers/mail/aws-sesv2-dkim.provider.js";
export { EmailProviderManager } from "./providers/mail/email-provider.manager.js";
export { EmailService } from "./providers/mail/email.service.js";

// Pluggable Encryption, Storage & Billing Providers
export {
  hasEncryptionEnvelopePrefix,
  parseEncryptionEnvelope,
  type EncryptionProvider,
  type EncryptionProviderId,
  type ParsedEncryptionEnvelope,
} from "./providers/encryption/encryption-provider.interface.js";
export { LocalAesGcmProvider } from "./providers/encryption/local-aes-gcm.provider.js";
export { AwsKmsProvider } from "./providers/encryption/aws-kms.provider.js";
export { EncryptionProviderManager } from "./providers/encryption/encryption-provider.manager.js";
export { EncryptionService } from "./providers/encryption/encryption.service.js";

export type {
  StorageGetUrlOptions,
  StorageHttpReadAccess,
  StorageObjectData,
  StorageObjectMetadata,
  StorageProvider,
  StorageProviderId,
  StorageUploadInput,
} from "./providers/storage/storage-provider.interface.js";
export {
  assertSafeSvgPayload,
  canonicalizeStorageKey,
  encodeStoragePathSegments,
} from "./providers/storage/storage-validation.util.js";
export { LocalStorageProvider } from "./providers/storage/local-storage.provider.js";
export { S3StorageProvider } from "./providers/storage/s3-storage.provider.js";
export { StorageProviderManager } from "./providers/storage/storage-provider.manager.js";
export { StorageService } from "./providers/storage/storage.service.js";

export type {
  BillingCatalogV2,
  BillingCreditPackCheckoutInput,
  BillingCreditPackDto,
  BillingInterval,
  BillingMeterEventInput,
  BillingOverageConfig,
  BillingPlanCatalogItemDto,
  BillingPlanDefinition,
  BillingPortalInput,
  BillingProvider,
  BillingProviderId,
  BillingSubscriptionCheckoutInput,
  CloudEntitlementKey,
  CloudEntitlementsMap,
  PlanQuotaKey,
  PlanQuotasMap,
  PlanUsageMap,
  ResolvedStripePriceMatch,
  VerifiedBillingWebhookEvent,
} from "./providers/billing/billing-provider.interface.js";
export { UnlimitedSelfHostProvider } from "./providers/billing/unlimited-selfhost.provider.js";
export { StripeMeteredProvider } from "./providers/billing/stripe-metered.provider.js";
export { BillingProviderManager } from "./providers/billing/billing-provider.manager.js";
export {
  PlanLimitExceededException,
  type PlanLimitExceededDetails,
} from "./domains/billing/plan-limit-exceeded.exception.js";
export {
  PlanEntitlementRequiredException,
  type PlanEntitlementRequiredDetails,
} from "./domains/billing/plan-entitlement-required.exception.js";
export {
  QUOTA_REJECTION_RECORDED_SYMBOL,
  SafetyLimitExceededException,
  isQuotaRejectionRecorded,
  markQuotaRejectionRecorded,
  type SafetyLimitErrorCode,
  type SafetyLimitExceededDetails,
} from "./domains/billing/safety-limit-exceeded.exception.js";
export {
  OrganizationSuspendedError,
  PortalQuarantinedException,
  createOrganizationSuspendedException,
  createUserSuspendedException,
} from "./domains/billing/suspension.exceptions.js";
export {
  BILLING_EMAIL_PORT,
  BILLING_STORAGE_QUOTA_PORT,
  type BillingEmailPort,
  type BillingStorageQuotaPort,
  type EmailDailyQuotaOutcome,
} from "./domains/billing/billing.tokens.js";
export {
  OrgStorageAccountingService,
  type OrgStorageUploadInput,
} from "./providers/storage/org-storage-accounting.service.js";
export {
  BillingService,
  type AdminOrgBillingSnapshot,
  type BillingSummaryResponse,
  type CredentialsReservationOutcome,
  type DailySafetyMetric,
  type DowngradeOverQuotaNotice,
  type FlushBillingMeterEventsResult,
  type GraceBufferAlertPayload,
  type OrgRateLimitMetric,
  type OrgRateLimitOutcome,
  type PlanLimitMetric,
  type ResolvedDimensionPolicy,
  type ResolvedEffectivePlan,
  type SnapshotActiveHostedMeterResult,
  type StripeWebhookResult,
} from "./domains/billing/billing.service.js";

// Auth, Org, Workspace Services & Crypto
export {
  normalizeEmail,
  generateOpaqueToken,
  hashOpaqueToken,
  generatePkceVerifier,
  computePkceChallenge,
  sanitizeReturnTo,
  encryptOAuthTx,
  decryptOAuthTx,
  type OAuthTransactionPayload,
} from "./domains/auth/auth.crypto.js";
export {
  JwtTokenService,
  ACCESS_TOKEN_TTL_SECONDS,
  type AccessTokenPayload,
} from "./domains/auth/jwt.service.js";
export { RateLimiterService, type RateLimitResult } from "./domains/auth/rate-limiter.service.js";
export {
  AuthService,
  REFRESH_TOKEN_TTL_MS,
  type AuthMeResponse,
  type AuthSessionResult,
  type PublicUserWithPasswordState,
  type SessionClientMeta,
} from "./domains/auth/auth.service.js";
export {
  OrganizationsService,
  type OrganizationContext,
} from "./domains/organizations/organizations.service.js";
export {
  OrgInvitesService,
  type InspectOrgInviteResult,
  type AcceptOrgInviteResult,
} from "./domains/organizations/org-invites.service.js";
export {
  WorkspacesService,
  type VisibleWorkspaceSummary,
  type WorkspaceContext,
  type WorkspaceMemberSummary,
} from "./domains/workspaces/workspaces.service.js";

// DTOs
export { RegisterDto } from "./dtos/auth/register.dto.js";
export { LoginDto } from "./dtos/auth/login.dto.js";
export { RefreshTokenDto } from "./dtos/auth/refresh.dto.js";
export { ForgotPasswordDto } from "./dtos/auth/forgot-password.dto.js";
export { ResetPasswordDto } from "./dtos/auth/reset-password.dto.js";
export { OAuthStartQueryDto } from "./dtos/auth/oauth-start-query.dto.js";
export { UpdateProfileDto } from "./dtos/auth/update-profile.dto.js";
export { UploadAvatarDto } from "./dtos/auth/upload-avatar.dto.js";
export { ChangePasswordDto } from "./dtos/auth/change-password.dto.js";
export { CreateOrganizationDto, SLUG_REGEX } from "./dtos/organizations/create-org.dto.js";
export { UpdateOrganizationDto } from "./dtos/organizations/update-org.dto.js";
export { UpdateOrgMemberRoleDto } from "./dtos/organizations/update-org-member.dto.js";
export { CreateOrgInviteDto } from "./dtos/organizations/create-org-invite.dto.js";
export { InviteTokenDto } from "./dtos/organizations/invite-token.dto.js";
export { CreateWorkspaceDto } from "./dtos/workspaces/create-workspace.dto.js";
export { UpdateWorkspaceDto } from "./dtos/workspaces/update-workspace.dto.js";
export { AddWorkspaceMemberDto } from "./dtos/workspaces/add-workspace-member.dto.js";
export { CreateBillingCheckoutDto } from "./dtos/billing/create-billing-checkout.dto.js";
export { CreateCreditPackCheckoutDto } from "./dtos/billing/create-credit-pack-checkout.dto.js";
export { CreateBillingPortalDto } from "./dtos/billing/create-billing-portal.dto.js";

// Temporal Client (client-only, zero worker threads)
export {
  BILLING_ACTIVE_HOSTED_SNAPSHOT_SCHEDULE_ID,
  BILLING_METER_FLUSH_SCHEDULE_ID,
  DELIVER_WEBHOOK_WORKFLOW_V1,
  ISSUE_BATCH_WORKFLOW_V1,
  ISSUE_CREDENTIAL_WORKFLOW_V1,
  MAX_TEMPORAL_PAYLOAD_BYTES,
  RE_RENDER_CREDENTIAL_WORKFLOW_V1,
  SEND_CREDENTIAL_EMAIL_WORKFLOW_V1,
  SYSTEM_PING_WORKFLOW_V1,
  TEMPORAL_TASK_QUEUES,
  buildIssueBatchWorkflowId,
  type DeliverWebhookWorkflowInput,
  type EnqueueWebhookDeliveriesInput,
  type IssueBatchWorkflowInput,
  type IssueCredentialWorkflowInput,
  type QueueProbeReport,
  type ReRenderCredentialWorkflowInput,
  type SendCredentialEmailWorkflowInput,
  type SystemPingInput,
  type SystemPingResult,
  type TemporalTaskQueue,
} from "./temporal/temporal.contracts.js";
export {
  TemporalClientService,
  assertValidTemporalPayload,
  type StartTemporalWorkflowOptions,
  type TemporalHealthStatus,
} from "./temporal/temporal-client.service.js";
export { TemporalClientModule } from "./temporal/temporal-client.module.js";

// F005 — Multi-Standard OBv3, did:web & Signing Keys
export {
  OrganizationKeyRepository,
  ORGANIZATION_KEY_PUBLIC_SELECT,
  type OrganizationKeyPublicRecord,
  type OrganizationKeySigningRecord,
} from "./database/repositories/organization-key.repository.js";
export type {
  CredentialSignRequest,
  CredentialSignatureEncoding,
  CredentialSigner,
  CredentialStandardProvider,
  CredentialSubjectInput,
  CredentialVerificationCheck,
  CredentialVerificationInput,
  CredentialVerificationOutput,
  NormalizedCredentialPayload,
  ResolvedVerificationMethod,
  SignedCredentialEnvelope,
  SigningKeyMaterial,
  VerificationKeyReference,
} from "./providers/credentials/credential-standard-provider.interface.js";
export {
  createLocalPemCredentialSigner,
  createLocalPemSigningMaterial,
} from "./providers/credentials/local-credential-signer.js";
export {
  canonicalizeJsonJcs,
  decodeBase58Btc,
  decodeEd25519PublicKeyMultibase,
  encodeBase58Btc,
  encodeEd25519PublicKeyMultibase,
  extractEd25519PublicMaterial,
  parseEd25519PrivateKeyFromJwk,
  parseEd25519PrivateKeyFromPem,
  publicKeyObjectFromJwk,
  publicKeyObjectFromMultibase,
} from "./providers/credentials/ed25519-multikey.util.js";
export {
  OBV3_CONTEXT_3_0_2_URL,
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_CONTEXT_UNVERSIONED_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  W3C_DATA_INTEGRITY_V2_CONTEXT_URL,
  W3C_DID_V1_CONTEXT_URL,
  W3C_MULTIKEY_V1_CONTEXT_URL,
  W3C_VC_STATUS_V1_CONTEXT_URL,
  W3C_VC_V1_CONTEXT_URL,
  W3C_VC_V2_CONTEXT_URL,
  getBundledContextUrls,
  offlineDocumentLoader,
} from "./providers/credentials/offline-context-loader.js";
export {
  OBV3_ACHIEVEMENT_SCHEMA_URL,
  OBV3_ANY_ACHIEVEMENT_SCHEMA_URL,
  OBV3_PROFILE_SCHEMA_URL,
  validateAchievementForVerifier,
  validateStrictIssuanceSchema,
  validateStrictProfileSchema,
} from "./providers/credentials/obv3-schema-validator.util.js";
export {
  ALLOWED_VC_JWT_ALGS,
  MAX_VC_JWT_BYTES,
  isCompactJws,
  parseVcJwtUnverified,
  verifyVcJwt,
  type AllowedVcJwtAlg,
  type ParsedVcJwt,
} from "./providers/credentials/vc-jwt.util.js";
export {
  extractIssuerDid,
  signDocumentEddsaJcs2022,
  signDocumentEddsaRdfc2022,
  verifyDocumentDataIntegrityEddsa,
  type DataIntegrityProofObject,
} from "./providers/credentials/data-integrity-eddsa.util.js";
export { OpenBadgesV3Provider } from "./providers/credentials/open-badges-v3.provider.js";
export { CredentialStandardManager } from "./providers/credentials/credential-standard.manager.js";
export {
  DOMAIN_RESOLVER_PORT,
  type DomainResolverPort,
} from "./domains/keys/domain-resolver.port.js";
export { KEY_LIFECYCLE_PORT, type KeyLifecyclePort } from "./domains/keys/key-lifecycle.port.js";
export {
  DidService,
  type DidDocument,
  type DidVerificationMethodDocument,
  type ValidatedDidHost,
} from "./domains/keys/did.service.js";
export { SigningKeyService } from "./domains/keys/signing-key.service.js";
export { KEY_FRAGMENT_REGEX, RotateOrgKeyDto } from "./dtos/keys/rotate-org-key.dto.js";
export { ImportByokKeyDto } from "./dtos/keys/import-byok-key.dto.js";
export { RevokeOrgKeyDto } from "./dtos/keys/revoke-org-key.dto.js";

// F006 — Bitstring Status List Revocation, Live PATCH & Public Verifier
export {
  STATUS_LIST_SELECT,
  StatusListRepository,
  type StatusListRecord,
} from "./database/repositories/status-list.repository.js";
export {
  ISSUED_CREDENTIAL_ISSUER_SELECT,
  ISSUED_CREDENTIAL_PUBLIC_SELECT,
  IssuedCredentialRepository,
  type IssuedCredentialInternalSignRecord,
  type IssuedCredentialIssuerRecord,
  type IssuedCredentialPublicRecord,
} from "./database/repositories/issued-credential.repository.js";
export {
  CREDENTIAL_ASSET_LIFECYCLE_PORT,
  type CredentialAssetLifecyclePort,
} from "./domains/credentials/credential-asset-lifecycle.port.js";
export {
  BAKED_CREDENTIAL_EXTRACTOR_PORT,
  type BakedCredentialExtractorPort,
} from "./providers/credentials/baked-credential-extractor.port.js";
export {
  DEFAULT_BITSTRING_LENGTH,
  MAX_DECOMPRESSED_BITSTRING_BYTES,
  VALID_BITSTRING_STATUS_SIZES,
  createEmptyEncodedBitstring,
  decodeBitstringToBuffer,
  encodeBitstringBuffer,
  getBitstringBit,
  getBitstringStatusValue,
  setBitstringBit,
} from "./domains/credentials/bitstring.util.js";
export {
  computeNextMonotonicValidFrom,
  extractStoredValidFrom,
} from "./domains/credentials/valid-from.util.js";
export {
  StatusListService,
  type AllocatedStatusListSlot,
} from "./domains/credentials/status-list.service.js";
export {
  SELECTIVE_DISCLOSURE_REDACTED_RECIPIENT_NAME,
  isJsonPointerCoveredByMandatory,
  redactPublicCredentialFields,
  resolveEffectiveMandatoryPointerList,
  resolvePublicSignedPayloadOrThrow,
  type RedactedPublicCredentialFields,
} from "./domains/credentials/public-credential-redaction.util.js";
export {
  CredentialsService,
  computeEffectiveCredentialStatus,
} from "./domains/credentials/credentials.service.js";
export {
  SsrfSafeHttpClient,
  isPrivateOrReservedIp,
  type SsrfSafeBinaryHttpResponse,
  type SsrfSafeFetchOptions,
  type SsrfSafeHttpResponse,
} from "./domains/verifier/ssrf-safe-http.client.js";
export {
  VerificationKeyResolverService,
  isSafePublicVerificationJwk,
} from "./domains/verifier/verification-key-resolver.service.js";
export {
  VerifierService,
  didWebToDocumentUrl,
  type VerificationCacheStats,
  type VerifyCredentialOptions,
} from "./domains/verifier/verifier.service.js";
export {
  CreateCredentialDto,
  CredentialEvidenceItemDto,
} from "./dtos/credentials/create-credential.dto.js";
export { PatchCredentialDto } from "./dtos/credentials/patch-credential.dto.js";
export { ReRenderCredentialDto } from "./dtos/credentials/re-render-credential.dto.js";
export { IsEntityId } from "./dtos/common/is-entity-id.decorator.js";
export { RevokeCredentialDto } from "./dtos/credentials/revoke-credential.dto.js";
export { SuspendCredentialDto } from "./dtos/credentials/suspend-credential.dto.js";
export { ListCredentialsQueryDto } from "./dtos/credentials/list-credentials-query.dto.js";
export {
  IsCredentialPayloadConstraint,
  VerifyCredentialDto,
  VerifyFileBodyDto,
} from "./dtos/credentials/verify-credential.dto.js";

// F007 / F030 — Deterministic Zero-Chromium Rendering, Designs, Achievements & Starter Gallery
export {
  DESIGN_SUMMARY_SELECT,
  DESIGN_TEMPLATE_PUBLIC_SELECT,
  DESIGN_TEMPLATE_SELECT,
  DesignTemplateRepository,
  type DesignSummaryRecord,
  type DesignTemplatePublicRecord,
  type DesignTemplateRecord,
} from "./database/repositories/design-template.repository.js";
export {
  ACHIEVEMENT_PUBLIC_SELECT,
  ACHIEVEMENT_SELECT,
  AchievementRepository,
  type AchievementPublicRecord,
  type AchievementRecord,
} from "./database/repositories/achievement.repository.js";
export { FontRegistryService, type LoadedSatoriFont } from "./rendering/font-registry.service.js";
export {
  StarterAssetService,
  decodePngRgbOrRgba,
  encodePngRgbOrRgba,
  type DecodedPngImage,
} from "./rendering/starter-asset.service.js";
export {
  SvgTemplateImporter,
  type ImportedSvgTemplateResult,
} from "./rendering/svg-template-importer.js";
export { CredentialBakingService } from "./rendering/credential-baking.service.js";
export {
  CredentialRenderService,
  buildDefaultDesignConfig,
  fitTextToBox,
  resolveTemplateBinding,
  type CredentialRenderData,
  type RenderDesignConfig,
  type RenderOrgBranding,
  type RenderedBadgeArtifacts,
  type RenderedCertificateArtifacts,
  type RenderedCredentialArtifacts,
} from "./rendering/credential-render.service.js";
export {
  parseCredentialDesignSnapshot,
  snapshotToRenderDesignConfig,
  toDesignRenderSnapshot,
  type CredentialDesignSnapshotJson,
  type DesignRenderSnapshot,
} from "./rendering/design-snapshot.util.js";
export {
  CredentialArtifactService,
  toRenderDesignConfig,
  type DownloadArtifactFormat,
  type RenderCredentialInput,
  type RenderCredentialOutput,
} from "./rendering/credential-artifact.service.js";
export { DesignsService } from "./domains/designs/designs.service.js";
export { AchievementsService } from "./domains/achievements/achievements.service.js";
export { CreateDesignDto } from "./dtos/designs/create-design.dto.js";
export { UpdateDesignDto } from "./dtos/designs/update-design.dto.js";
export { PreviewDesignDraftDto, PreviewDesignDto } from "./dtos/designs/preview-design.dto.js";
export {
  ALLOWED_DESIGN_ASSET_MIMES,
  UploadDesignAssetDto,
  type DesignAssetMimeType,
} from "./dtos/designs/upload-design-asset.dto.js";
export { CreateAchievementDto } from "./dtos/achievements/create-achievement.dto.js";
export { UpdateAchievementDto } from "./dtos/achievements/update-achievement.dto.js";

// F008 — Idempotent B2B API, Scoped Keys, Batch Quota Guard & Replayable Webhooks
export {
  API_KEY_PUBLIC_SELECT,
  ApiKeyRepository,
  type ApiKeyPublicRecord,
} from "./database/repositories/api-key.repository.js";
export {
  WEBHOOK_ENDPOINT_PUBLIC_SELECT,
  WebhookEndpointRepository,
  type WebhookEndpointDeliveryRecord,
  type WebhookEndpointPublicRecord,
} from "./database/repositories/webhook-endpoint.repository.js";
export { WebhookDeliveryRepository } from "./database/repositories/webhook-delivery.repository.js";
export { IssuanceBatchRepository } from "./database/repositories/issuance-batch.repository.js";
export { IdempotencyRecordRepository } from "./database/repositories/idempotency-record.repository.js";
export {
  API_KEY_SCOPE_TO_PERMISSION,
  ApiKeysService,
  hashApiKeyToken,
  isCredifyApiKeyToken,
  type AuthenticatedApiKeyContext,
} from "./domains/b2b/api-keys.service.js";
export {
  WebhooksService,
  buildWebhookSecretAad,
  signWebhookPayload,
  type WebhookAttemptResult,
} from "./domains/b2b/webhooks.service.js";
export {
  IdempotencyService,
  canonicalizeJsonValue,
  hashCanonicalRequestBody,
  type IdempotencyReadOnlyLookup,
} from "./domains/b2b/idempotency.service.js";
export {
  B2bCredentialsService,
  type StoredBatchItem,
} from "./domains/b2b/b2b-credentials.service.js";
export { TemporalCredentialAssetLifecycleAdapter } from "./domains/b2b/temporal-credential-asset-lifecycle.adapter.js";
export { CreateApiKeyDto } from "./dtos/b2b/create-api-key.dto.js";
export { CreateWebhookEndpointDto } from "./dtos/b2b/create-webhook-endpoint.dto.js";
export { RotateWebhookSecretDto } from "./dtos/b2b/rotate-webhook-secret.dto.js";
export { UpdateWebhookEndpointDto } from "./dtos/b2b/update-webhook-endpoint.dto.js";
export { ListWebhookDeliveriesQueryDto } from "./dtos/b2b/list-webhook-deliveries-query.dto.js";
export { IssueV1CredentialDto } from "./dtos/b2b/issue-v1-credential.dto.js";
export {
  BatchCredentialItemDto,
  BatchIssueCredentialsDto,
} from "./dtos/b2b/batch-issue-credentials.dto.js";

// F009 — White-Label Domains, Org Branding & Per-Org SMTP / SESv2 DKIM
export {
  CUSTOM_DOMAIN_SELECT,
  CustomDomainRepository,
  type ActiveCustomHostMatch,
  type CustomDomainRecord,
} from "./database/repositories/custom-domain.repository.js";
export {
  SMTP_CONFIG_PUBLIC_SELECT,
  OrgEmailConfigRepository,
  type SafeOrgEmailConfigRecord,
} from "./database/repositories/org-email-config.repository.js";
export {
  ORGANIZATION_BRANDING_INTERNAL_SELECT,
  ORGANIZATION_BRANDING_SELECT,
  type OrganizationBrandingInternalRecord,
  type OrganizationBrandingRecord,
} from "./database/repositories/organization.repository.js";
export {
  DNS_LOOKUP_PORT,
  NodeDnsLookupAdapter,
  type DnsLookupAddress,
  type DnsLookupPort,
} from "./providers/domains/dns-lookup.port.js";
export type {
  DomainProvider,
  ProvisionDomainInput,
  ProvisionDomainResult,
  VerifyDomainInput,
  VerifyDomainResult,
} from "./providers/domains/domain-provider.interface.js";
export { CaddyOnDemandProvider } from "./providers/domains/caddy-on-demand.provider.js";
export {
  CLOUDFLARE_API_CLIENT_PORT,
  CloudflareSaasProvider,
  FetchCloudflareApiClient,
  type CloudflareApiClientPort,
  type CloudflareCustomHostnameRecord,
} from "./providers/domains/cloudflare-saas.provider.js";
export { DomainProviderManager } from "./providers/domains/domain-provider.manager.js";
export {
  EMAIL_IDENTITY_PROVIDER,
  type CheckDomainIdentityResult,
  type CreateDomainIdentityResult,
  type EmailIdentityProvider,
} from "./providers/mail/email-identity-provider.interface.js";
export {
  AwsSesV2IdentityProvider,
  type SesIdentityClientLike,
} from "./providers/mail/aws-sesv2-identity.provider.js";
export type { CustomSmtpTransportOptions } from "./providers/mail/nodemailer-smtp.provider.js";
export type { ResolvedCustomHostOrg } from "./domains/keys/domain-resolver.port.js";
export {
  getConfiguredPlatformHostnames,
  normalizeAndValidateCustomDomainHostname,
  normalizeIncomingHostname,
} from "./domains/domains/hostname.util.js";
export { DomainsResolverAdapter } from "./domains/domains/domains-resolver.adapter.js";
export { DomainsService } from "./domains/domains/domains.service.js";
export { OrgEmailService, buildOrgSmtpAad } from "./domains/domains/org-email.service.js";
export { CreateCustomDomainDto } from "./dtos/domains/create-custom-domain.dto.js";
export {
  InitOrgSesDkimDto,
  RevertOrgEmailDto,
  TestOrgSmtpDto,
  UpsertOrgSmtpConfigDto,
} from "./dtos/domains/org-email.dto.js";
export { UpdateOrgBrandingDto } from "./dtos/organizations/update-org-branding.dto.js";
export { UploadOrgLogoDto } from "./dtos/organizations/upload-org-logo.dto.js";

// F010 / F015 / F018 — Temporal Workflow Contracts
export {
  FLUSH_BILLING_METERS_WORKFLOW_V1,
  type FlushBillingMetersWorkflowInput,
  type FlushBillingMetersWorkflowResult,
} from "./temporal/temporal.contracts.js";
export { RosterPreflightRepository } from "./database/repositories/roster-preflight.repository.js";
export { escapeCsvCell, serializeCsvRows } from "./domains/rosters/csv-escape.util.js";
export {
  RosterFileParser,
  detectRosterFormat,
  type ParsedRosterTable,
} from "./domains/rosters/roster-file.parser.js";
export {
  RosterHeaderMapper,
  extractDesignCustomFieldKeys,
  extractTemplateCustomFieldKeys,
  levenshteinDistance,
} from "./domains/rosters/roster-header.mapper.js";
export {
  RosterDateNormalizer,
  type NormalizedDateResult,
} from "./domains/rosters/roster-date.normalizer.js";
export { RosterPreflightService } from "./domains/rosters/roster-preflight.service.js";
export {
  CreateRosterPreflightDto,
  DispatchRosterDto,
  ListBatchesQueryDto,
  ListRosterRowsQueryDto,
  PatchRosterRowDto,
  RosterMappingEntryDto,
  UpdateRosterMappingDto,
} from "./dtos/rosters/roster-preflight.dto.js";

// F011 — Login-Free White-Label Recipient Portal & Pluggable WalletProvider
export {
  ORGANIZATION_PORTAL_SELECT,
  type OrganizationPortalRecord,
} from "./database/repositories/organization.repository.js";
export type {
  WalletProvider,
  WalletShareInput,
} from "./providers/wallets/wallet-provider.interface.js";
export { LinkedInDeepLinkProvider } from "./providers/wallets/linkedin-deeplink.provider.js";
export { WalletProviderManager } from "./providers/wallets/wallet-provider.manager.js";
export {
  PortalUrlService,
  resolveAbsoluteCredentialAssetUrl,
  sanitizeIssuerProfileUrl,
} from "./domains/portal/portal-url.service.js";
export { PublicPortalService } from "./domains/portal/public-portal.service.js";

// F012 — Privacy-Respecting Engagement Analytics & Optional Learner Backpack
export { AnalyticsRepository } from "./database/repositories/analytics.repository.js";
export {
  LEARNER_PROFILE_PUBLIC_SELECT,
  LEARNER_PROFILE_SELF_SELECT,
  LearnerProfileRepository,
  type LearnerProfileSelfRecord,
} from "./database/repositories/learner-profile.repository.js";
export { LearnerMagicLinkRepository } from "./database/repositories/learner-magic-link.repository.js";
export { LearnerVisibilityRepository } from "./database/repositories/learner-visibility.repository.js";
export {
  generateCredentialClaimToken,
  verifyCredentialClaimToken,
} from "./domains/analytics/claim-token.util.js";
export { AnalyticsService } from "./domains/analytics/analytics.service.js";
export {
  LEARNER_JWT_AUDIENCE,
  LEARNER_TOKEN_TTL_SECONDS,
  LearnerJwtService,
  type LearnerTokenPayload,
} from "./domains/backpack/learner-jwt.service.js";
export { LearnerBackpackService } from "./domains/backpack/learner-backpack.service.js";
export {
  AnalyticsDateRangeQueryDto,
  RecordAnalyticsEventDto,
} from "./dtos/analytics/analytics.dto.js";
export {
  RequestLearnerMagicLinkDto,
  SetLearnerCredentialVisibilityDto,
  UpdateLearnerProfileDto,
  VerifyLearnerMagicLinkDto,
} from "./dtos/backpack/backpack.dto.js";

// F013 — Production MCP Server & OAuth 2.1 DCR
export {
  MCP_OAUTH_CLIENT_PUBLIC_SELECT,
  MCP_OAUTH_GRANT_ISSUER_SELECT,
  McpOAuthRepository,
  type McpOAuthClientPublicRecord,
  type McpOAuthGrantIssuerRecord,
} from "./database/repositories/mcp-oauth.repository.js";
export { McpOAuthProtocolException } from "./domains/mcp/mcp-oauth.exception.js";
export { McpSessionService, type McpSessionMetadata } from "./domains/mcp/mcp-session.service.js";
export {
  McpOAuthService,
  extractBasicAuthCredentials,
  hashMcpToken,
  isMcpOAuthAccessToken,
  validateOAuthRedirectUri,
  type AuthenticatedMcpPrincipal,
  type OAuthTokenResponse,
  type RegisteredMcpOAuthClientResponse,
} from "./domains/mcp/mcp-oauth.service.js";
export {
  DEFAULT_MCP_PROTOCOL_VERSION,
  MAX_MCP_JSONRPC_BATCH_SIZE,
  McpServerService,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpToolAnnotations,
  type McpToolDefinition,
} from "./domains/mcp/mcp-server.service.js";
export {
  AuthorizeDecisionDto,
  OAuthRevokeRequestDto,
  OAuthTokenRequestDto,
  RegisterMcpOAuthClientDto,
} from "./dtos/mcp/mcp-oauth.dto.js";

// F016 — Native LTI 1.3 LMS Connector (Canvas, Moodle, Open edX)
export {
  LMS_COURSE_RULE_INTERNAL_SELECT,
  LMS_COURSE_RULE_PUBLIC_SELECT,
  LMS_ISSUANCE_EVENT_SELECT,
  LMS_REGISTRATION_INTERNAL_SELECT,
  LMS_REGISTRATION_PUBLIC_SELECT,
  LmsRepository,
  type LmsCourseRuleInternalRecord,
  type LmsCourseRulePublicRecord,
  type LmsIssuanceEventRecord,
  type LmsRegistrationInternalRecord,
  type LmsRegistrationPublicRecord,
} from "./database/repositories/lms.repository.js";
export {
  type LmsProvider,
  type LmsScoreFetchInput,
  type LmsWebhookVerifyInput,
  type LtiDeepLinkContentItem,
  type LtiDeepLinkSignInput,
  type LtiOidcLoginInput,
  type LtiVerifyLaunchInput,
  type VerifiedLmsCompletionPayload,
  type VerifiedLmsLaunchClaims,
} from "./providers/lms/lms-provider.interface.js";
export { Lti13Provider } from "./providers/lms/lti13.provider.js";
export { LmsProviderManager } from "./providers/lms/lms-provider.manager.js";
export {
  LmsConnectorService,
  buildLmsRegistrationKeyAad,
  buildLmsRuleSecretAad,
  type LmsWebhookOutcome,
  type LtiDeepLinkTokenPayload,
  type LtiLaunchOutcome,
} from "./domains/lms/lms-connector.service.js";
export {
  CompleteLtiDeepLinkDto,
  CreateLmsCourseRuleDto,
  CreateLmsRegistrationDto,
  ListLmsEventsQueryDto,
  UpdateLmsCourseRuleDto,
  UpdateLmsRegistrationDto,
} from "./dtos/lms/lms.dto.js";

// F017 — Digital Wallet Passes (Apple .pkpass & Google Wallet JWT)
export {
  APPLE_WALLET_REGISTRATION_PUBLIC_SELECT,
  AppleWalletRegistrationRepository,
  type AppleWalletDeviceRegistrationRecord,
} from "./database/repositories/apple-wallet-registration.repository.js";
export type { WalletPassRenderInput } from "./providers/wallets/wallet-provider.interface.js";
export {
  createDetachedPkcs7Signature,
  normalizePemEnvValue,
  verifyDetachedPkcs7Signature,
  type DetachedPkcs7SignInput,
  type VerifiedPkcs7Result,
} from "./providers/wallets/pkcs7-detached-signer.js";
export {
  buildZipArchive,
  readZipArchive,
  type ZipArchiveEntry,
} from "./providers/wallets/zip-archive.util.js";
export { ApplePassKitProvider } from "./providers/wallets/apple-passkit.provider.js";
export { GoogleWalletProvider } from "./providers/wallets/google-wallet.provider.js";
export {
  WalletPassService,
  type ApplePassDownloadResult,
  type ApplePassRefreshResult,
} from "./domains/portal/wallet-pass.service.js";
export { AppleWalletLogDto, RegisterAppleWalletDeviceDto } from "./dtos/portal/apple-wallet.dto.js";

// F019 — Production Runtime Hardening, Probes & Runtime Feature Flags
export {
  SYSTEM_META_SELECT,
  SystemMetaRepository,
  type SystemMetaRecord,
} from "./database/repositories/system-meta.repository.js";
export { HealthProbeService } from "./domains/health/health-probe.service.js";
export { RuntimeFlagsService } from "./domains/runtime/runtime-flags.service.js";
export type { RedisHealthCheckResult } from "./domains/auth/rate-limiter.service.js";

// F020 — GCP-Native Cloud KMS & Keyless GCS Providers
export { computeCrc32c } from "./providers/encryption/crc32c.util.js";
export {
  GCP_KMS_KEY_NAME_REGEX,
  GcpKmsProvider,
  type GcpKmsClientLike,
  type GcpKmsCryptoKeyResponse,
  type GcpKmsDecryptResponse,
  type GcpKmsEncryptResponse,
} from "./providers/encryption/gcp-kms.provider.js";
export {
  GCS_BUCKET_NAME_REGEX,
  GcsStorageProvider,
  isValidGcsBucketName,
  type GcsBucketLike,
  type GcsFileLike,
} from "./providers/storage/gcs-storage.provider.js";

// F021 — Observability Spine (OTel, Structured JSON Logging, Prometheus /metrics & Optional Sentry)
export { isSensitiveKey, redactSensitiveData, redactString } from "./observability/redact.util.js";
export {
  RequestContextStore,
  type RequestContextData,
} from "./observability/request-context.store.js";
export {
  CredifyLoggerService,
  createCredifyLogger,
  type CredifyLogFormat,
  type CredifyLogLevel,
  type CredifyLoggerOptions,
} from "./observability/structured-logger.service.js";
export {
  getActiveObservabilityHandle,
  initObservability,
  parseOtlpHeaders,
  resolveOtlpTracesUrl,
  type InitObservabilityOptions,
  type ObservabilityHandle,
} from "./observability/otel.bootstrap.js";
export {
  MetricsService,
  normalizeExpressRoute,
  toStatusClass,
  type MetricsServiceOptions,
} from "./observability/metrics.service.js";
export {
  startMetricsServer,
  type MetricsServerHandle,
  type StartMetricsServerOptions,
} from "./observability/metrics-server.js";
export {
  captureSentryException,
  initSentry,
  isSentryInitialized,
  scrubSentryEvent,
  shutdownSentry,
  type InitSentryOptions,
} from "./observability/sentry.bootstrap.js";

// F022 — Async Jobs Center & Scheduled Data-Hygiene Cleanup Cron
export {
  ASYNC_JOB_EVENT_SELECT,
  ASYNC_JOB_SELECT,
  AsyncJobRepository,
  type AsyncJobEventRecord,
  type AsyncJobRecord,
} from "./database/repositories/async-job.repository.js";
export { ListJobsQueryDto } from "./dtos/jobs/list-jobs-query.dto.js";
export { AsyncJobsService, type AsyncJobScopeContext } from "./domains/jobs/async-jobs.service.js";
export { MaintenanceCleanupService } from "./domains/maintenance/maintenance-cleanup.service.js";
export {
  CANCEL_BATCH_SIGNAL,
  MAINTENANCE_CLEANUP_SCHEDULE_ID,
  MAINTENANCE_CLEANUP_WORKFLOW_V1,
  type MaintenanceCleanupWorkflowInput,
} from "./temporal/temporal.contracts.js";

// F023 — Enterprise Governance: Immutable AuditLog & GDPR DSAR Export / OBv3-Safe Erasure
export {
  AUDIT_LOG_SELECT,
  AuditLogRepository,
  type AuditLogRecord,
} from "./database/repositories/audit-log.repository.js";
export {
  DSAR_REQUEST_SELECT,
  DataSubjectRequestRepository,
  type DataSubjectRequestRecord,
} from "./database/repositories/data-subject-request.repository.js";
export {
  DsarEraseRequestDto,
  DsarExportRequestDto,
  ExportAuditLogsQueryDto,
  ListAuditLogsQueryDto,
} from "./dtos/governance/governance.dto.js";
export {
  AuditLogService,
  computeKeyedIpHash,
  type RecordAuditLogInput,
} from "./domains/governance/audit-log.service.js";
export { PrivacyDsarService, sha256Hex } from "./domains/governance/privacy-dsar.service.js";

// F024 — 4-Pillar QA & DevSecOps Platform (qa:seed)
export {
  QaSeedService,
  assertQaSeedAllowed,
  type QaSeedOptions,
  type QaSeedResult,
} from "./domains/maintenance/qa-seed.service.js";

// F027 — OB 3.0 Rich Data Model, HTTPS Achievements & §9.2 Endorsement Platform
export {
  ISSUED_ENDORSEMENT_SELECT,
  IssuedEndorsementRepository,
  type IssuedEndorsementRecord,
} from "./database/repositories/issued-endorsement.repository.js";
export {
  AchievementMetadataInputDto,
  AchievementSubjectMetadataInputDto,
  Obv3AlignmentInputDto,
  Obv3ResultDescriptionInputDto,
  Obv3ResultInputDto,
  isObv3Uri,
  isStrictHttpsUrl,
  validateObv3RichInputs,
} from "./dtos/credentials/obv3-rich.dto.js";
export {
  AttachEndorsementDto,
  CreateEndorsementDto,
  ListEndorsementsQueryDto,
} from "./dtos/endorsements/endorsement.dto.js";
export {
  OBV3_ANY_ENDORSEMENT_SCHEMA_URL,
  OBV3_ENDORSEMENT_SCHEMA_URL,
  validateEndorsementForVerifier,
  validateStrictEndorsementSchema,
} from "./providers/credentials/obv3-schema-validator.util.js";
export type {
  EndorsementSignRequest,
  SignedEndorsementEnvelope,
} from "./providers/credentials/credential-standard-provider.interface.js";
export {
  EndorsementsService,
  extractEndorsedTargetIdFromAttachment,
  filterAttachedEndorsementsForTarget,
  normalizeEndorsementTargetUri,
  parseAttachedEndorsementsJson,
} from "./domains/endorsements/endorsements.service.js";

// F028 — OB 3.0 Host / Wallet OAuth 2.0 REST API & W3C ecdsa-sd-2023 Selective Disclosure
export {
  LEARNER_EXTERNAL_CREDENTIAL_SELECT,
  LearnerExternalCredentialRepository,
  type LearnerExternalCredentialRecord,
} from "./database/repositories/learner-external-credential.repository.js";
export {
  OBV3_OAUTH_CLIENT_PUBLIC_SELECT,
  Obv3OAuthRepository,
  type Obv3OAuthAuthorizationCodeRecord,
  type Obv3OAuthClientAuthRecord,
  type Obv3OAuthClientPublicRecord,
  type Obv3OAuthTokenAuthRecord,
  type Obv3OAuthTokenRecord,
  type Obv3OAuthTokenWithClientRecord,
} from "./database/repositories/obv3-oauth.repository.js";
export {
  DeriveSelectiveDisclosureDto,
  ListObv3HostCredentialsQueryDto,
  Obv3AuthorizeDecisionDto,
  Obv3OAuthRevokeRequestDto,
  Obv3OAuthTokenRequestDto,
  RegisterObv3OAuthClientDto,
} from "./dtos/obv3-host/obv3-host.dto.js";
export {
  P256_COMPRESSED_PUBLIC_KEY_BYTES,
  P256_MULTICODEC_PREFIX,
  P256_MULTIKEY_HEADER_AND_KEY_BYTES,
  compressP256PublicKey,
  decodeP256PublicKeyMultibase,
  decodeP256PublicKeyMulticodecBytes,
  encodeP256PublicKeyMultibase,
  encodeP256PublicKeyMulticodecBytes,
  extractP256PublicMaterial,
  p256PublicKeyObjectFromJwk,
  p256PublicKeyObjectFromMultibase,
  parseP256PrivateKeyFromJwk,
  parseP256PrivateKeyFromPem,
} from "./providers/credentials/p256-multikey.util.js";
export {
  CORE_ECDSA_SD_MANDATORY_POINTERS,
  ECDSA_SD_BASE_PROOF_HEADER,
  ECDSA_SD_DERIVED_PROOF_HEADER,
  MAX_ECDSA_SD_PROOF_BYTES,
  MAX_ECDSA_SD_SELECTIVE_POINTERS,
  MAX_ECDSA_SD_SIGNATURES,
  SelectiveDisclosurePointerError,
  decodeEcdsaSdProofValue,
  deriveDocumentEcdsaSd2023,
  escapeJsonPointerSegment,
  isEcdsaSd2023BaseProof,
  isEcdsaSd2023DerivedProof,
  listDisclosablePointers,
  resolveEffectiveMandatoryPointers,
  selectPaths,
  signDocumentEcdsaSd2023Base,
  validateJsonPointerSyntax,
  verifyDocumentEcdsaRdfc2019,
  verifyDocumentEcdsaSd2023,
  type DecodedBaseProofValue,
  type DecodedDerivedProofValue,
  type EcdsaDataIntegrityProofObject,
  type JsonLdDocumentLoader,
  type SelectiveDisclosureVerificationMeta,
} from "./providers/credentials/data-integrity-ecdsa-sd.util.js";
export {
  OBV3_GET_CREDENTIALS_SCHEMA_URL,
  OBV3_SDD_SCHEMA_URL,
  validateEcdsaSdDerivedConformance,
  validateGetOpenBadgeCredentialsResponse,
  validateObv3Profile,
  validateServiceDescriptionDocument,
} from "./providers/credentials/obv3-schema-validator.util.js";
export type { DerivedSelectiveDisclosureResult } from "./providers/credentials/credential-standard-provider.interface.js";
export {
  Obv3OAuthProtocolException,
  type Obv3OAuthErrorCode,
} from "./domains/obv3-host/obv3-oauth.exception.js";
export { Obv3ApiException } from "./domains/obv3-host/obv3-api.exception.js";
export {
  OBV3_ACCESS_TOKEN_PREFIX,
  OBV3_AUTH_CODE_PREFIX,
  OBV3_CLIENT_ID_PREFIX,
  OBV3_CLIENT_SECRET_PREFIX,
  OBV3_REFRESH_TOKEN_PREFIX,
  Obv3OAuthService,
  type AuthenticatedObv3TokenContext,
} from "./domains/obv3-host/obv3-oauth.service.js";
export {
  Obv3HostApiService,
  normalizeObv3IdentityUri,
  validateLearnerDidValue,
} from "./domains/obv3-host/obv3-host-api.service.js";
export {
  DEFAULT_MCP_CURSOR_LIMIT,
  DEFAULT_V1_CURSOR_LIMIT,
  DEFAULT_V1_ROSTER_ROWS_CURSOR_LIMIT,
  MAX_CURSOR_LIMIT,
  buildDescendingKeysetWhere,
  finalizeKeysetPage,
  finalizeKeysetPageAsync,
  normalizeCursorLimit,
  parseKeysetCursorOrThrow,
  parseRowIndexCursorOrThrow,
} from "./common/cursor-pagination.util.js";
export { CursorQueryDto } from "./dtos/common/cursor-query.dto.js";
export {
  V1ListAchievementsQueryDto,
  V1ListAuditLogsQueryDto,
  V1ListBatchesQueryDto,
  V1ListCredentialsQueryDto,
  V1ListDesignsQueryDto,
  V1ListEndorsementsQueryDto,
  V1ListJobsQueryDto,
  V1ListRosterRowsQueryDto,
  V1ListWebhookDeliveriesQueryDto,
  V1ListWebhooksQueryDto,
} from "./dtos/b2b/v1-cursor-query.dtos.js";

// F036 — Day-1 Trust, Email Verification Soft-Gate, Domain-Verified Badges, Turnstile & Deliverability Spine
export {
  EMAIL_VERIFICATION_TOKEN_SAFE_SELECT,
  EmailVerificationTokenRepository,
  type EmailVerificationTokenRecord,
} from "./database/repositories/email-verification-token.repository.js";
export {
  EMAIL_SUPPRESSION_SELECT,
  EmailSuppressionRepository,
  extractEmailDomainPreview,
  hashSuppressedEmail,
  type EmailSuppressionRecord,
} from "./database/repositories/email-suppression.repository.js";
export {
  ORGANIZATION_DOMAIN_VERIFICATION_SELECT,
  type OrganizationDomainVerificationRecord,
  type OrganizationEmailRampState,
} from "./database/repositories/organization.repository.js";
export type { EmailVerificationEmailInput } from "./providers/mail/auth-mailer.port.js";
export {
  CAPTCHA_VERIFIER_PORT,
  CloudflareTurnstileProvider,
  EnvAwareCaptchaVerifier,
  NoopCaptchaProvider,
  assertCaptchaVerified,
  type CaptchaVerificationResult,
  type CaptchaVerifierPort,
  type TurnstileFetchFn,
} from "./providers/auth/captcha-verifier.port.js";
export {
  EmailVerificationGateService,
  type EmailVerificationActorUser,
} from "./domains/auth/email-verification-gate.service.js";
export { OrgDomainVerificationService } from "./domains/domains/org-domain-verification.service.js";
export {
  EmailVelocityRampExceededError,
  EmailVelocityRampService,
} from "./domains/mail/email-velocity-ramp.service.js";
export {
  MailWebhooksService,
  buildSnsCanonicalStringToSign,
  type MailWebhookResult,
} from "./domains/mail/mail-webhooks.service.js";
export { VerifyEmailDto } from "./dtos/auth/verify-email.dto.js";
export { InitOrgDomainVerificationDto } from "./dtos/domains/org-domain-verification.dto.js";

// F037 — PLG Activation Dashboard & Ephemeral /try Playground
export { PlaygroundPreviewDto } from "./dtos/playground/playground-preview.dto.js";
export {
  MAX_CONCURRENT_PLAYGROUND_RENDERS,
  PLAYGROUND_PREVIEW_MAX_WIDTH_PX,
  PLAYGROUND_WATERMARK_TEXT,
  PlaygroundService,
} from "./domains/playground/playground.service.js";
export { WorkspaceActivationService } from "./domains/workspaces/workspace-activation.service.js";

// F043 — Pre-Launch v1.0.0 Core Extensibility Seams & Snapshot Integrity
export { hasImplicitAllWorkspaceAccess } from "./domains/rbac/rbac.constants.js";
export type {
  EmailDeliveryContext,
  SendForOrganizationOptions,
} from "./providers/mail/email.service.js";
export {
  resolveEffectiveBranding,
  resolveEffectiveSearchEngineIndexing,
  type EffectiveBranding,
  type OrganizationBrandingSource,
  type WorkspaceBrandingOverrides,
} from "./domains/portal/effective-branding.util.js";
export {
  EMAIL_DELIVERY_DSAR_SELECT,
  EMAIL_DELIVERY_SELECT,
  EMAIL_DELIVERY_STATUS_RANK,
  EMAIL_DELIVERY_SUMMARY_SELECT,
  EmailDeliveryRepository,
  type EmailDeliveryDsarRecord,
  type EmailDeliveryRecord,
  type EmailDeliverySummaryRecord,
} from "./database/repositories/email-delivery.repository.js";
export { CloneAchievementDto, CloneDesignDto } from "./dtos/common/clone-resource.dto.js";
export {
  ISSUED_CREDENTIAL_ARTIFACT_SELECT,
  IssuedCredentialArtifactRepository,
  toIssuedCredentialArtifactDto,
  type IssuedCredentialArtifactRecord,
} from "./database/repositories/issued-credential-artifact.repository.js";
export {
  ACHIEVEMENT_DESIGN_ATTACHMENT_SELECT,
  AchievementDesignAttachmentRepository,
  type AchievementDesignAttachmentRecord,
} from "./database/repositories/achievement-design-attachment.repository.js";
