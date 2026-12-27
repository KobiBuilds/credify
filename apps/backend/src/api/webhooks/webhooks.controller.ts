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
  UseGuards,
} from "@nestjs/common";
import type {
  CreateWebhookEndpointResponseDto,
  PaginatedWebhookDeliveriesDto,
  RotateWebhookSecretResponseDto,
  WebhookDeliveryDto,
  WebhookEndpointDto,
} from "@credify/helpers";
import {
  CreateWebhookEndpointDto,
  ListWebhookDeliveriesQueryDto,
  RotateWebhookSecretDto,
  UpdateWebhookEndpointDto,
  WebhooksService,
} from "@credify/server";
import {
  GetOrgId,
  GetWorkspaceId,
  RequireWorkspacePermissions,
} from "../../common/decorators/auth.decorators.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { WorkspaceContextGuard } from "../../common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "../../common/guards/workspace-roles.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";

@Controller("webhooks")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class WebhooksController {
  constructor(private readonly webhooksService: WebhooksService) {}

  @Get()
  @RequireWorkspacePermissions("workspace:webhooks:read")
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
  ): Promise<{ items: WebhookEndpointDto[] }> {
    return this.webhooksService.listEndpoints(orgId, workspaceId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequireWorkspacePermissions("workspace:webhooks:manage")
  async create(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateWebhookEndpointDto,
  ): Promise<CreateWebhookEndpointResponseDto> {
    return this.webhooksService.createEndpoint(orgId, workspaceId, dto);
  }

  @Patch(":id")
  @RequireWorkspacePermissions("workspace:webhooks:manage")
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
  @RequireWorkspacePermissions("workspace:webhooks:manage")
  async rotateSecret(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("whk")) id: string,
    @Body() dto?: RotateWebhookSecretDto,
  ): Promise<RotateWebhookSecretResponseDto> {
    return this.webhooksService.rotateSecret(orgId, workspaceId, id, dto?.gracePeriodHours);
  }

  @Delete(":id")
  @RequireWorkspacePermissions("workspace:webhooks:manage")
  async remove(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("whk")) id: string,
  ): Promise<{ deleted: true }> {
    return this.webhooksService.deleteEndpoint(orgId, workspaceId, id);
  }

  @Get(":id/deliveries")
  @RequireWorkspacePermissions("workspace:webhooks:read")
  async listDeliveries(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("whk")) id: string,
    @Query() query: ListWebhookDeliveriesQueryDto,
  ): Promise<PaginatedWebhookDeliveriesDto> {
    return this.webhooksService.listDeliveries(orgId, workspaceId, id, query);
  }

  @Post("deliveries/:deliveryId/replay")
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireWorkspacePermissions("workspace:webhooks:manage")
  async replayDelivery(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("deliveryId", new ParseEntityIdPipe("whd")) deliveryId: string,
  ): Promise<WebhookDeliveryDto> {
    return this.webhooksService.replayDelivery(orgId, workspaceId, deliveryId);
  }
}
