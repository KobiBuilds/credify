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
import type {
  DeriveSelectiveDisclosureResponseDto,
  LearnerBackpackResponseDto,
  LearnerProfileSelfDto,
  Obv3AuthorizeContextDto,
  Obv3ConnectedAppGrantDto,
} from "@credify/helpers";
import {
  DeriveSelectiveDisclosureDto,
  LearnerBackpackService,
  Obv3AuthorizeDecisionDto,
  Obv3OAuthService,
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
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";

function pickQueryString(
  query: LearnerAuthenticatedRequest["query"],
  key: string,
): string | undefined {
  const raw = query[key];
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0];
  return undefined;
}

@Controller("learner")
export class LearnerBackpackController {
  constructor(
    private readonly learnerBackpackService: LearnerBackpackService,
    private readonly obv3OAuthService: Obv3OAuthService,
  ) {}

  @Post("auth/magic-link")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "learner:magic-link:ip", limit: 5, windowSeconds: 60 })
  async requestMagicLink(
    @Body() dto: RequestLearnerMagicLinkDto,
    @Req() req: LearnerAuthenticatedRequest,
  ): Promise<{ sent: true; message: string }> {
    return this.learnerBackpackService.requestMagicLink(dto, req.ip);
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
    @Param("credentialId", new ParseEntityIdPipe("crd")) credentialId: string,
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

  @Post("credentials/:id/derive")
  @HttpCode(HttpStatus.OK)
  @UseGuards(LearnerJwtGuard)
  async deriveOwnCredential(
    @Req() req: LearnerAuthenticatedRequest,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
    @Body() dto: DeriveSelectiveDisclosureDto,
  ): Promise<DeriveSelectiveDisclosureResponseDto> {
    if (!req.learnerProfile) {
      throw new UnauthorizedException("Learner authentication required.");
    }
    return this.learnerBackpackService.deriveOwnCredential(
      req.learnerProfile.id,
      id,
      dto.selectivePointers,
    );
  }

  @Post("external-credentials/:id/derive")
  @HttpCode(HttpStatus.OK)
  @UseGuards(LearnerJwtGuard)
  async deriveExternalCredential(
    @Req() req: LearnerAuthenticatedRequest,
    @Param("id", new ParseEntityIdPipe("lec")) id: string,
    @Body() dto: DeriveSelectiveDisclosureDto,
  ): Promise<DeriveSelectiveDisclosureResponseDto> {
    if (!req.learnerProfile) {
      throw new UnauthorizedException("Learner authentication required.");
    }
    return this.learnerBackpackService.deriveExternalCredential(
      req.learnerProfile.id,
      id,
      dto.selectivePointers,
    );
  }

  @Delete("external-credentials/:id")
  @UseGuards(LearnerJwtGuard)
  async deleteExternalCredential(
    @Req() req: LearnerAuthenticatedRequest,
    @Param("id", new ParseEntityIdPipe("lec")) id: string,
  ): Promise<{ deleted: true }> {
    if (!req.learnerProfile) {
      throw new UnauthorizedException("Learner authentication required.");
    }
    return this.learnerBackpackService.deleteExternalCredential(req.learnerProfile.id, id);
  }

  @Get("oauth/authorize/context")
  @UseGuards(LearnerJwtGuard)
  async getObv3AuthorizeContext(
    @Req() req: LearnerAuthenticatedRequest,
  ): Promise<Obv3AuthorizeContextDto> {
    if (!req.learnerProfile) {
      throw new UnauthorizedException("Learner authentication required.");
    }
    return this.obv3OAuthService.getAuthorizeContext(req.learnerProfile.id, {
      client_id: pickQueryString(req.query, "client_id"),
      redirect_uri: pickQueryString(req.query, "redirect_uri"),
      response_type: pickQueryString(req.query, "response_type"),
      scope: pickQueryString(req.query, "scope"),
      state: pickQueryString(req.query, "state"),
      code_challenge: pickQueryString(req.query, "code_challenge"),
      code_challenge_method: pickQueryString(req.query, "code_challenge_method"),
    });
  }

  @Post("oauth/authorize")
  @HttpCode(HttpStatus.OK)
  @UseGuards(LearnerJwtGuard)
  async submitObv3AuthorizeDecision(
    @Req() req: LearnerAuthenticatedRequest,
    @Body() dto: Obv3AuthorizeDecisionDto,
  ): Promise<{ redirectUrl: string }> {
    if (!req.learnerProfile) {
      throw new UnauthorizedException("Learner authentication required.");
    }
    return this.obv3OAuthService.submitAuthorizeDecision(req.learnerProfile.id, dto);
  }

  @Get("oauth/grants")
  @UseGuards(LearnerJwtGuard)
  async listObv3OAuthGrants(
    @Req() req: LearnerAuthenticatedRequest,
  ): Promise<{ items: Obv3ConnectedAppGrantDto[] }> {
    if (!req.learnerProfile) {
      throw new UnauthorizedException("Learner authentication required.");
    }
    const items = await this.obv3OAuthService.listConnectedGrants(req.learnerProfile.id);
    return { items };
  }

  @Delete("oauth/grants/:familyId")
  @UseGuards(LearnerJwtGuard)
  async revokeObv3OAuthGrant(
    @Req() req: LearnerAuthenticatedRequest,
    @Param("familyId", ParseUUIDPipe) familyId: string,
  ): Promise<{ revoked: true }> {
    if (!req.learnerProfile) {
      throw new UnauthorizedException("Learner authentication required.");
    }
    return this.obv3OAuthService.revokeConnectedGrant(req.learnerProfile.id, familyId);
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
