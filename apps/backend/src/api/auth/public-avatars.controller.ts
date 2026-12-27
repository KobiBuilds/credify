import { Controller, Get, Param, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { AuthService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";

const AVATAR_CSP = "default-src 'none'; img-src 'self' data:; sandbox";

@Controller("public/avatars")
export class PublicAvatarsController {
  constructor(private readonly authService: AuthService) {}

  @Get(":userId/:fileName")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public:user-avatar", limit: 180, windowSeconds: 60 })
  async getPublicAvatar(
    @Param("userId", new ParseEntityIdPipe("usr")) userId: string,
    @Param("fileName") fileName: string,
    @Res() res: Response,
  ): Promise<void> {
    const avatar = await this.authService.getPublicAvatar(userId, fileName);

    res
      .status(200)
      .setHeader("Content-Type", avatar.contentType)
      .setHeader("Cache-Control", "public, max-age=31536000, immutable")
      .setHeader("Content-Security-Policy", AVATAR_CSP)
      .setHeader("X-Content-Type-Options", "nosniff")
      .setHeader("Cross-Origin-Resource-Policy", "cross-origin")
      .send(avatar.body);
  }
}
