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
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type {
  CreateWebhookEndpointResponseDto,
  PaginatedWebhookDeliveriesDto,
  WebhookDeliveryDto,
  WebhookEndpointDto,
} from "@credify/helpers";
import {
  CreateWebhookEndpointDto,
  ListWebhookDeliveriesQueryDto,
  UpdateWebhookEndpointDto,
  WebhooksService,
} from "@credify/server";
import { GetOrgId, GetWorkspaceId } from "../../common/decorators/auth.decorators.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

@ApiTags("Webhooks")
@ApiBearerAuth()
@ApiHeader({ name: "Credify-Version", required: false })
@Controller("v1/webhooks")
@UseGuards(CombinedAuthGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1WebhooksController {
  constructor(private readonly webhooksService: WebhooksService) {}

  @Get()
  @RequireScopes("webhooks:read")
  @ApiOperation({ summary: "List workspace webhook endpoints" })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
  ): Promise<{ items: WebhookEndpointDto[] }> {
    return this.webhooksService.listEndpoints(orgId, workspaceId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes("webhooks:manage")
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
  @ApiOperation({ summary: "List paginated delivery attempts for a webhook endpoint" })
  async listDeliveries(
    @Req() req: AuthenticatedRequest,
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("whk")) id: string,
    @Query() query: ListWebhookDeliveriesQueryDto,
  ): Promise<PaginatedWebhookDeliveriesDto> {
    const expectedIsTest = req.apiKeyMode !== undefined ? req.apiKeyMode === "TEST" : undefined;
    return this.webhooksService.listDeliveries(orgId, workspaceId, id, query, expectedIsTest);
  }

  @Post("deliveries/:deliveryId/replay")
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireScopes("webhooks:manage")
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
