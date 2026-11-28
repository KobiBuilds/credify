import { Injectable } from "@nestjs/common";
import {
  BillingService,
  WebhooksService,
  type EnqueueWebhookDeliveriesInput,
  type QueueProbeReport,
  type WebhookAttemptResult,
} from "@credify/server";

@Injectable()
export class WebhookQueueActivities {
  constructor(
    private readonly billingService: BillingService,
    private readonly webhooksService: WebhooksService,
  ) {}

  async probeWebhooksQueue(): Promise<QueueProbeReport> {
    return {
      queue: "webhooks",
      ok: true,
      workerPid: process.pid,
      checkedAtIso: new Date().toISOString(),
      billingEnabled: this.billingService.isBillingEnabled(),
    };
  }

  async enqueueWebhookDeliveriesV1(input: EnqueueWebhookDeliveriesInput): Promise<string[]> {
    return this.webhooksService.enqueueDeliveriesForEvent(input);
  }

  async deliverWebhookAttemptV1(input: {
    deliveryId: string;
    attemptNumber: number;
    nextAttemptDelayMs: number | null;
  }): Promise<WebhookAttemptResult> {
    const nextAttemptAt =
      input.nextAttemptDelayMs !== null ? new Date(Date.now() + input.nextAttemptDelayMs) : null;
    return this.webhooksService.deliverAttempt(
      input.deliveryId,
      input.attemptNumber,
      nextAttemptAt,
    );
  }
}
