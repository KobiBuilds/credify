import { Controller, Get, Head, HttpCode, HttpStatus, UseGuards } from "@nestjs/common";
import { resolveAppVersion } from "@credify/helpers";
import { sanitizeIssuerProfileUrl } from "@credify/server";
import { AuthRateLimit } from "./common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "./common/guards/auth-rate-limit.guard.js";

@Controller()
@UseGuards(AuthRateLimitGuard)
@AuthRateLimit({ bucket: "public:api-root", limit: 300, windowSeconds: 60 })
export class ApiRootController {
  private buildPayload(): {
    service: string;
    status: "ok";
    version: string;
    docsUrl?: string;
  } {
    const docsUrl = sanitizeIssuerProfileUrl(
      process.env.FRONTEND_URL?.trim() || process.env.MAIN_URL?.trim(),
    );
    return {
      service: "credify-backend",
      status: "ok",
      version: resolveAppVersion(),
      ...(docsUrl ? { docsUrl } : {}),
    };
  }

  @Get()
  @HttpCode(HttpStatus.OK)
  getRoot() {
    return this.buildPayload();
  }

  @Head()
  @HttpCode(HttpStatus.OK)
  headRoot(): void {
    // Express/Nest automatically sends 200 OK with security and rate-limit headers and empty body for HEAD.
  }
}
