import {
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
  ValidationPipe,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { resolveMaxOAuthDcrClientsPerIpDay } from "@credify/helpers";
import {
  Obv3OAuthRevokeRequestDto,
  Obv3OAuthService,
  Obv3OAuthTokenRequestDto,
  RegisterObv3OAuthClientDto,
} from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { Obv3OAuthExceptionFilter } from "./obv3-oauth-exception.filter.js";

const RFC_TOLERANT_VALIDATION_PIPE = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: false,
  transform: true,
});

function pickQueryString(query: Request["query"], key: string): string | undefined {
  const raw = query[key];
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw) && typeof raw[0] === "string") return raw[0];
  return undefined;
}

@Controller("ims/ob/v3p0/oauth")
@UseFilters(Obv3OAuthExceptionFilter)
export class Obv3OAuthController {
  constructor(private readonly obv3OAuthService: Obv3OAuthService) {}

  @Post("register")
  @HttpCode(HttpStatus.CREATED)
  @Header("Cache-Control", "no-store")
  @Header("Pragma", "no-cache")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({
    bucket: "obv3:oauth:register",
    limit: 10,
    windowSeconds: 3600,
    secondaryRules: [
      {
        bucket: "oauth:dcr:day",
        limit: 20,
        limitResolver: () => resolveMaxOAuthDcrClientsPerIpDay(),
        windowSeconds: 86_400,
        applyMultiplier: false,
      },
    ],
  })
  async registerClient(@Req() req: Request): Promise<Record<string, unknown>> {
    const dto = (await RFC_TOLERANT_VALIDATION_PIPE.transform(req.body ?? {}, {
      type: "body",
      metatype: RegisterObv3OAuthClientDto,
    })) as RegisterObv3OAuthClientDto;
    return this.obv3OAuthService.registerClient(dto, req.ip);
  }

  @Get("authorize")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "obv3:oauth:authorize", limit: 60, windowSeconds: 60 })
  async authorize(@Req() req: Request, @Res() res: Response): Promise<void> {
    const result = await this.obv3OAuthService.prepareAuthorizeRedirect({
      client_id: pickQueryString(req.query, "client_id"),
      redirect_uri: pickQueryString(req.query, "redirect_uri"),
      response_type: pickQueryString(req.query, "response_type"),
      scope: pickQueryString(req.query, "scope"),
      state: pickQueryString(req.query, "state"),
      code_challenge: pickQueryString(req.query, "code_challenge"),
      code_challenge_method: pickQueryString(req.query, "code_challenge_method"),
    });
    res.redirect(HttpStatus.FOUND, result.redirectUrl);
  }

  @Post("token")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @Header("Pragma", "no-cache")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "obv3:oauth:token", limit: 60, windowSeconds: 60 })
  async exchangeToken(
    @Req() req: Request,
    @Headers("authorization") authorization?: string,
  ): Promise<Record<string, unknown>> {
    const dto = (await RFC_TOLERANT_VALIDATION_PIPE.transform(req.body ?? {}, {
      type: "body",
      metatype: Obv3OAuthTokenRequestDto,
    })) as Obv3OAuthTokenRequestDto;
    return this.obv3OAuthService.exchangeToken(dto, authorization);
  }

  @Post("revoke")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @Header("Pragma", "no-cache")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "obv3:oauth:revoke", limit: 60, windowSeconds: 60 })
  async revokeToken(
    @Req() req: Request,
    @Headers("authorization") authorization?: string,
  ): Promise<{ revoked: true }> {
    const dto = (await RFC_TOLERANT_VALIDATION_PIPE.transform(req.body ?? {}, {
      type: "body",
      metatype: Obv3OAuthRevokeRequestDto,
    })) as Obv3OAuthRevokeRequestDto;
    return this.obv3OAuthService.revokeToken(dto, authorization);
  }
}
