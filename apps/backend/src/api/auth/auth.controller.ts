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
} from "@nestjs/common";
import type { Response } from "express";
import {
  AuthService,
  ChangePasswordDto,
  ForgotPasswordDto,
  LoginDto,
  OAuthStartQueryDto,
  RefreshTokenDto,
  RegisterDto,
  ResetPasswordDto,
  UpdateProfileDto,
  UploadAvatarDto,
  VerifyEmailDto,
  type PublicUser,
} from "@credify/server";
import { AuthRateLimit, CurrentUser } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";
import {
  OAUTH_TX_COOKIE,
  REFRESH_TOKEN_COOKIE,
  clearAuthCookies,
  clearOAuthTxCookie,
  setAuthCookies,
  setOAuthTxCookie,
} from "../../common/utils/auth-cookies.util.js";

@Controller("auth")
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Get("providers")
  getProviders() {
    return this.authService.getProvidersInfo();
  }

  @Post("register")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:register", limit: 20, windowSeconds: 60 })
  async register(
    @Body() dto: RegisterDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.register(dto, this.extractClientMeta(req));
    setAuthCookies(res, {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    });

    return {
      user: result.user,
      accessToken: result.accessToken,
      ...(result.organizationId ? { organizationId: result.organizationId } : {}),
    };
  }

  @Post("login")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:login", limit: 20, windowSeconds: 60 })
  async login(
    @Body() dto: LoginDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(dto, this.extractClientMeta(req));
    setAuthCookies(res, {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    });

    return {
      user: result.user,
      accessToken: result.accessToken,
    };
  }

  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:refresh", limit: 30, windowSeconds: 60 })
  async refresh(
    @Body() dto: RefreshTokenDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE] ?? dto.refreshToken;
    try {
      const result = await this.authService.refresh(rawRefreshToken, this.extractClientMeta(req));
      setAuthCookies(res, {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      });

      return {
        user: result.user,
        accessToken: result.accessToken,
      };
    } catch (err) {
      clearAuthCookies(res);
      throw err;
    }
  }

  @Post("logout")
  @HttpCode(HttpStatus.OK)
  async logout(
    @Body() dto: RefreshTokenDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE] ?? dto.refreshToken;
    const result = await this.authService.logout(rawRefreshToken);
    clearAuthCookies(res);
    return result;
  }

  @Get("me")
  @UseGuards(JwtAuthGuard)
  async me(@CurrentUser() user: PublicUser) {
    return this.authService.getMe(user.id);
  }

  @Patch("me")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:profile:update", limit: 20, windowSeconds: 60 })
  async updateProfile(@CurrentUser() user: PublicUser, @Body() dto: UpdateProfileDto) {
    return this.authService.updateProfile(user.id, dto);
  }

  @Post("me/avatar")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:avatar:upload", limit: 10, windowSeconds: 60 })
  async uploadAvatar(@CurrentUser() user: PublicUser, @Body() dto: UploadAvatarDto) {
    return this.authService.uploadAvatar(user.id, dto);
  }

  @Delete("me/avatar")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:avatar:remove", limit: 10, windowSeconds: 60 })
  async removeAvatar(@CurrentUser() user: PublicUser) {
    return this.authService.removeAvatar(user.id);
  }

  @Post("change-password")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:change-password", limit: 10, windowSeconds: 300 })
  async changePassword(
    @CurrentUser() user: PublicUser,
    @Body() dto: ChangePasswordDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE];
    return this.authService.changePassword(user.id, dto, rawRefreshToken);
  }

  @Get("security")
  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:security:read", limit: 60, windowSeconds: 60 })
  async getSecurity(@CurrentUser() user: PublicUser, @Req() req: AuthenticatedRequest) {
    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE];
    return this.authService.getAccountSecurity(user.id, rawRefreshToken);
  }

  @Delete("sessions/:sessionId")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:sessions:revoke", limit: 20, windowSeconds: 60 })
  async revokeSession(
    @CurrentUser() user: PublicUser,
    @Param("sessionId", new ParseEntityIdPipe("rft")) sessionId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE];
    return this.authService.revokeSession(user.id, sessionId, rawRefreshToken);
  }

  @Delete("sessions")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:sessions:revoke-all", limit: 10, windowSeconds: 60 })
  async revokeOtherSessions(@CurrentUser() user: PublicUser, @Req() req: AuthenticatedRequest) {
    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE];
    return this.authService.revokeOtherSessions(user.id, rawRefreshToken);
  }

  @Get("oauth/:provider")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:oauth:start", limit: 30, windowSeconds: 60 })
  async startOAuth(
    @Param("provider") provider: string,
    @Query() query: OAuthStartQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const { authorizationUrl, encryptedTx } = await this.authService.startOAuth(provider, query);
    setOAuthTxCookie(res, encryptedTx);
    res.redirect(HttpStatus.FOUND, authorizationUrl);
  }

  @Get("oauth/:provider/callback")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:oauth:callback", limit: 30, windowSeconds: 60 })
  async oauthCallback(
    @Param("provider") provider: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    const encryptedTx = req.cookies?.[OAUTH_TX_COOKIE];
    const apiBase = (process.env.API_BASE_URL ?? "http://localhost:4000/api").replace(/\/+$/, "");
    const callbackBase = new URL(`${apiBase}/auth/oauth/${provider}/callback`);
    const rawQueryIndex = req.originalUrl.indexOf("?");
    if (rawQueryIndex !== -1) {
      callbackBase.search = req.originalUrl.slice(rawQueryIndex);
    }

    try {
      const result = await this.authService.completeOAuthCallback(
        provider,
        callbackBase,
        encryptedTx,
        this.extractClientMeta(req),
      );
      clearOAuthTxCookie(res);
      setAuthCookies(res, {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      });
      res.redirect(HttpStatus.FOUND, result.redirectUrl);
    } catch (err) {
      clearOAuthTxCookie(res);
      throw err;
    }
  }

  @Post("forgot-password")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:forgot-password", limit: 10, windowSeconds: 60 })
  async forgotPassword(@Body() dto: ForgotPasswordDto, @Req() req: AuthenticatedRequest) {
    return this.authService.forgotPassword(dto, req.ip);
  }

  @Post("verify-email")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:verify-email", limit: 20, windowSeconds: 60 })
  async verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.authService.verifyEmail(dto);
  }

  @Post("resend-verification")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:resend-verification", limit: 3, windowSeconds: 900 })
  async resendVerification(@CurrentUser() user: PublicUser) {
    return this.authService.resendVerificationEmail(user.id);
  }

  @Post("reset-password")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "auth:reset-password", limit: 10, windowSeconds: 60 })
  async resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }

  private extractClientMeta(req: AuthenticatedRequest): {
    userAgent?: string;
    ipAddress?: string;
  } {
    const userAgent = req.headers["user-agent"];
    return {
      ...(typeof userAgent === "string" ? { userAgent } : {}),
      ...(req.ip ? { ipAddress: req.ip } : {}),
    };
  }
}
