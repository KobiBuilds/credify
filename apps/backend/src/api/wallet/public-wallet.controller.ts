import { Controller, Get, Headers, Param, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { WalletPassService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("public/credentials/:id/wallet")
@UseGuards(AuthRateLimitGuard)
export class PublicWalletController {
  constructor(private readonly walletPassService: WalletPassService) {}

  @Get("apple")
  @AuthRateLimit({ bucket: "wallet:apple", limit: 60, windowSeconds: 60 })
  async downloadApplePass(
    @Param("id") id: string,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    res.vary("Host").vary("X-Credify-Portal-Host");
    res.setHeader("Cache-Control", "private, no-store");
    const result = await this.walletPassService.downloadApplePass(
      id,
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );

    if (result.visibility !== "PUBLIC" || !result.searchEngineIndexing) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }
    res.setHeader("Content-Type", "application/vnd.apple.pkpass");
    res.setHeader("Content-Disposition", `attachment; filename="${result.filename}"`);
    res.setHeader("Last-Modified", result.updatedAt.toUTCString());
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(200).send(result.buffer);
  }

  @Get("google")
  @AuthRateLimit({ bucket: "wallet:google", limit: 60, windowSeconds: 60 })
  async redirectGoogleWallet(
    @Param("id") id: string,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    res.vary("Host").vary("X-Credify-Portal-Host");
    res.setHeader("Cache-Control", "private, no-store");
    const { redirectUrl, visibility, searchEngineIndexing } =
      await this.walletPassService.buildGoogleWalletRedirect(
        id,
        hostHeader,
        forwardedPortalHost,
        portalSecret,
      );

    if (visibility !== "PUBLIC" || !searchEngineIndexing) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }
    res.redirect(302, redirectUrl);
  }
}
