import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import type { PublicPlaygroundStarterItemDto } from "@credify/helpers";
import { PlaygroundPreviewDto, PlaygroundService, PublicPortalService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("public/playground")
@UseGuards(AuthRateLimitGuard)
export class PublicPlaygroundController {
  constructor(
    private readonly playgroundService: PlaygroundService,
    private readonly publicPortalService: PublicPortalService,
  ) {}

  private async assertPlatformHost(
    hostHeader: string | undefined,
    forwardedPortalHost: string | undefined,
    portalSecret: string | undefined,
    res: Response,
  ): Promise<void> {
    res.vary("Host").vary("X-Credify-Portal-Host");
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );
    const context = await this.publicPortalService.resolveHostContext(effectiveHost, {
      enforceQuarantine: true,
    });
    if (context.isCustomDomain) {
      throw new NotFoundException("Playground is unavailable on custom domains.");
    }
  }

  @Get("starters")
  @AuthRateLimit({ bucket: "playground:starters", limit: 120, windowSeconds: 60 })
  async listStarters(
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ items: PublicPlaygroundStarterItemDto[] }> {
    await this.assertPlatformHost(hostHeader, forwardedPortalHost, portalSecret, res);
    return { items: this.playgroundService.listStarters() };
  }

  @Get("starters/:key/thumbnail")
  @AuthRateLimit({ bucket: "playground:thumbnail", limit: 180, windowSeconds: 60 })
  async getStarterThumbnail(
    @Param("key") key: string,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    await this.assertPlatformHost(hostHeader, forwardedPortalHost, portalSecret, res);
    const png = this.playgroundService.getStarterThumbnail(key);
    res
      .status(HttpStatus.OK)
      .setHeader("Content-Type", "image/png")
      .setHeader("Cache-Control", "public, max-age=86400")
      .setHeader("Cross-Origin-Resource-Policy", "cross-origin")
      .setHeader("X-Content-Type-Options", "nosniff")
      .send(png);
  }

  @Post("preview")
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit({
    bucket: "playground:preview",
    limit: 15,
    limitEnvVar: "TRY_PLAYGROUND_RENDERS_PER_IP_MIN",
    windowSeconds: 60,
  })
  async renderPreview(
    @Body() dto: PlaygroundPreviewDto,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    await this.assertPlatformHost(hostHeader, forwardedPortalHost, portalSecret, res);
    const png = await this.playgroundService.renderPreviewPng(dto);
    res
      .status(HttpStatus.OK)
      .setHeader("Content-Type", "image/png")
      .setHeader("Cache-Control", "no-store")
      .setHeader("X-Content-Type-Options", "nosniff")
      .send(png);
  }
}
