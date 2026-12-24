import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  UseFilters,
  UseGuards,
  ValidationPipe,
} from "@nestjs/common";
import { resolveMaxOAuthDcrClientsPerIpDay, type McpAuthorizeContextDto } from "@credify/helpers";
import {
  AuthorizeDecisionDto,
  McpOAuthService,
  OAuthRevokeRequestDto,
  OAuthTokenRequestDto,
  RegisterMcpOAuthClientDto,
  type OAuthTokenResponse,
  type RegisteredMcpOAuthClientResponse,
} from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { OAuthProtocolExceptionFilter } from "../../common/filters/oauth-protocol-exception.filter.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

const RFC_TOLERANT_VALIDATION_PIPE = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: false,
  transform: true,
});

@Controller("oauth")
export class McpOAuthController {
  constructor(private readonly mcpOAuthService: McpOAuthService) {}

  @Post("register")
  @HttpCode(HttpStatus.CREATED)
  @Header("Cache-Control", "no-store")
  @Header("Pragma", "no-cache")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({
    bucket: "oauth:register",
    limit: 15,
    windowSeconds: 60,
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
  @UseFilters(OAuthProtocolExceptionFilter)
  async registerClient(
    @Req() req: AuthenticatedRequest,
  ): Promise<RegisteredMcpOAuthClientResponse> {
    const dto = (await RFC_TOLERANT_VALIDATION_PIPE.transform(req.body ?? {}, {
      type: "body",
      metatype: RegisterMcpOAuthClientDto,
    })) as RegisterMcpOAuthClientDto;
    return this.mcpOAuthService.registerClient(dto, req.ip);
  }

  @Get("authorize/context")
  @UseGuards(JwtAuthGuard)
  async getAuthorizeContext(
    @Req() req: AuthenticatedRequest,
    @Query()
    query: {
      client_id?: string;
      redirect_uri?: string;
      response_type?: string;
      code_challenge?: string;
      code_challenge_method?: string;
      scope?: string;
      state?: string;
      resource?: string;
    },
  ): Promise<McpAuthorizeContextDto> {
    return this.mcpOAuthService.getAuthorizeContext(req.user!.id, query);
  }

  @Post("authorize/decision")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  async submitAuthorizeDecision(
    @Req() req: AuthenticatedRequest,
    @Body() dto: AuthorizeDecisionDto,
  ): Promise<{ redirectTo: string }> {
    return this.mcpOAuthService.submitAuthorizeDecision(req.user!.id, dto);
  }

  @Post("token")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @Header("Pragma", "no-cache")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "oauth:token", limit: 60, windowSeconds: 60 })
  @UseFilters(OAuthProtocolExceptionFilter)
  async exchangeToken(
    @Req() req: AuthenticatedRequest,
    @Headers("authorization") authorization?: string,
  ): Promise<OAuthTokenResponse> {
    const dto = (await RFC_TOLERANT_VALIDATION_PIPE.transform(req.body ?? {}, {
      type: "body",
      metatype: OAuthTokenRequestDto,
    })) as OAuthTokenRequestDto;
    return this.mcpOAuthService.exchangeToken(dto, authorization);
  }

  @Post("revoke")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @Header("Pragma", "no-cache")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "oauth:revoke", limit: 60, windowSeconds: 60 })
  @UseFilters(OAuthProtocolExceptionFilter)
  async revokeToken(
    @Req() req: AuthenticatedRequest,
    @Headers("authorization") authorization?: string,
  ): Promise<Record<string, never>> {
    const dto = (await RFC_TOLERANT_VALIDATION_PIPE.transform(req.body ?? {}, {
      type: "body",
      metatype: OAuthRevokeRequestDto,
    })) as OAuthRevokeRequestDto;
    return this.mcpOAuthService.revokeToken(dto, authorization);
  }
}
