import { Global, Module } from "@nestjs/common";
import { RedisClientService } from "./common/redis-client.service.js";
import { DatabaseModule } from "./database/database.module.js";
import { AsyncJobRepository } from "./database/repositories/async-job.repository.js";
import { AsyncJobsService } from "./domains/jobs/async-jobs.service.js";
import { MaintenanceCleanupService } from "./domains/maintenance/maintenance-cleanup.service.js";
import { QaSeedService } from "./domains/maintenance/qa-seed.service.js";
import { MetricsService } from "./observability/metrics.service.js";
import { RoleRepository } from "./database/repositories/role.repository.js";
import { UserRepository } from "./database/repositories/user.repository.js";
import { OAuthIdentityRepository } from "./database/repositories/oauth-identity.repository.js";
import { RefreshTokenRepository } from "./database/repositories/refresh-token.repository.js";
import { PasswordResetTokenRepository } from "./database/repositories/password-reset-token.repository.js";
import { EmailVerificationTokenRepository } from "./database/repositories/email-verification-token.repository.js";
import { EmailSuppressionRepository } from "./database/repositories/email-suppression.repository.js";
import {
  CAPTCHA_VERIFIER_PORT,
  CloudflareTurnstileProvider,
  EnvAwareCaptchaVerifier,
  NoopCaptchaProvider,
} from "./providers/auth/captcha-verifier.port.js";
import { EmailVerificationGateService } from "./domains/auth/email-verification-gate.service.js";
import { OrgDomainVerificationService } from "./domains/domains/org-domain-verification.service.js";
import { EmailVelocityRampService } from "./domains/mail/email-velocity-ramp.service.js";
import { MailWebhooksService } from "./domains/mail/mail-webhooks.service.js";
import { OrganizationRepository } from "./database/repositories/organization.repository.js";
import { OrgMemberRepository } from "./database/repositories/org-member.repository.js";
import { OrgInviteRepository } from "./database/repositories/org-invite.repository.js";
import { WorkspaceRepository } from "./database/repositories/workspace.repository.js";
import { WorkspaceMemberRepository } from "./database/repositories/workspace-member.repository.js";
import { BillingWebhookEventRepository } from "./database/repositories/billing-webhook-event.repository.js";
import { OrganizationKeyRepository } from "./database/repositories/organization-key.repository.js";
import { StatusListRepository } from "./database/repositories/status-list.repository.js";
import { IssuedCredentialRepository } from "./database/repositories/issued-credential.repository.js";
import { IssuedCredentialArtifactRepository } from "./database/repositories/issued-credential-artifact.repository.js";
import { IssuedEndorsementRepository } from "./database/repositories/issued-endorsement.repository.js";
import { DesignTemplateRepository } from "./database/repositories/design-template.repository.js";
import { AchievementRepository } from "./database/repositories/achievement.repository.js";
import { AchievementDesignAttachmentRepository } from "./database/repositories/achievement-design-attachment.repository.js";
import { ApiKeyRepository } from "./database/repositories/api-key.repository.js";
import { WebhookEndpointRepository } from "./database/repositories/webhook-endpoint.repository.js";
import { WebhookDeliveryRepository } from "./database/repositories/webhook-delivery.repository.js";
import { IssuanceBatchRepository } from "./database/repositories/issuance-batch.repository.js";
import { IdempotencyRecordRepository } from "./database/repositories/idempotency-record.repository.js";
import { CustomDomainRepository } from "./database/repositories/custom-domain.repository.js";
import { OrgEmailConfigRepository } from "./database/repositories/org-email-config.repository.js";
import { EmailDeliveryRepository } from "./database/repositories/email-delivery.repository.js";
import { LocalScryptProvider } from "./providers/auth/local-scrypt.provider.js";
import { GoogleOidcProvider } from "./providers/auth/google-oidc.provider.js";
import { GitHubOAuthProvider } from "./providers/auth/github-oauth.provider.js";
import { GenericOidcProvider } from "./providers/auth/generic-oidc.provider.js";
import { AuthProviderManager } from "./providers/auth/auth-provider.manager.js";
import { LocalAesGcmProvider } from "./providers/encryption/local-aes-gcm.provider.js";
import { AwsKmsProvider } from "./providers/encryption/aws-kms.provider.js";
import { GcpKmsProvider } from "./providers/encryption/gcp-kms.provider.js";
import { EncryptionProviderManager } from "./providers/encryption/encryption-provider.manager.js";
import { EncryptionService } from "./providers/encryption/encryption.service.js";
import { LocalStorageProvider } from "./providers/storage/local-storage.provider.js";
import { S3StorageProvider } from "./providers/storage/s3-storage.provider.js";
import { GcsStorageProvider } from "./providers/storage/gcs-storage.provider.js";
import { StorageProviderManager } from "./providers/storage/storage-provider.manager.js";
import { StorageService } from "./providers/storage/storage.service.js";
import { OrgStorageAccountingService } from "./providers/storage/org-storage-accounting.service.js";
import { AUTH_MAILER_PORT } from "./providers/mail/auth-mailer.port.js";
import { ConsoleEmailProvider } from "./providers/mail/console-email.provider.js";
import { NodemailerSmtpProvider } from "./providers/mail/nodemailer-smtp.provider.js";
import { ResendEmailProvider } from "./providers/mail/resend-email.provider.js";
import { AwsSesV2DkimProvider } from "./providers/mail/aws-sesv2-dkim.provider.js";
import { EMAIL_IDENTITY_PROVIDER } from "./providers/mail/email-identity-provider.interface.js";
import { AwsSesV2IdentityProvider } from "./providers/mail/aws-sesv2-identity.provider.js";
import { EmailProviderManager } from "./providers/mail/email-provider.manager.js";
import { EmailService } from "./providers/mail/email.service.js";
import { DNS_LOOKUP_PORT, NodeDnsLookupAdapter } from "./providers/domains/dns-lookup.port.js";
import { CaddyOnDemandProvider } from "./providers/domains/caddy-on-demand.provider.js";
import {
  CLOUDFLARE_API_CLIENT_PORT,
  CloudflareSaasProvider,
  FetchCloudflareApiClient,
} from "./providers/domains/cloudflare-saas.provider.js";
import { DomainProviderManager } from "./providers/domains/domain-provider.manager.js";
import { UnlimitedSelfHostProvider } from "./providers/billing/unlimited-selfhost.provider.js";
import { StripeMeteredProvider } from "./providers/billing/stripe-metered.provider.js";
import { BillingProviderManager } from "./providers/billing/billing-provider.manager.js";
import { BAKED_CREDENTIAL_EXTRACTOR_PORT } from "./providers/credentials/baked-credential-extractor.port.js";
import { OpenBadgesV3Provider } from "./providers/credentials/open-badges-v3.provider.js";
import { CredentialStandardManager } from "./providers/credentials/credential-standard.manager.js";
import { RolesService } from "./domains/rbac/roles.service.js";
import { JwtTokenService } from "./domains/auth/jwt.service.js";
import { RateLimiterService } from "./domains/auth/rate-limiter.service.js";
import { BillingService } from "./domains/billing/billing.service.js";
import {
  BILLING_EMAIL_PORT,
  BILLING_STORAGE_QUOTA_PORT,
} from "./domains/billing/billing.tokens.js";
import { OrgInvitesService } from "./domains/organizations/org-invites.service.js";
import { OrganizationsService } from "./domains/organizations/organizations.service.js";
import { WorkspacesService } from "./domains/workspaces/workspaces.service.js";
import { AuthService } from "./domains/auth/auth.service.js";
import { DOMAIN_RESOLVER_PORT } from "./domains/keys/domain-resolver.port.js";
import { DidService } from "./domains/keys/did.service.js";
import { KEY_LIFECYCLE_PORT } from "./domains/keys/key-lifecycle.port.js";
import { SigningKeyService } from "./domains/keys/signing-key.service.js";
import { CREDENTIAL_ASSET_LIFECYCLE_PORT } from "./domains/credentials/credential-asset-lifecycle.port.js";
import { StatusListService } from "./domains/credentials/status-list.service.js";
import { CredentialsService } from "./domains/credentials/credentials.service.js";
import { EndorsementsService } from "./domains/endorsements/endorsements.service.js";
import { SsrfSafeHttpClient } from "./domains/verifier/ssrf-safe-http.client.js";
import { VerificationKeyResolverService } from "./domains/verifier/verification-key-resolver.service.js";
import { VerifierService } from "./domains/verifier/verifier.service.js";
import { FontRegistryService } from "./rendering/font-registry.service.js";
import { StarterAssetService } from "./rendering/starter-asset.service.js";
import { SvgTemplateImporter } from "./rendering/svg-template-importer.js";
import { CredentialBakingService } from "./rendering/credential-baking.service.js";
import { CredentialRenderService } from "./rendering/credential-render.service.js";
import { CredentialArtifactService } from "./rendering/credential-artifact.service.js";
import { DesignsService } from "./domains/designs/designs.service.js";
import { AchievementsService } from "./domains/achievements/achievements.service.js";
import { ApiKeysService } from "./domains/b2b/api-keys.service.js";
import { WebhooksService } from "./domains/b2b/webhooks.service.js";
import { IdempotencyService } from "./domains/b2b/idempotency.service.js";
import { B2bCredentialsService } from "./domains/b2b/b2b-credentials.service.js";
import { TemporalCredentialAssetLifecycleAdapter } from "./domains/b2b/temporal-credential-asset-lifecycle.adapter.js";
import { DomainsResolverAdapter } from "./domains/domains/domains-resolver.adapter.js";
import { DomainsService } from "./domains/domains/domains.service.js";
import { OrgEmailService } from "./domains/domains/org-email.service.js";
import { RosterPreflightRepository } from "./database/repositories/roster-preflight.repository.js";
import { RosterPreflightService } from "./domains/rosters/roster-preflight.service.js";
import { LinkedInDeepLinkProvider } from "./providers/wallets/linkedin-deeplink.provider.js";
import { ApplePassKitProvider } from "./providers/wallets/apple-passkit.provider.js";
import { GoogleWalletProvider } from "./providers/wallets/google-wallet.provider.js";
import { WalletProviderManager } from "./providers/wallets/wallet-provider.manager.js";
import { AppleWalletRegistrationRepository } from "./database/repositories/apple-wallet-registration.repository.js";
import { PortalUrlService } from "./domains/portal/portal-url.service.js";
import { PublicPortalService } from "./domains/portal/public-portal.service.js";
import { WalletPassService } from "./domains/portal/wallet-pass.service.js";
import { AnalyticsRepository } from "./database/repositories/analytics.repository.js";
import { LearnerProfileRepository } from "./database/repositories/learner-profile.repository.js";
import { LearnerMagicLinkRepository } from "./database/repositories/learner-magic-link.repository.js";
import { LearnerVisibilityRepository } from "./database/repositories/learner-visibility.repository.js";
import { LearnerExternalCredentialRepository } from "./database/repositories/learner-external-credential.repository.js";
import { Obv3OAuthRepository } from "./database/repositories/obv3-oauth.repository.js";
import { AnalyticsService } from "./domains/analytics/analytics.service.js";
import { LearnerJwtService } from "./domains/backpack/learner-jwt.service.js";
import { LearnerBackpackService } from "./domains/backpack/learner-backpack.service.js";
import { Obv3OAuthService } from "./domains/obv3-host/obv3-oauth.service.js";
import { Obv3HostApiService } from "./domains/obv3-host/obv3-host-api.service.js";
import { McpOAuthRepository } from "./database/repositories/mcp-oauth.repository.js";
import { McpSessionService } from "./domains/mcp/mcp-session.service.js";
import { McpOAuthService } from "./domains/mcp/mcp-oauth.service.js";
import { McpServerService } from "./domains/mcp/mcp-server.service.js";
import { LmsRepository } from "./database/repositories/lms.repository.js";
import { Lti13Provider } from "./providers/lms/lti13.provider.js";
import { LmsProviderManager } from "./providers/lms/lms-provider.manager.js";
import { LmsConnectorService } from "./domains/lms/lms-connector.service.js";
import { TemporalClientModule } from "./temporal/temporal-client.module.js";
import { SystemMetaRepository } from "./database/repositories/system-meta.repository.js";
import { AuditLogRepository } from "./database/repositories/audit-log.repository.js";
import { DataSubjectRequestRepository } from "./database/repositories/data-subject-request.repository.js";
import { HealthProbeService } from "./domains/health/health-probe.service.js";
import { RuntimeFlagsService } from "./domains/runtime/runtime-flags.service.js";
import { AuditLogService } from "./domains/governance/audit-log.service.js";
import { PrivacyDsarService } from "./domains/governance/privacy-dsar.service.js";
import { PlaygroundService } from "./domains/playground/playground.service.js";
import { WorkspaceActivationService } from "./domains/workspaces/workspace-activation.service.js";
import { ASYNC_JOBS_SERVICE } from "./domains/jobs/async-jobs.tokens.js";

const REPOSITORIES = [
  SystemMetaRepository,
  RoleRepository,
  UserRepository,
  OAuthIdentityRepository,
  RefreshTokenRepository,
  PasswordResetTokenRepository,
  EmailVerificationTokenRepository,
  EmailSuppressionRepository,
  EmailDeliveryRepository,
  OrganizationRepository,
  OrgMemberRepository,
  OrgInviteRepository,
  WorkspaceRepository,
  WorkspaceMemberRepository,
  BillingWebhookEventRepository,
  OrganizationKeyRepository,
  StatusListRepository,
  IssuedCredentialRepository,
  IssuedCredentialArtifactRepository,
  IssuedEndorsementRepository,
  DesignTemplateRepository,
  AchievementRepository,
  AchievementDesignAttachmentRepository,
  ApiKeyRepository,
  WebhookEndpointRepository,
  WebhookDeliveryRepository,
  IssuanceBatchRepository,
  IdempotencyRecordRepository,
  CustomDomainRepository,
  OrgEmailConfigRepository,
  RosterPreflightRepository,
  AnalyticsRepository,
  LearnerProfileRepository,
  LearnerMagicLinkRepository,
  LearnerVisibilityRepository,
  LearnerExternalCredentialRepository,
  Obv3OAuthRepository,
  McpOAuthRepository,
  LmsRepository,
  AppleWalletRegistrationRepository,
  AsyncJobRepository,
  AuditLogRepository,
  DataSubjectRequestRepository,
];

const PROVIDERS = [
  NodeDnsLookupAdapter,
  {
    provide: DNS_LOOKUP_PORT,
    useExisting: NodeDnsLookupAdapter,
  },
  FetchCloudflareApiClient,
  {
    provide: CLOUDFLARE_API_CLIENT_PORT,
    useExisting: FetchCloudflareApiClient,
  },
  CaddyOnDemandProvider,
  CloudflareSaasProvider,
  DomainProviderManager,
  LocalScryptProvider,
  GoogleOidcProvider,
  GitHubOAuthProvider,
  GenericOidcProvider,
  AuthProviderManager,
  NoopCaptchaProvider,
  CloudflareTurnstileProvider,
  EnvAwareCaptchaVerifier,
  {
    provide: CAPTCHA_VERIFIER_PORT,
    useExisting: EnvAwareCaptchaVerifier,
  },
  LocalAesGcmProvider,
  AwsKmsProvider,
  GcpKmsProvider,
  EncryptionProviderManager,
  EncryptionService,
  LocalStorageProvider,
  S3StorageProvider,
  GcsStorageProvider,
  StorageProviderManager,
  StorageService,
  ConsoleEmailProvider,
  NodemailerSmtpProvider,
  ResendEmailProvider,
  AwsSesV2DkimProvider,
  AwsSesV2IdentityProvider,
  {
    provide: EMAIL_IDENTITY_PROVIDER,
    useExisting: AwsSesV2IdentityProvider,
  },
  EmailProviderManager,
  EmailService,
  {
    provide: AUTH_MAILER_PORT,
    useExisting: EmailService,
  },
  UnlimitedSelfHostProvider,
  StripeMeteredProvider,
  BillingProviderManager,
  OpenBadgesV3Provider,
  CredentialStandardManager,
  SsrfSafeHttpClient,
  FontRegistryService,
  StarterAssetService,
  SvgTemplateImporter,
  CredentialBakingService,
  {
    provide: BAKED_CREDENTIAL_EXTRACTOR_PORT,
    useExisting: CredentialBakingService,
  },
  CredentialRenderService,
  LinkedInDeepLinkProvider,
  ApplePassKitProvider,
  GoogleWalletProvider,
  WalletProviderManager,
  Lti13Provider,
  LmsProviderManager,
];

const SERVICES = [
  RedisClientService,
  MetricsService,
  AsyncJobsService,
  {
    provide: ASYNC_JOBS_SERVICE,
    useExisting: AsyncJobsService,
  },
  MaintenanceCleanupService,
  QaSeedService,
  RolesService,
  JwtTokenService,
  LearnerJwtService,
  RateLimiterService,
  HealthProbeService,
  RuntimeFlagsService,
  BillingService,
  {
    provide: BILLING_EMAIL_PORT,
    useExisting: BillingService,
  },
  {
    provide: BILLING_STORAGE_QUOTA_PORT,
    useExisting: BillingService,
  },
  OrgStorageAccountingService,
  DomainsResolverAdapter,
  {
    provide: DOMAIN_RESOLVER_PORT,
    useExisting: DomainsResolverAdapter,
  },
  DomainsService,
  OrgDomainVerificationService,
  OrgEmailService,
  EmailVelocityRampService,
  MailWebhooksService,
  OrgInvitesService,
  OrganizationsService,
  WorkspacesService,
  EmailVerificationGateService,
  AuthService,
  DidService,
  SigningKeyService,
  StatusListService,
  {
    provide: KEY_LIFECYCLE_PORT,
    useExisting: StatusListService,
  },
  ApiKeysService,
  WebhooksService,
  IdempotencyService,
  TemporalCredentialAssetLifecycleAdapter,
  {
    provide: CREDENTIAL_ASSET_LIFECYCLE_PORT,
    useExisting: TemporalCredentialAssetLifecycleAdapter,
  },
  PortalUrlService,
  CredentialsService,
  VerificationKeyResolverService,
  VerifierService,
  EndorsementsService,
  PublicPortalService,
  WalletPassService,
  AnalyticsService,
  Obv3OAuthService,
  Obv3HostApiService,
  LearnerBackpackService,
  CredentialArtifactService,
  DesignsService,
  AchievementsService,
  B2bCredentialsService,
  RosterPreflightService,
  McpSessionService,
  McpOAuthService,
  McpServerService,
  LmsConnectorService,
  AuditLogService,
  PrivacyDsarService,
  PlaygroundService,
  WorkspaceActivationService,
];

@Global()
@Module({
  imports: [DatabaseModule, TemporalClientModule],
  providers: [...REPOSITORIES, ...PROVIDERS, ...SERVICES],
  exports: [DatabaseModule, TemporalClientModule, ...REPOSITORIES, ...PROVIDERS, ...SERVICES],
})
export class ServerModule {}
