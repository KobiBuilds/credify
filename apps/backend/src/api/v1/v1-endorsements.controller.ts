import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import type { CursorPaginatedResponseDto, IssuedEndorsementDto } from "@credify/helpers";
import {
  CreateEndorsementDto,
  EndorsementsService,
  RevokeCredentialDto,
  V1ListEndorsementsQueryDto,
} from "@credify/server";
import { GetOrgId, GetWorkspaceId } from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { IdempotencyGuard } from "../../common/guards/idempotency.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";
import { setNextPageLinkHeader } from "../../common/utils/cursor-link-header.util.js";

function isTestEndorsementRequest(req: AuthenticatedRequest): boolean {
  if (req.apiKeyMode === "TEST") {
    return true;
  }
  const body = req.body as Record<string, unknown> | undefined;
  return req.authKind === "jwt" && body?.["isTest"] === true;
}

@ApiTags("Endorsements")
@ApiBearerAuth()
@ApiHeader({
  name: "Credify-Version",
  required: false,
  description: "Pinned Credify B2B API version (default: 2027-01-01).",
})
@Controller("v1/endorsements")
@UseInterceptors(CredifyVersionInterceptor)
export class V1EndorsementsController {
  constructor(private readonly endorsementsService: EndorsementsService) {}

  @Get()
  @UseGuards(CombinedAuthGuard, ScopesGuard)
  @RequireScopes("credentials:read")
  @ApiOperation({
    summary: "List issued OB 3.0 EndorsementCredentials in the workspace with cursor pagination",
  })
  @ApiQuery({ name: "isTest", required: false, enum: ["true", "false"] })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: V1ListEndorsementsQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CursorPaginatedResponseDto<IssuedEndorsementDto>> {
    const page = await this.endorsementsService.listEndorsementsCursor(
      orgId,
      workspaceId,
      query,
      req.apiKeyMode,
    );
    setNextPageLinkHeader(
      res,
      "/endorsements",
      {
        limit: query.limit,
        status: query.status,
        isTest: query.isTest,
        q: query.q,
      },
      page.nextCursor,
    );
    return page;
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CombinedAuthGuard, ScopesGuard, IdempotencyGuard, PlanGateGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("credentials:write")
  @RequiresPlanLimit("credentials", () => 1, (req) => isTestEndorsementRequest(req))
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  @ApiOperation({ summary: "Issue a signed OB 3.0 EndorsementCredential" })
  async issue(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateEndorsementDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuedEndorsementDto> {
    return this.endorsementsService.issueEndorsement(orgId, workspaceId, dto, {
      apiKeyMode: req.apiKeyMode,
    });
  }

  @Get(":id")
  @UseGuards(CombinedAuthGuard, ScopesGuard)
  @RequireScopes("credentials:read")
  @ApiOperation({ summary: "Fetch a single issued OB 3.0 EndorsementCredential by ID" })
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("end")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuedEndorsementDto> {
    return this.endorsementsService.getEndorsement(orgId, workspaceId, id, req.apiKeyMode);
  }

  @Post(":id/revoke")
  @HttpCode(HttpStatus.OK)
  @UseGuards(CombinedAuthGuard, ScopesGuard, IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("credentials:revoke")
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  @ApiOperation({
    summary: "Revoke an issued OB 3.0 EndorsementCredential via the W3C Bitstring Status List",
  })
  async revoke(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("end")) id: string,
    @Body() dto: RevokeCredentialDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuedEndorsementDto> {
    return this.endorsementsService.revokeEndorsement(
      orgId,
      workspaceId,
      id,
      dto.reason,
      req.apiKeyMode,
    );
  }
}
