import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from "@nestjs/common";
import type { VerificationResultDto } from "@credify/helpers";
import { VerifierService, VerifyCredentialDto } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("verify")
export class VerifyController {
  constructor(private readonly verifierService: VerifierService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public-verify-json", limit: 60, windowSeconds: 60 })
  async verifyJson(@Body() dto: VerifyCredentialDto): Promise<VerificationResultDto> {
    return this.verifierService.verifyJsonCredential(dto.credential);
  }
}
