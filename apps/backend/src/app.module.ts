import path from "node:path";
import { fileURLToPath } from "node:url";
import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { ConfigModule } from "@nestjs/config";
import { ServerModule } from "@credify/server";
import { ApiRootController } from "./api-root.controller.js";
import { HealthController } from "./health.controller.js";
import { SystemFlagsController } from "./api/system/system-flags.controller.js";
import { AuthController } from "./api/auth/auth.controller.js";
import { PublicAvatarsController } from "./api/auth/public-avatars.controller.js";
import { OrganizationsController } from "./api/organizations/organizations.controller.js";
import { PublicOrganizationsController } from "./api/organizations/public-organizations.controller.js";
import { WorkspacesController } from "./api/workspaces/workspaces.controller.js";
import { StorageController } from "./api/storage/storage.controller.js";
import { BillingController } from "./api/billing/billing.controller.js";
import { StripeWebhookController } from "./api/webhooks/stripe-webhook.controller.js";
import { MailWebhooksController } from "./api/webhooks/mail-webhooks.controller.js";
import { DidController } from "./api/did/did.controller.js";
import { OrgKeysController } from "./api/keys/org-keys.controller.js";
import { StatusListsController } from "./api/status-lists/status-lists.controller.js";
import { AchievementsController } from "./api/achievements/achievements.controller.js";
import { PublicAchievementsController } from "./api/achievements/public-achievements.controller.js";
import { DesignsController } from "./api/designs/designs.controller.js";
import { PublicDesignsController } from "./api/designs/public-designs.controller.js";
import { PublicCredentialsController } from "./api/credentials/public-credentials.controller.js";
import { EndorsementsController } from "./api/endorsements/endorsements.controller.js";
import { PublicEndorsementsController } from "./api/endorsements/public-endorsements.controller.js";
import { VerifyController } from "./api/verify/verify.controller.js";
import { CredentialsController } from "./api/credentials/credentials.controller.js";
import { BatchesController } from "./api/batches/batches.controller.js";
import { RostersController } from "./api/rosters/rosters.controller.js";
import { ApiKeysController } from "./api/api-keys/api-keys.controller.js";
import { WebhooksController } from "./api/webhooks/webhooks.controller.js";
import { JobsController } from "./api/jobs/jobs.controller.js";
import { AuditLogsController } from "./api/governance/audit-logs.controller.js";
import { PrivacyDsarController } from "./api/governance/privacy-dsar.controller.js";
import { V1AchievementsController } from "./api/v1/v1-achievements.controller.js";
import { V1AuditLogsController } from "./api/v1/v1-audit-logs.controller.js";
import { V1CredentialsController } from "./api/v1/v1-credentials.controller.js";
import { V1DesignsController } from "./api/v1/v1-designs.controller.js";
import { V1EndorsementsController } from "./api/v1/v1-endorsements.controller.js";
import { V1BatchesController } from "./api/v1/v1-batches.controller.js";
import { V1JobsController } from "./api/v1/v1-jobs.controller.js";
import { V1WebhooksController } from "./api/v1/v1-webhooks.controller.js";
import { V1OpenApiController } from "./api/v1/v1-openapi.controller.js";
import { V1RostersController } from "./api/v1/v1-rosters.controller.js";
import { DomainsController } from "./api/domains/domains.controller.js";
import { OrgDomainVerificationController } from "./api/domains/org-domain-verification.controller.js";
import { CaddyAskController } from "./api/domains/caddy-ask.controller.js";
import { OrgEmailController } from "./api/domains/org-email.controller.js";
import { PublicPortalController } from "./api/portal/public-portal.controller.js";
import { PublicPlaygroundController } from "./api/playground/public-playground.controller.js";
import { PublicAnalyticsController } from "./api/analytics/public-analytics.controller.js";
import { AnalyticsController } from "./api/analytics/analytics.controller.js";
import { LearnerBackpackController } from "./api/backpack/learner-backpack.controller.js";
import { PublicBackpackController } from "./api/backpack/public-backpack.controller.js";
import { McpWellKnownController } from "./api/mcp/mcp-well-known.controller.js";
import { McpOAuthController } from "./api/mcp/mcp-oauth.controller.js";
import { McpGrantsController } from "./api/mcp/mcp-grants.controller.js";
import { McpTransportController } from "./api/mcp/mcp-transport.controller.js";
import { LtiWellKnownController } from "./api/lti/lti-well-known.controller.js";
import { LtiController } from "./api/lti/lti.controller.js";
import { LmsWebhooksController } from "./api/lms/lms-webhooks.controller.js";
import { LmsIntegrationsController } from "./api/lms/lms-integrations.controller.js";
import { ObservabilityExceptionFilter } from "./common/filters/observability-exception.filter.js";
import { JwtAuthGuard } from "./common/guards/jwt-auth.guard.js";
import { LearnerJwtGuard } from "./common/guards/learner-jwt.guard.js";
import { OrgContextGuard } from "./common/guards/org-context.guard.js";
import { OrgRolesGuard } from "./common/guards/org-roles.guard.js";
import { WorkspaceContextGuard } from "./common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "./common/guards/workspace-roles.guard.js";
import { AuthRateLimitGuard } from "./common/guards/auth-rate-limit.guard.js";
import { OrgRateLimitGuard } from "./common/guards/org-rate-limit.guard.js";
import { MaintenanceModeGuard } from "./common/guards/maintenance-mode.guard.js";
import { PlanGateGuard } from "./common/guards/plan-gate.guard.js";
import { CombinedAuthGuard } from "./common/guards/combined-auth.guard.js";
import { ScopesGuard } from "./common/guards/scopes.guard.js";
import { IdempotencyGuard } from "./common/guards/idempotency.guard.js";
import { McpAuthGuard } from "./common/guards/mcp-auth.guard.js";
import { McpOriginGuard } from "./common/guards/mcp-origin.guard.js";
import { IdempotencyInterceptor } from "./common/interceptors/idempotency.interceptor.js";
import { CredifyVersionInterceptor } from "./common/interceptors/credify-version.interceptor.js";
import { PublicWalletController } from "./api/wallet/public-wallet.controller.js";
import { ApplePassWebServiceController } from "./api/wallet/apple-pass-web-service.controller.js";
import { Obv3HostApiController } from "./api/obv3-host/obv3-host-api.controller.js";
import { Obv3OAuthController } from "./api/obv3-host/obv3-oauth.controller.js";
import { Obv3OAuthGuard } from "./api/obv3-host/obv3-oauth.guard.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENV_FILE_PATHS = [
  ...new Set([path.resolve(process.cwd(), ".env"), path.resolve(__dirname, "../../../.env")]),
];

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: ENV_FILE_PATHS }), ServerModule],
  controllers: [
    ApiRootController,
    HealthController,
    SystemFlagsController,
    AuthController,
    PublicAvatarsController,
    OrganizationsController,
    PublicOrganizationsController,
    WorkspacesController,
    StorageController,
    BillingController,
    StripeWebhookController,
    MailWebhooksController,
    DidController,
    OrgKeysController,
    StatusListsController,
    AchievementsController,
    PublicAchievementsController,
    DesignsController,
    PublicDesignsController,
    PublicCredentialsController,
    PublicEndorsementsController,
    PublicPortalController,
    PublicPlaygroundController,
    PublicWalletController,
    ApplePassWebServiceController,
    PublicAnalyticsController,
    AnalyticsController,
    LearnerBackpackController,
    PublicBackpackController,
    Obv3HostApiController,
    Obv3OAuthController,
    McpWellKnownController,
    McpOAuthController,
    McpGrantsController,
    McpTransportController,
    LtiWellKnownController,
    LtiController,
    LmsWebhooksController,
    LmsIntegrationsController,
    VerifyController,
    CredentialsController,
    BatchesController,
    RostersController,
    EndorsementsController,
    ApiKeysController,
    WebhooksController,
    JobsController,
    AuditLogsController,
    PrivacyDsarController,
    V1AchievementsController,
    V1AuditLogsController,
    V1CredentialsController,
    V1DesignsController,
    V1EndorsementsController,
    V1BatchesController,
    V1JobsController,
    V1WebhooksController,
    V1OpenApiController,
    V1RostersController,
    DomainsController,
    OrgDomainVerificationController,
    CaddyAskController,
    OrgEmailController,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: ObservabilityExceptionFilter,
    },
    {
      provide: APP_GUARD,
      useClass: MaintenanceModeGuard,
    },
    JwtAuthGuard,
    LearnerJwtGuard,
    OrgContextGuard,
    OrgRolesGuard,
    WorkspaceContextGuard,
    WorkspaceRolesGuard,
    AuthRateLimitGuard,
    OrgRateLimitGuard,
    PlanGateGuard,
    CombinedAuthGuard,
    ScopesGuard,
    IdempotencyGuard,
    McpAuthGuard,
    McpOriginGuard,
    Obv3OAuthGuard,
    IdempotencyInterceptor,
    CredifyVersionInterceptor,
  ],
})
export class AppModule {}
