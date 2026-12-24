import {
  Controller,
  HttpStatus,
  Logger,
  Post,
  Req,
  Res,
  UseGuards,
  type RawBodyRequest,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { MailWebhooksService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

/**
 * Inbound signed mail bounce & complaint webhook controller (F036 §4.5, Law #8 No-Throw).
 * Uses RawBodyRequest without a @Body() DTO so global ValidationPipe(forbidNonWhitelisted)
 * never rejects provider envelopes.
 */
@Controller("webhooks/mail")
export class MailWebhooksController {
  private readonly logger = new Logger(MailWebhooksController.name);

  constructor(private readonly mailWebhooksService: MailWebhooksService) {}

  @Post("resend")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "mail:resend-webhook", limit: 300, windowSeconds: 60 })
  async handleResendWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Res() res: Response,
  ): Promise<void> {
    try {
      const result = await this.mailWebhooksService.handleResendWebhook(req.rawBody, req.headers);
      res.status(result.httpStatus).json(result.body);
    } catch (err) {
      this.logger.error(
        `Unhandled Resend mail webhook failure: ${err instanceof Error ? err.message : String(err)}`,
      );
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        received: true,
        status: "failed",
        retryable: true,
      });
    }
  }

  @Post("ses")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "mail:ses-webhook", limit: 300, windowSeconds: 60 })
  async handleSesSnsWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Res() res: Response,
  ): Promise<void> {
    try {
      const result = await this.mailWebhooksService.handleSesSnsWebhook(req.rawBody, req.body);
      res.status(result.httpStatus).json(result.body);
    } catch (err) {
      this.logger.error(
        `Unhandled AWS SES SNS webhook failure: ${err instanceof Error ? err.message : String(err)}`,
      );
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        received: true,
        status: "failed",
        retryable: true,
      });
    }
  }
}
