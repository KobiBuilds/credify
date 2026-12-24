import { Injectable } from "@nestjs/common";
import { ApplicationFailure } from "@temporalio/common";
import {
  BillingService,
  OrganizationSuspendedError,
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
    try {
      return await this.webhooksService.enqueueDeliveriesForEvent(input);
    } catch (err) {
      if (err instanceof OrganizationSuspendedError) {
        throw ApplicationFailure.nonRetryable(err.message, "ORGANIZATION_SUSPENDED");
      }
      throw err;
    }
  }

  async deliverWebhookAttemptV1(input: {
    deliveryId: string;
    attemptNumber: number;
    nextAttemptDelayMs: number | null;
  }): Promise<WebhookAttemptResult> {
    const nextAttemptAt =
      input.nextAttemptDelayMs !== null ? new Date(Date.now() + input.nextAttemptDelayMs) : null;
    try {
      return await this.webhooksService.deliverAttempt(
        input.deliveryId,
        input.attemptNumber,
        nextAttemptAt,
      );
    } catch (err) {
      if (err instanceof OrganizationSuspendedError) {
        throw ApplicationFailure.nonRetryable(err.message, "ORGANIZATION_SUSPENDED");
      }
      throw err;
    }
  }
}
