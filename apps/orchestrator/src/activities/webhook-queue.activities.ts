import { Injectable } from "@nestjs/common";
import { BillingService, type QueueProbeReport } from "@credify/server";

@Injectable()
export class WebhookQueueActivities {
  constructor(private readonly billingService: BillingService) {}

  async probeWebhooksQueue(): Promise<QueueProbeReport> {
    return {
      queue: "webhooks",
      ok: true,
      workerPid: process.pid,
      checkedAtIso: new Date().toISOString(),
      billingEnabled: this.billingService.isBillingEnabled(),
    };
  }
}
