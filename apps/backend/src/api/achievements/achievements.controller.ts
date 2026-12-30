import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type {
  AchievementDto,
  AttachEndorsementResponseDto,
  DetachEndorsementResponseDto,
} from "@credify/helpers";
import {
  AchievementsService,
  AttachEndorsementDto,
  CloneAchievementDto,
  CreateAchievementDto,
  EndorsementsService,
  UpdateAchievementDto,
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
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

@Controller("achievements")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class AchievementsController {
  constructor(
    private readonly achievementsService: AchievementsService,
    private readonly endorsementsService: EndorsementsService,
  ) {}

  @Get()
  @RequireWorkspacePermissions("workspace:achievements:read")
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
  ): Promise<{ items: AchievementDto[] }> {
    return this.achievementsService.listAchievements(orgId, workspaceId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequireWorkspacePermissions("workspace:achievements:manage")
  async create(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateAchievementDto,
  ): Promise<AchievementDto> {
    return this.achievementsService.createAchievement(orgId, workspaceId, dto);
  }

  @Get(":id")
  @RequireWorkspacePermissions("workspace:achievements:read")
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("ach")) id: string,
  ): Promise<AchievementDto> {
    return this.achievementsService.getAchievement(orgId, workspaceId, id);
  }

  @Patch(":id")
  @RequireWorkspacePermissions("workspace:achievements:manage")
  async update(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("ach")) id: string,
    @Body() dto: UpdateAchievementDto,
  ): Promise<AchievementDto> {
    return this.achievementsService.updateAchievement(orgId, workspaceId, id, dto);
  }

  @Delete(":id")
  @RequireWorkspacePermissions("workspace:achievements:manage")
  async remove(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("ach")) id: string,
  ): Promise<{ deleted: true }> {
    return this.achievementsService.deleteAchievement(orgId, workspaceId, id);
  }

  @Post(":id/clone")
  @HttpCode(HttpStatus.CREATED)
  @RequireWorkspacePermissions("workspace:achievements:manage")
  async clone(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("ach")) id: string,
    @Body() dto: CloneAchievementDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<AchievementDto> {
    return this.achievementsService.cloneAchievement(orgId, workspaceId, id, dto, {
      actorUserId: req.user?.id ?? null,
    });
  }

  @Post(":id/endorsements")
  @HttpCode(HttpStatus.CREATED)
  @RequireWorkspacePermissions("workspace:achievements:manage")
  async attachEndorsement(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("ach")) id: string,
    @Body() dto: AttachEndorsementDto,
  ): Promise<AttachEndorsementResponseDto> {
    return this.endorsementsService.attachAchievementEndorsement(
      orgId,
      workspaceId,
      id,
      dto.endorsement,
    );
  }

  @Delete(":id/endorsements/:attachmentId")
  @HttpCode(HttpStatus.OK)
  @RequireWorkspacePermissions("workspace:achievements:manage")
  async detachEndorsement(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("ach")) id: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string,
  ): Promise<DetachEndorsementResponseDto> {
    return this.endorsementsService.detachAchievementEndorsement(
      orgId,
      workspaceId,
      id,
      attachmentId,
    );
  }
}
