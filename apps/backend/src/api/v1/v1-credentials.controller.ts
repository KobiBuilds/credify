import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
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
  CursorPaginatedResponseDto,
  DryRunCredentialResponseDto,
  EnqueueBatchResponseDto,
  IssuedCredentialDto,
  ReRenderCredentialResponseDto,
  ResendCredentialEmailResponseDto,
} from "@credify/helpers";
import {
  B2bCredentialsService,
  BatchIssueCredentialsDto,
  IssueV1CredentialDto,
  PatchCredentialDto,
  ReRenderCredentialDto,
  RevokeCredentialDto,
  SuspendCredentialDto,
  V1ListCredentialsQueryDto,
} from "@credify/server";
import { GetOrgId, GetWorkspaceId } from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { IdempotencyGuard } from "../../common/guards/idempotency.guard.js";
import { OrgRateLimitGuard } from "../../common/guards/org-rate-limit.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";
import { setNextPageLinkHeader } from "../../common/utils/cursor-link-header.util.js";

function hasSingleExternalId(req: AuthenticatedRequest): boolean {
  const body = req.body as Record<string, unknown> | undefined;
  return typeof body?.["externalId"] === "string" && body["externalId"].trim().length > 0;
}

function hasAnyBatchExternalId(req: AuthenticatedRequest): boolean {
  const body = req.body as { items?: unknown } | undefined;
  if (!Array.isArray(body?.items)) {
    return false;
  }
  return body.items.some(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as Record<string, unknown>)["externalId"] === "string" &&
      ((item as Record<string, unknown>)["externalId"] as string).trim().length > 0,
  );
}

function assertCanImportPreRevoked(req: AuthenticatedRequest): void {
  if (req.authKind === "api-key") {
    const scopes = new Set<string>(req.apiKey?.scopes ?? []);
    if (!scopes.has("credentials:revoke")) {
      throw new ForbiddenException(
        'API key lacks required scope "credentials:revoke" to import pre-revoked credentials.',
      );
    }
    return;
  }

  const perms = new Set<string>(req.workspaceContext?.permissions ?? []);
  if (!perms.has("workspace:credentials:revoke")) {
    throw new ForbiddenException(
      'Missing required workspace permission "workspace:credentials:revoke" to import pre-revoked credentials.',
    );
  }
}

@ApiTags("Credentials")
@ApiBearerAuth()
@ApiHeader({
  name: "Credify-Version",
  required: false,
  description: "Pinned Credify B2B API version (default: 2027-01-01).",
})
@Controller("v1/credentials")
@UseInterceptors(CredifyVersionInterceptor)
export class V1CredentialsController {
  constructor(private readonly b2bCredentialsService: B2bCredentialsService) {}

  @Get()
  @UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard)
  @RequireScopes("credentials:read")
  @ApiOperation({ summary: "List issued credentials in the workspace with cursor pagination" })
  @ApiQuery({ name: "isTest", required: false, enum: ["true", "false"] })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: V1ListCredentialsQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CursorPaginatedResponseDto<IssuedCredentialDto>> {
    const page = await this.b2bCredentialsService.listCredentialsV1(
      orgId,
      workspaceId,
      query,
      query.isTest,
      req.apiKeyMode,
    );
    setNextPageLinkHeader(
      res,
      "/credentials",
      {
        limit: query.limit,
        status: query.status,
        q: query.q,
        isTest: query.isTest,
        achievementId: query.achievementId,
        batchId: query.batchId,
        externalId: query.externalId,
        hasExternalId: query.hasExternalId,
      },
      page.nextCursor,
    );
    return page;
  }

  @Post("dry-run")
  @HttpCode(HttpStatus.OK)
  @UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard)
  @RequireScopes("credentials:write")
  @ApiOperation({
    summary:
      "Validate and preview an OBv3 credential payload without persisting or consuming quota",
  })
  async dryRun(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: IssueV1CredentialDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<DryRunCredentialResponseDto> {
    if (dto.revokedAt !== undefined || dto.revocationReason !== undefined) {
      assertCanImportPreRevoked(req);
    }
    return this.b2bCredentialsService.dryRunCredential(orgId, workspaceId, dto, req.apiKeyMode);
  }

  @Post()
  @UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard, IdempotencyGuard, PlanGateGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("credentials:write")
  @RequiresPlanLimit("credentials", () => 1, (req) => hasSingleExternalId(req))
  @ApiOperation({
    summary: "Issue a signed OBv3 credential",
  })
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  async issue(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: IssueV1CredentialDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IssuedCredentialDto> {
    if (dto.revokedAt !== undefined || dto.revocationReason !== undefined) {
      assertCanImportPreRevoked(req);
    }

    const result = await this.b2bCredentialsService.issueCredentialV1WithMeta(
      orgId,
      workspaceId,
      dto,
      req.apiKeyMode,
      {
        actorUser: req.user ?? null,
        authKind: req.authKind === "api-key" ? "api_key" : "jwt",
      },
    );
    if (result.deduplicated) {
      res.setHeader("X-Credify-External-Deduplicated", "true");
      res.status(HttpStatus.OK);
      (res.locals as { credifyStatusCode?: number }).credifyStatusCode = HttpStatus.OK;
    } else {
      res.status(HttpStatus.CREATED);
      (res.locals as { credifyStatusCode?: number }).credifyStatusCode = HttpStatus.CREATED;
    }
    return result.credential;
  }

  @Post("batch")
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard, IdempotencyGuard, PlanGateGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("credentials:write")
  @RequiresPlanLimit(
    "credentials",
    (req) => {
      const body = req.body as { items?: unknown } | undefined;
      return Array.isArray(body?.items) && body.items.length >= 1 ? body.items.length : 1;
    },
    (req) => hasAnyBatchExternalId(req),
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
        "?dry_run=true is not supported on batch issuance; use POST /api/v1/credentials/dry-run.",
      );
    }

    if (
      Array.isArray(dto.items) &&
      dto.items.some((item) => item.revokedAt !== undefined || item.revocationReason !== undefined)
    ) {
      assertCanImportPreRevoked(req);
    }

    return this.b2bCredentialsService.issueBatchV1(
      orgId,
      workspaceId,
      req.user?.id ?? null,
      dto,
      req.apiKeyMode,
      500,
      {
        actorUser: req.user ?? null,
        authKind: req.authKind === "api-key" ? "api_key" : "jwt",
      },
    );
  }

  @Get(":id")
  @UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard)
  @RequireScopes("credentials:read")
  @ApiOperation({ summary: "Fetch a single issued credential by ID" })
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuedCredentialDto> {
    return this.b2bCredentialsService.getCredentialV1(orgId, workspaceId, id, req.apiKeyMode);
  }

  @Patch(":id")
  @UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard)
  @RequireScopes("credentials:write")
  @ApiOperation({ summary: "Live-patch an active credential and trigger async re-rendering" })
  async patch(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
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

  @Post(":id/re-render")
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard, IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("credentials:write")
  @ApiOperation({
    summary:
      "Enqueue an asynchronous dual-artifact re-render using live design templates or the issuance-time design snapshot",
  })
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  async reRender(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
    @Body() dto: ReRenderCredentialDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ReRenderCredentialResponseDto> {
    return this.b2bCredentialsService.reRenderCredentialV1(
      orgId,
      workspaceId,
      id,
      dto,
      req.apiKeyMode,
      req.user?.id ?? null,
    );
  }

  @Post(":id/resend-email")
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard, IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("credentials:write")
  @ApiOperation({
    summary: "Re-enqueue a recipient claim email for an active, non-expired live credential",
  })
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  async resendEmail(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ResendCredentialEmailResponseDto> {
    return this.b2bCredentialsService.resendCredentialEmail(
      orgId,
      workspaceId,
      id,
      req.apiKeyMode,
      {
        actorUser: req.user ?? null,
        authKind: req.authKind === "api-key" ? "api_key" : "jwt",
      },
    );
  }

  @Post(":id/revoke")
  @HttpCode(HttpStatus.OK)
  @UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard, IdempotencyGuard)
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
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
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

  @Post(":id/suspend")
  @HttpCode(HttpStatus.OK)
  @UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard, IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("credentials:revoke")
  @ApiOperation({
    summary:
      "Temporarily suspend a credential via W3C Bitstring Status List and emit credential.suspended webhook",
  })
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  async suspend(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
    @Body() dto: SuspendCredentialDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuedCredentialDto> {
    return this.b2bCredentialsService.suspendCredentialV1(
      orgId,
      workspaceId,
      id,
      dto?.reason,
      req.apiKeyMode,
    );
  }

  @Post(":id/reinstate")
  @HttpCode(HttpStatus.OK)
  @UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard, IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("credentials:revoke")
  @ApiOperation({
    summary:
      "Reinstate a previously suspended credential via W3C Bitstring Status List and emit credential.reinstated webhook",
  })
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  async reinstate(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuedCredentialDto> {
    return this.b2bCredentialsService.reinstateCredentialV1(orgId, workspaceId, id, req.apiKeyMode);
  }
}
