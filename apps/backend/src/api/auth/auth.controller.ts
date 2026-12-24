import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import {
  AuthService,
  ForgotPasswordDto,
  LoginDto,
  OAuthStartQueryDto,
  RefreshTokenDto,
  RegisterDto,
  ResetPasswordDto,
  VerifyEmailDto,
  type PublicUser,
} from "@credify/server";
import { AuthRateLimit, CurrentUser } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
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
