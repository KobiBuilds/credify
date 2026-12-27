import {
  Body,
  Controller,
  Delete,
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
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import type {
  CreateWebhookEndpointResponseDto,
  CursorPaginatedResponseDto,
  RotateWebhookSecretResponseDto,
  WebhookDeliveryDto,
  WebhookEndpointDto,
} from "@credify/helpers";
import {
  CreateWebhookEndpointDto,
  RotateWebhookSecretDto,
  UpdateWebhookEndpointDto,
  V1ListWebhookDeliveriesQueryDto,
  V1ListWebhooksQueryDto,
  WebhooksService,
} from "@credify/server";
import { GetOrgId, GetWorkspaceId } from "../../common/decorators/auth.decorators.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { IdempotencyGuard } from "../../common/guards/idempotency.guard.js";
import { OrgRateLimitGuard } from "../../common/guards/org-rate-limit.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";
import { setNextPageLinkHeader } from "../../common/utils/cursor-link-header.util.js";

@ApiTags("Webhooks")
@ApiBearerAuth()
@ApiHeader({
  name: "Credify-Version",
  required: false,
  description: "Pinned Credify B2B API version (default: 2027-01-01).",
})
@Controller("v1/webhooks")
@UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1WebhooksController {
  constructor(private readonly webhooksService: WebhooksService) {}

  @Get()
  @RequireScopes("webhooks:read")
  @ApiOperation({ summary: "List workspace webhook endpoints with cursor pagination" })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: V1ListWebhooksQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CursorPaginatedResponseDto<WebhookEndpointDto>> {
    const page = await this.webhooksService.listEndpointsCursor(orgId, workspaceId, query);
    setNextPageLinkHeader(res, "/webhooks", { limit: query.limit }, page.nextCursor);
    return page;
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("webhooks:manage")
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  @ApiOperation({ summary: "Create an SSRF-validated webhook endpoint (returns secret once)" })
  async create(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateWebhookEndpointDto,
  ): Promise<CreateWebhookEndpointResponseDto> {
    return this.webhooksService.createEndpoint(orgId, workspaceId, dto);
  }

  @Patch(":id")
  @RequireScopes("webhooks:manage")
  @ApiOperation({ summary: "Update webhook endpoint URL, subscribed events, or active state" })
  async update(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("whk")) id: string,
    @Body() dto: UpdateWebhookEndpointDto,
  ): Promise<WebhookEndpointDto> {
    return this.webhooksService.updateEndpoint(orgId, workspaceId, id, dto);
  }

  @Post(":id/rotate-secret")
  @HttpCode(HttpStatus.OK)
  @UseGuards(IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("webhooks:manage")
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  @ApiOperation({
    summary:
      "Rotate a webhook endpoint signing secret with an optional zero-downtime dual-key grace window",
  })
  async rotateSecret(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("whk")) id: string,
    @Body() dto?: RotateWebhookSecretDto,
  ): Promise<RotateWebhookSecretResponseDto> {
    return this.webhooksService.rotateSecret(orgId, workspaceId, id, dto?.gracePeriodHours);
  }

  @Delete(":id")
  @RequireScopes("webhooks:manage")
  @ApiOperation({ summary: "Soft-delete a webhook endpoint" })
  async remove(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("whk")) id: string,
  ): Promise<{ deleted: true }> {
    return this.webhooksService.deleteEndpoint(orgId, workspaceId, id);
  }

  @Get(":id/deliveries")
  @RequireScopes("webhooks:read")
  @ApiOperation({ summary: "List cursor-paginated delivery attempts for a webhook endpoint" })
  async listDeliveries(
    @Req() req: AuthenticatedRequest,
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("whk")) id: string,
    @Query() query: V1ListWebhookDeliveriesQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CursorPaginatedResponseDto<WebhookDeliveryDto>> {
    const expectedIsTest = req.apiKeyMode !== undefined ? req.apiKeyMode === "TEST" : undefined;
    const page = await this.webhooksService.listDeliveriesCursor(
      orgId,
      workspaceId,
      id,
      query,
      expectedIsTest,
    );
    setNextPageLinkHeader(
      res,
      `/webhooks/${id}/deliveries`,
      { limit: query.limit },
      page.nextCursor,
    );
    return page;
  }

  @Post("deliveries/:deliveryId/replay")
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("webhooks:manage")
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  @ApiOperation({ summary: "Replay a historical webhook delivery preserving original eventId" })
  async replayDelivery(
    @Req() req: AuthenticatedRequest,
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("deliveryId", new ParseEntityIdPipe("whd")) deliveryId: string,
  ): Promise<WebhookDeliveryDto> {
    const expectedIsTest = req.apiKeyMode !== undefined ? req.apiKeyMode === "TEST" : undefined;
    return this.webhooksService.replayDelivery(orgId, workspaceId, deliveryId, expectedIsTest);
  }
}
