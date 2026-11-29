import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import type { RecordAnalyticsEventResponseDto } from "@credify/helpers";
import { AnalyticsService, RecordAnalyticsEventDto } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("public/analytics")
@UseGuards(AuthRateLimitGuard)
export class PublicAnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Post("events")
  @HttpCode(HttpStatus.ACCEPTED)
  @AuthRateLimit({ bucket: "public:analytics:events", limit: 120, windowSeconds: 60 })
  async recordEvent(
    @Body() dto: RecordAnalyticsEventDto,
    @Req() req: Request,
    @Headers("user-agent") userAgent: string | undefined,
    @Headers("purpose") purpose: string | undefined,
    @Headers("sec-purpose") secPurpose: string | undefined,
  ): Promise<RecordAnalyticsEventResponseDto> {
    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    return this.analyticsService.recordPublicEvent(dto, {
      clientIp,
      userAgent,
      purpose,
      secPurpose,
    });
  }
}
