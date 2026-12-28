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
  Query,
  Res,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import type {
  AchievementDto,
  AttachEndorsementResponseDto,
  CursorPaginatedResponseDto,
  DetachEndorsementResponseDto,
} from "@credify/helpers";
import {
  AchievementsService,
  AttachEndorsementDto,
  CreateAchievementDto,
  EndorsementsService,
  UpdateAchievementDto,
  V1ListAchievementsQueryDto,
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
import { setNextPageLinkHeader } from "../../common/utils/cursor-link-header.util.js";

@ApiTags("Achievements")
@ApiBearerAuth()
@ApiHeader({
  name: "Credify-Version",
  required: false,
  description: "Pinned Credify B2B API version (default: 2027-01-01).",
})
@Controller("v1/achievements")
@UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1AchievementsController {
  constructor(
    private readonly achievementsService: AchievementsService,
    private readonly endorsementsService: EndorsementsService,
  ) {}

  @Get()
  @RequireScopes("achievements:read")
  @ApiOperation({
    summary:
      "List active credential definitions (Achievements) in the workspace with cursor pagination",
  })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: V1ListAchievementsQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CursorPaginatedResponseDto<AchievementDto>> {
    const page = await this.achievementsService.listAchievementsCursor(orgId, workspaceId, query);
    setNextPageLinkHeader(res, "/achievements", { limit: query.limit }, page.nextCursor);
    return page;
  }

  @Get(":id")
  @RequireScopes("achievements:read")
  @ApiOperation({ summary: "Fetch a single credential definition (Achievement) by ID" })
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("ach")) id: string,
  ): Promise<AchievementDto> {
    return this.achievementsService.getAchievement(orgId, workspaceId, id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("achievements:manage")
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  @ApiOperation({
    summary:
      "Create a new credential definition (Achievement) linking Certificate and/or Badge designs",
  })
  async create(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateAchievementDto,
  ): Promise<AchievementDto> {
    return this.achievementsService.createAchievement(orgId, workspaceId, dto);
  }

  @Patch(":id")
  @RequireScopes("achievements:manage")
  @ApiOperation({ summary: "Update an existing credential definition (Achievement)" })
  async update(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("ach")) id: string,
    @Body() dto: UpdateAchievementDto,
  ): Promise<AchievementDto> {
    return this.achievementsService.updateAchievement(orgId, workspaceId, id, dto);
  }

  @Delete(":id")
  @RequireScopes("achievements:manage")
  @ApiOperation({ summary: "Soft-delete a credential definition (Achievement)" })
  async remove(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("ach")) id: string,
  ): Promise<{ deleted: true }> {
    return this.achievementsService.deleteAchievement(orgId, workspaceId, id);
  }

  @Post(":id/endorsements")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("achievements:manage")
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  @ApiOperation({
    summary: "Verify and attach a signed OB 3.0 EndorsementCredential to an Achievement",
  })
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
  @RequireScopes("achievements:manage")
  @ApiOperation({ summary: "Detach an attached EndorsementCredential from an Achievement" })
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
