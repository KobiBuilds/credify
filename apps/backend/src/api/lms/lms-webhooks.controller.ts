import {
  Controller,
  Headers,
  HttpStatus,
  Logger,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
  type RawBodyRequest,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { LmsConnectorService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

/**
 * Inbound LMS Completion Webhook Controller (F016 §4.3, Law #8 No-Throw Discipline).
 * Reads @Req() rawBody without class-validator DTOs so extra LMS fields never trigger
 * ValidationPipe 400s ahead of signature verification & try/catch handling.
 */
@Controller("lms/webhooks")
@UseGuards(AuthRateLimitGuard)
export class LmsWebhooksController {
  private readonly logger = new Logger(LmsWebhooksController.name);

  constructor(private readonly lmsConnectorService: LmsConnectorService) {}

  @Post(":ruleId")
  @AuthRateLimit({ bucket: "lms:webhook", limit: 300, windowSeconds: 60 })
  async handleCompletionWebhook(
    @Param("ruleId") ruleId: string,
    @Req() req: RawBodyRequest<Request>,
    @Headers("x-credify-lms-signature") signatureHeader: string | string[] | undefined,
    @Res() res: Response,
  ): Promise<void> {
    try {
      const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
      const rawBody =
        req.rawBody ??
        (req.body && typeof req.body === "object"
          ? Buffer.from(JSON.stringify(req.body), "utf8")
          : undefined);
      const outcome = await this.lmsConnectorService.handleCompletionWebhook(
        ruleId,
        rawBody,
        signature,
      );
      res.status(outcome.httpStatus).json(outcome.body);
    } catch (err) {
      this.logger.error(
        `Unhandled LMS webhook controller failure: ${err instanceof Error ? err.message : String(err)}`,
      );
      res.status(HttpStatus.OK).json({
        received: true,
        status: "FAILED",
      });
    }
  }
}
