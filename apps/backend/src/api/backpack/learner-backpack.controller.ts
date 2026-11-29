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
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import type { LearnerBackpackResponseDto, LearnerProfileSelfDto } from "@credify/helpers";
import {
  LearnerBackpackService,
  RequestLearnerMagicLinkDto,
  SetLearnerCredentialVisibilityDto,
  UpdateLearnerProfileDto,
  VerifyLearnerMagicLinkDto,
} from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import {
  LearnerJwtGuard,
  type LearnerAuthenticatedRequest,
} from "../../common/guards/learner-jwt.guard.js";
import {
  clearLearnerSessionCookie,
  setLearnerSessionCookie,
} from "../../common/utils/auth-cookies.util.js";

@Controller("learner")
export class LearnerBackpackController {
  constructor(private readonly learnerBackpackService: LearnerBackpackService) {}

  @Post("auth/magic-link")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "learner:magic-link:ip", limit: 5, windowSeconds: 60 })
  async requestMagicLink(
    @Body() dto: RequestLearnerMagicLinkDto,
  ): Promise<{ sent: true; message: string }> {
    return this.learnerBackpackService.requestMagicLink(dto);
  }

  @Post("auth/verify-magic-link")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "learner:verify-magic-link", limit: 20, windowSeconds: 60 })
  async verifyMagicLink(
    @Body() dto: VerifyLearnerMagicLinkDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ profile: LearnerProfileSelfDto }> {
    const result = await this.learnerBackpackService.verifyMagicLink(dto.token);
    setLearnerSessionCookie(res, result.token);
    return { profile: result.profile };
  }

  @Post("auth/logout")
  @HttpCode(HttpStatus.OK)
  async logout(@Res({ passthrough: true }) res: Response): Promise<{ ok: true }> {
    clearLearnerSessionCookie(res);
    return { ok: true };
  }

  @Get("backpack")
  @UseGuards(LearnerJwtGuard)
  async getMyBackpack(
    @Req() req: LearnerAuthenticatedRequest,
  ): Promise<LearnerBackpackResponseDto> {
    if (!req.learnerProfile) {
      throw new UnauthorizedException("Learner authentication required.");
    }
    return this.learnerBackpackService.getMyBackpack(req.learnerProfile.id);
  }

  @Patch("profile")
  @UseGuards(LearnerJwtGuard)
  async updateProfile(
    @Req() req: LearnerAuthenticatedRequest,
    @Body() dto: UpdateLearnerProfileDto,
  ): Promise<{ profile: LearnerProfileSelfDto }> {
    if (!req.learnerProfile) {
      throw new UnauthorizedException("Learner authentication required.");
    }
    return this.learnerBackpackService.updateProfile(req.learnerProfile.id, dto);
  }

  @Patch("credentials/:credentialId/visibility")
  @UseGuards(LearnerJwtGuard)
  async setVisibility(
    @Req() req: LearnerAuthenticatedRequest,
    @Param("credentialId", ParseUUIDPipe) credentialId: string,
    @Body() dto: SetLearnerCredentialVisibilityDto,
  ): Promise<{ credentialId: string; isVisible: boolean; sortOrder: number }> {
    if (!req.learnerProfile) {
      throw new UnauthorizedException("Learner authentication required.");
    }
    return this.learnerBackpackService.setCredentialVisibility(
      req.learnerProfile.id,
      credentialId,
      dto,
    );
  }

  @Delete("profile")
  @UseGuards(LearnerJwtGuard)
  async deleteProfile(
    @Req() req: LearnerAuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ deleted: true }> {
    if (!req.learnerProfile) {
      throw new UnauthorizedException("Learner authentication required.");
    }
    const result = await this.learnerBackpackService.deleteProfile(req.learnerProfile.id);
    clearLearnerSessionCookie(res);
    return result;
  }
}
