import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ServerModule } from "@credify/server";
import { HealthController } from "./health.controller.js";
import { AuthController } from "./api/auth/auth.controller.js";
import { OrganizationsController } from "./api/organizations/organizations.controller.js";
import { WorkspacesController } from "./api/workspaces/workspaces.controller.js";
import { JwtAuthGuard } from "./common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "./common/guards/org-context.guard.js";
import { OrgRolesGuard } from "./common/guards/org-roles.guard.js";
import { WorkspaceContextGuard } from "./common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "./common/guards/workspace-roles.guard.js";
import { AuthRateLimitGuard } from "./common/guards/auth-rate-limit.guard.js";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ServerModule,
  ],
  controllers: [
    HealthController,
    AuthController,
    OrganizationsController,
    WorkspacesController,
  ],
  providers: [
    JwtAuthGuard,
    OrgContextGuard,
    OrgRolesGuard,
    WorkspaceContextGuard,
    WorkspaceRolesGuard,
    AuthRateLimitGuard,
  ],
})
export class AppModule {}
