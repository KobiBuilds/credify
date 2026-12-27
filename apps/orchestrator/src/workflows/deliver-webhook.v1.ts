import { proxyActivities, sleep } from "@temporalio/workflow";

export interface DeliverWebhookWorkflowInput {
  deliveryId: string;
}

interface WebhookAttemptResult {
  deliveryId: string;
  delivered: boolean;
  retryable: boolean;
  httpStatus: number | null;
  errorMessage: string | null;
}

interface WebhookDeliveryActivitiesProxy {
  deliverWebhookAttemptV1(input: {
    deliveryId: string;
    attemptNumber: number;
    nextAttemptDelayMs: number | null;
  }): Promise<WebhookAttemptResult>;
}

const webhookActivities = proxyActivities<WebhookDeliveryActivitiesProxy>({
  taskQueue: "webhooks",
  startToCloseTimeout: "30s",
  retry: {
    maximumAttempts: 1,
  },
});

const BACKOFF_DELAYS_MS = [
  10_000, 60_000, 300_000, 900_000, 3_600_000, 10_800_000, 21_600_000, 43_200_000,
] as const;

export async function deliverWebhookWorkflowV1(
  input: DeliverWebhookWorkflowInput,
): Promise<{ delivered: boolean; attempts: number; httpStatus: number | null }> {
  const maxAttempts = BACKOFF_DELAYS_MS.length + 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const nextDelayMs = attempt < maxAttempts ? (BACKOFF_DELAYS_MS[attempt - 1] ?? null) : null;
    const outcome = await webhookActivities.deliverWebhookAttemptV1({
      deliveryId: input.deliveryId,
      attemptNumber: attempt,
      nextAttemptDelayMs: nextDelayMs,
    });

    if (outcome.delivered || !outcome.retryable || nextDelayMs === null) {
      return {
        delivered: outcome.delivered,
        attempts: attempt,
        httpStatus: outcome.httpStatus,
      };
    }

    await sleep(nextDelayMs);
  }

  return { delivered: false, attempts: maxAttempts, httpStatus: null };
}
