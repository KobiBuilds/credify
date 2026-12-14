import {
  All,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { OBV3_OAUTH_SCOPES, type GetOpenBadgeCredentialsResponseDto } from "@credify/helpers";
import {
  ListObv3HostCredentialsQueryDto,
  Obv3ApiException,
  Obv3HostApiService,
} from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { Obv3ApiExceptionFilter } from "./obv3-api-exception.filter.js";
import {
  Obv3OAuthGuard,
  RequireObv3OAuthScope,
  type Obv3AuthenticatedRequest,
} from "./obv3-oauth.guard.js";

@Controller("ims/ob/v3p0")
@UseFilters(Obv3ApiExceptionFilter)
export class Obv3HostApiController {
  constructor(private readonly obv3HostApiService: Obv3HostApiService) {}

  @Get("discovery")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "obv3:discovery", limit: 120, windowSeconds: 60 })
  getDiscovery(): Record<string, unknown> {
    return this.obv3HostApiService.getDiscoveryDocument();
  }

  @Get("credentials")
  @UseGuards(Obv3OAuthGuard, AuthRateLimitGuard)
  @RequireObv3OAuthScope(OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY)
  @AuthRateLimit({ bucket: "obv3:credentials:read", limit: 120, windowSeconds: 60 })
  async listCredentials(
    @Req() req: Obv3AuthenticatedRequest,
    @Query() query: ListObv3HostCredentialsQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GetOpenBadgeCredentialsResponseDto> {
    const result = await this.obv3HostApiService.listCredentials(req.obv3Auth!, query);
    res.setHeader("X-Total-Count", String(result.totalCount));
    if (result.linkHeader) {
      res.setHeader("Link", result.linkHeader);
    }
    return result.body;
  }

  @Post("credentials")
  @UseGuards(Obv3OAuthGuard, AuthRateLimitGuard)
  @RequireObv3OAuthScope(OBV3_OAUTH_SCOPES.CREDENTIAL_UPSERT)
  @AuthRateLimit({ bucket: "obv3:credentials:upsert", limit: 60, windowSeconds: 60 })
  async upsertCredential(
    @Req() req: Obv3AuthenticatedRequest,
    @Headers("content-type") contentType: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.obv3HostApiService.upsertCredential(
      req.obv3Auth!,
      req.body,
      contentType,
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (result.contentType === "text/plain" && typeof result.body === "string") {
      // Compact JWS characters ([A-Za-z0-9_.-]) are RFC 3986 unreserved, so
      // encodeURIComponent is byte-for-byte lossless while preventing reflected XSS.
      res
        .status(result.httpStatus)
        .setHeader("Content-Type", "text/plain; charset=utf-8")
        .send(encodeURIComponent(result.body));
      return;
    }
    res.status(result.httpStatus).json(result.body);
  }

  @Get("profile")
  @UseGuards(Obv3OAuthGuard, AuthRateLimitGuard)
  @RequireObv3OAuthScope(OBV3_OAUTH_SCOPES.PROFILE_READONLY)
  @AuthRateLimit({ bucket: "obv3:profile:read", limit: 120, windowSeconds: 60 })
  async getProfile(@Req() req: Obv3AuthenticatedRequest): Promise<Record<string, unknown>> {
    return this.obv3HostApiService.getProfile(req.obv3Auth!);
  }

  @Put("profile")
  @UseGuards(Obv3OAuthGuard, AuthRateLimitGuard)
  @RequireObv3OAuthScope(OBV3_OAUTH_SCOPES.PROFILE_UPDATE)
  @AuthRateLimit({ bucket: "obv3:profile:update", limit: 30, windowSeconds: 60 })
  async updateProfile(@Req() req: Obv3AuthenticatedRequest): Promise<Record<string, unknown>> {
    return this.obv3HostApiService.putProfile(req.obv3Auth!, req.body);
  }

  @All("discovery")
  discoveryMethodNotAllowed(@Res() res: Response): never {
    res.setHeader("Allow", "GET, HEAD, OPTIONS");
    throw new Obv3ApiException(
      HttpStatus.METHOD_NOT_ALLOWED,
      "Method not allowed on /ims/ob/v3p0/discovery.",
      { codeMajor: "unsupported", minorCode: "invalid_method" },
    );
  }

  @All("credentials")
  credentialsMethodNotAllowed(@Res() res: Response): never {
    res.setHeader("Allow", "GET, POST, HEAD, OPTIONS");
    throw new Obv3ApiException(
      HttpStatus.METHOD_NOT_ALLOWED,
      "Method not allowed on /ims/ob/v3p0/credentials.",
      { codeMajor: "unsupported", minorCode: "invalid_method" },
    );
  }

  @All("profile")
  profileMethodNotAllowed(@Res() res: Response): never {
    res.setHeader("Allow", "GET, PUT, HEAD, OPTIONS");
    throw new Obv3ApiException(
      HttpStatus.METHOD_NOT_ALLOWED,
      "Method not allowed on /ims/ob/v3p0/profile.",
      { codeMajor: "unsupported", minorCode: "invalid_method" },
    );
  }
}
