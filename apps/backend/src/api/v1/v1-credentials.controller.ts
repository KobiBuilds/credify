import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import type {
  DryRunCredentialResponseDto,
  EnqueueBatchResponseDto,
  IssuedCredentialDto,
  PaginatedCredentialsDto,
} from "@credify/helpers";
import {
  B2bCredentialsService,
  BatchIssueCredentialsDto,
  IssueV1CredentialDto,
  ListCredentialsQueryDto,
  PatchCredentialDto,
  RevokeCredentialDto,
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
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

function isTestIssuanceRequest(req: AuthenticatedRequest): boolean {
  if (req.apiKeyMode === "TEST") {
    return true;
  }
  const body = req.body as Record<string, unknown> | undefined;
  return req.authKind === "jwt" && body?.["isTest"] === true;
}

@ApiTags("Credentials")
@ApiBearerAuth()
@ApiHeader({
  name: "Credify-Version",
  required: false,
  description: "Pinned Credify B2B API version (default: 2026-11-01).",
})
@Controller("v1/credentials")
@UseInterceptors(CredifyVersionInterceptor)
export class V1CredentialsController {
  constructor(private readonly b2bCredentialsService: B2bCredentialsService) {}

  @Get()
  @UseGuards(CombinedAuthGuard, ScopesGuard)
  @RequireScopes("credentials:read")
  @ApiOperation({ summary: "List issued credentials in the workspace" })
  @ApiQuery({ name: "isTest", required: false, enum: ["true", "false"] })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: ListCredentialsQueryDto,
    @Query("isTest") isTestQuery: string | undefined,
    @Req() req: AuthenticatedRequest,
  ): Promise<PaginatedCredentialsDto> {
    return this.b2bCredentialsService.listCredentialsV1(
      orgId,
      workspaceId,
      query,
      isTestQuery,
      req.apiKeyMode,
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CombinedAuthGuard, ScopesGuard, IdempotencyGuard, PlanGateGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("credentials:write")
  @RequiresPlanLimit(
    "credentials",
    () => 1,
    (req) => req.query?.["dry_run"] === "true" || isTestIssuanceRequest(req),
  )
  @ApiOperation({
    summary: "Issue a signed OBv3 credential (or preflight with ?dry_run=true)",
  })
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  @ApiQuery({ name: "dry_run", required: false, enum: ["true", "false"] })
  async issue(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query("dry_run") dryRun: string | undefined,
    @Body() dto: IssueV1CredentialDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IssuedCredentialDto | DryRunCredentialResponseDto> {
    if (dryRun === "true") {
      res.status(HttpStatus.OK);
      return this.b2bCredentialsService.dryRunCredential(orgId, workspaceId, dto, req.apiKeyMode);
    }

    return this.b2bCredentialsService.issueCredentialV1(orgId, workspaceId, dto, req.apiKeyMode);
  }

  @Post("batch")
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(CombinedAuthGuard, ScopesGuard, IdempotencyGuard, PlanGateGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("credentials:write")
  @RequiresPlanLimit(
    "credentials",
    (req) => {
      const body = req.body as { items?: unknown } | undefined;
      return Array.isArray(body?.items) && body.items.length >= 1 ? body.items.length : 1;
    },
    (req) => isTestIssuanceRequest(req),
  )
  @ApiOperation({
    summary: "Enqueue an asynchronous batch of 1–500 credentials with upfront atomic quota check",
  })
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  async issueBatch(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query("dry_run") dryRun: string | undefined,
    @Body() dto: BatchIssueCredentialsDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<EnqueueBatchResponseDto> {
    if (dryRun === "true") {
      throw new BadRequestException(
        "?dry_run=true is not supported on batch issuance; use POST /api/v1/credentials?dry_run=true.",
      );
    }

    return this.b2bCredentialsService.issueBatchV1(
      orgId,
      workspaceId,
      req.user?.id ?? null,
      dto,
      req.apiKeyMode,
    );
  }

  @Get(":id")
  @UseGuards(CombinedAuthGuard, ScopesGuard)
  @RequireScopes("credentials:read")
  @ApiOperation({ summary: "Fetch a single issued credential by ID" })
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuedCredentialDto> {
    return this.b2bCredentialsService.getCredentialV1(orgId, workspaceId, id, req.apiKeyMode);
  }

  @Patch(":id")
  @UseGuards(CombinedAuthGuard, ScopesGuard)
  @RequireScopes("credentials:write")
  @ApiOperation({ summary: "Live-patch an active credential and trigger async re-rendering" })
  async patch(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: PatchCredentialDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuedCredentialDto> {
    return this.b2bCredentialsService.patchCredentialV1(
      orgId,
      workspaceId,
      id,
      dto,
      req.apiKeyMode,
    );
  }

  @Post(":id/revoke")
  @HttpCode(HttpStatus.OK)
  @UseGuards(CombinedAuthGuard, ScopesGuard, IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("credentials:revoke")
  @ApiOperation({
    summary:
      "Revoke a credential via W3C Bitstring Status List and emit credential.revoked webhook",
  })
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  async revoke(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: RevokeCredentialDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuedCredentialDto> {
    return this.b2bCredentialsService.revokeCredentialV1(
      orgId,
      workspaceId,
      id,
      dto.reason,
      req.apiKeyMode,
    );
  }
}
