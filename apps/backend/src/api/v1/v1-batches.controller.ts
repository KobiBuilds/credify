import { Controller, Get, Param, Query, Req, UseGuards, UseInterceptors } from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { IssuanceBatchDto, PaginatedBatchesDto } from "@credify/helpers";
import { B2bCredentialsService, ListBatchesQueryDto } from "@credify/server";
import { GetOrgId, GetWorkspaceId } from "../../common/decorators/auth.decorators.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

@ApiTags("Batches")
@ApiBearerAuth()
@ApiHeader({ name: "Credify-Version", required: false })
@Controller("v1/batches")
@UseGuards(CombinedAuthGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1BatchesController {
  constructor(private readonly b2bCredentialsService: B2bCredentialsService) {}

  @Get()
  @RequireScopes("credentials:read")
  @ApiOperation({ summary: "List workspace issuance batches paginated newest-first" })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: ListBatchesQueryDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<PaginatedBatchesDto> {
    return this.b2bCredentialsService.listBatches(orgId, workspaceId, query, req.apiKeyMode);
  }

  @Get(":id")
  @RequireScopes("credentials:read")
  @ApiOperation({ summary: "Inspect asynchronous batch issuance progress and failure summary" })
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("bat")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuanceBatchDto> {
    return this.b2bCredentialsService.getBatch(orgId, workspaceId, id, req.apiKeyMode);
  }
}
