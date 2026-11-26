import {
  Controller,
  Headers,
  HttpStatus,
  Logger,
  Post,
  Req,
  Res,
  type RawBodyRequest,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { BillingService } from "@credify/server";

@Controller("webhooks")
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(private readonly billingService: BillingService) {}

  @Post("stripe")
  async handleStripeWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers("stripe-signature") signatureHeader: string | string[] | undefined,
    @Res() res: Response,
  ): Promise<void> {
    try {
      const signature = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
      const result = await this.billingService.handleStripeWebhook(req.rawBody, signature);
      res.status(result.httpStatus).json(result.body);
    } catch (err) {
      this.logger.error(
        `Unhandled Stripe webhook controller failure: ${err instanceof Error ? err.message : String(err)}`,
      );
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        received: true,
        status: "failed",
        retryable: true,
      });
    }
  }
}
