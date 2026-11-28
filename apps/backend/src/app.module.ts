import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ServerModule } from "@credify/server";
import { HealthController } from "./health.controller.js";
import { AuthController } from "./api/auth/auth.controller.js";
import { OrganizationsController } from "./api/organizations/organizations.controller.js";
import { WorkspacesController } from "./api/workspaces/workspaces.controller.js";
import { StorageController } from "./api/storage/storage.controller.js";
import { BillingController } from "./api/billing/billing.controller.js";
import { StripeWebhookController } from "./api/webhooks/stripe-webhook.controller.js";
import { DidController } from "./api/did/did.controller.js";
import { OrgKeysController } from "./api/keys/org-keys.controller.js";
import { StatusListsController } from "./api/status-lists/status-lists.controller.js";
import { PublicCredentialsController } from "./api/credentials/public-credentials.controller.js";
import { VerifyController } from "./api/verify/verify.controller.js";
import { CredentialsController } from "./api/credentials/credentials.controller.js";
import { TemplatesController } from "./api/templates/templates.controller.js";
import { JwtAuthGuard } from "./common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "./common/guards/org-context.guard.js";
import { OrgRolesGuard } from "./common/guards/org-roles.guard.js";
import { WorkspaceContextGuard } from "./common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "./common/guards/workspace-roles.guard.js";
import { AuthRateLimitGuard } from "./common/guards/auth-rate-limit.guard.js";
import { PlanGateGuard } from "./common/guards/plan-gate.guard.js";

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), ServerModule],
  controllers: [
    HealthController,
    AuthController,
    OrganizationsController,
    WorkspacesController,
    StorageController,
    BillingController,
    StripeWebhookController,
    DidController,
    OrgKeysController,
    StatusListsController,
    PublicCredentialsController,
    VerifyController,
    CredentialsController,
    TemplatesController,
  ],
  providers: [
    JwtAuthGuard,
    OrgContextGuard,
    OrgRolesGuard,
    WorkspaceContextGuard,
    WorkspaceRolesGuard,
    AuthRateLimitGuard,
    PlanGateGuard,
  ],
})
export class AppModule {}
