import { Global, Module } from "@nestjs/common";
import { DatabaseModule } from "./database/database.module.js";
import { RoleRepository } from "./database/repositories/role.repository.js";
import { UserRepository } from "./database/repositories/user.repository.js";
import { OAuthIdentityRepository } from "./database/repositories/oauth-identity.repository.js";
import { RefreshTokenRepository } from "./database/repositories/refresh-token.repository.js";
import { PasswordResetTokenRepository } from "./database/repositories/password-reset-token.repository.js";
import { OrganizationRepository } from "./database/repositories/organization.repository.js";
import { OrgMemberRepository } from "./database/repositories/org-member.repository.js";
import { OrgInviteRepository } from "./database/repositories/org-invite.repository.js";
import { WorkspaceRepository } from "./database/repositories/workspace.repository.js";
import { WorkspaceMemberRepository } from "./database/repositories/workspace-member.repository.js";
import { BillingWebhookEventRepository } from "./database/repositories/billing-webhook-event.repository.js";
import { OrganizationKeyRepository } from "./database/repositories/organization-key.repository.js";
import { StatusListRepository } from "./database/repositories/status-list.repository.js";
import { IssuedCredentialRepository } from "./database/repositories/issued-credential.repository.js";
import { CredentialTemplateRepository } from "./database/repositories/credential-template.repository.js";
import { ApiKeyRepository } from "./database/repositories/api-key.repository.js";
import { WebhookEndpointRepository } from "./database/repositories/webhook-endpoint.repository.js";
import { WebhookDeliveryRepository } from "./database/repositories/webhook-delivery.repository.js";
import { IssuanceBatchRepository } from "./database/repositories/issuance-batch.repository.js";
import { IdempotencyRecordRepository } from "./database/repositories/idempotency-record.repository.js";
import { LocalScryptProvider } from "./providers/auth/local-scrypt.provider.js";
import { GoogleOidcProvider } from "./providers/auth/google-oidc.provider.js";
import { GitHubOAuthProvider } from "./providers/auth/github-oauth.provider.js";
import { GenericOidcProvider } from "./providers/auth/generic-oidc.provider.js";
import { AuthProviderManager } from "./providers/auth/auth-provider.manager.js";
import { LocalAesGcmProvider } from "./providers/encryption/local-aes-gcm.provider.js";
import { AwsKmsProvider } from "./providers/encryption/aws-kms.provider.js";
import { EncryptionProviderManager } from "./providers/encryption/encryption-provider.manager.js";
import { EncryptionService } from "./providers/encryption/encryption.service.js";
import { LocalStorageProvider } from "./providers/storage/local-storage.provider.js";
import { S3StorageProvider } from "./providers/storage/s3-storage.provider.js";
import { StorageProviderManager } from "./providers/storage/storage-provider.manager.js";
import { StorageService } from "./providers/storage/storage.service.js";
import { AUTH_MAILER_PORT } from "./providers/mail/auth-mailer.port.js";
import { ConsoleEmailProvider } from "./providers/mail/console-email.provider.js";
import { NodemailerSmtpProvider } from "./providers/mail/nodemailer-smtp.provider.js";
import { ResendEmailProvider } from "./providers/mail/resend-email.provider.js";
import { AwsSesV2DkimProvider } from "./providers/mail/aws-sesv2-dkim.provider.js";
import { EmailProviderManager } from "./providers/mail/email-provider.manager.js";
import { EmailService } from "./providers/mail/email.service.js";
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
import { OrgInvitesService } from "./domains/organizations/org-invites.service.js";
import { OrganizationsService } from "./domains/organizations/organizations.service.js";
import { WorkspacesService } from "./domains/workspaces/workspaces.service.js";
import { AuthService } from "./domains/auth/auth.service.js";
import { DidService } from "./domains/keys/did.service.js";
import { KEY_LIFECYCLE_PORT } from "./domains/keys/key-lifecycle.port.js";
import { SigningKeyService } from "./domains/keys/signing-key.service.js";
import { CREDENTIAL_ASSET_LIFECYCLE_PORT } from "./domains/credentials/credential-asset-lifecycle.port.js";
import { StatusListService } from "./domains/credentials/status-list.service.js";
import { CredentialsService } from "./domains/credentials/credentials.service.js";
import { SsrfSafeHttpClient } from "./domains/verifier/ssrf-safe-http.client.js";
import { VerifierService } from "./domains/verifier/verifier.service.js";
import { FontRegistryService } from "./rendering/font-registry.service.js";
import { SvgTemplateImporter } from "./rendering/svg-template-importer.js";
import { CredentialBakingService } from "./rendering/credential-baking.service.js";
import { CredentialRenderService } from "./rendering/credential-render.service.js";
import { CredentialArtifactService } from "./rendering/credential-artifact.service.js";
import { TemplatesService } from "./domains/templates/templates.service.js";
import { ApiKeysService } from "./domains/b2b/api-keys.service.js";
import { WebhooksService } from "./domains/b2b/webhooks.service.js";
import { IdempotencyService } from "./domains/b2b/idempotency.service.js";
import { B2bCredentialsService } from "./domains/b2b/b2b-credentials.service.js";
import { TemporalCredentialAssetLifecycleAdapter } from "./domains/b2b/temporal-credential-asset-lifecycle.adapter.js";
import { TemporalClientModule } from "./temporal/temporal-client.module.js";

const REPOSITORIES = [
  RoleRepository,
  UserRepository,
  OAuthIdentityRepository,
  RefreshTokenRepository,
  PasswordResetTokenRepository,
  OrganizationRepository,
  OrgMemberRepository,
  OrgInviteRepository,
  WorkspaceRepository,
  WorkspaceMemberRepository,
  BillingWebhookEventRepository,
  OrganizationKeyRepository,
  StatusListRepository,
  IssuedCredentialRepository,
  CredentialTemplateRepository,
  ApiKeyRepository,
  WebhookEndpointRepository,
  WebhookDeliveryRepository,
  IssuanceBatchRepository,
  IdempotencyRecordRepository,
];

const PROVIDERS = [
  LocalScryptProvider,
  GoogleOidcProvider,
  GitHubOAuthProvider,
  GenericOidcProvider,
  AuthProviderManager,
  LocalAesGcmProvider,
  AwsKmsProvider,
  EncryptionProviderManager,
  EncryptionService,
  LocalStorageProvider,
  S3StorageProvider,
  StorageProviderManager,
  StorageService,
  ConsoleEmailProvider,
  NodemailerSmtpProvider,
  ResendEmailProvider,
  AwsSesV2DkimProvider,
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
  SvgTemplateImporter,
  CredentialBakingService,
  {
    provide: BAKED_CREDENTIAL_EXTRACTOR_PORT,
    useExisting: CredentialBakingService,
  },
  CredentialRenderService,
];

const SERVICES = [
  RolesService,
  JwtTokenService,
  RateLimiterService,
  BillingService,
  OrgInvitesService,
  OrganizationsService,
  WorkspacesService,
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
  CredentialsService,
  VerifierService,
  CredentialArtifactService,
  TemplatesService,
  B2bCredentialsService,
];

@Global()
@Module({
  imports: [DatabaseModule, TemporalClientModule],
  providers: [...REPOSITORIES, ...PROVIDERS, ...SERVICES],
  exports: [DatabaseModule, TemporalClientModule, ...REPOSITORIES, ...PROVIDERS, ...SERVICES],
})
export class ServerModule {}
