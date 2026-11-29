import { Controller, Get, Param, Req, UseGuards, UseInterceptors } from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { IssuanceBatchDto } from "@credify/helpers";
import { B2bCredentialsService } from "@credify/server";
import { GetOrgId, GetWorkspaceId } from "../../common/decorators/auth.decorators.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

@ApiTags("Batches")
@ApiBearerAuth()
@ApiHeader({ name: "Credify-Version", required: false })
@Controller("v1/batches")
@UseGuards(CombinedAuthGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1BatchesController {
  constructor(private readonly b2bCredentialsService: B2bCredentialsService) {}

  @Get(":id")
  @RequireScopes("credentials:read")
  @ApiOperation({ summary: "Inspect asynchronous batch issuance progress and failure summary" })
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuanceBatchDto> {
    return this.b2bCredentialsService.getBatch(orgId, workspaceId, id, req.apiKeyMode);
  }
}
