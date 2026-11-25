import { proxyActivities, uuid4 } from "@temporalio/workflow";
import type { MainQueueActivities } from "../activities/main-queue.activities.js";
import type { RenderQueueActivities } from "../activities/render-queue.activities.js";
import type { EmailQueueActivities } from "../activities/email-queue.activities.js";
import type { WebhookQueueActivities } from "../activities/webhook-queue.activities.js";

export interface SystemPingWorkflowInput {
  correlationId?: string;
}

export interface SystemPingQueueProbeReport {
  queue: "main" | "render" | "email" | "webhooks";
  ok: true;
  workerPid: number;
  checkedAtIso: string;
  systemRoleCount?: number;
  storageProvider?: string;
  emailProvider?: string;
  billingEnabled?: boolean;
}

export interface SystemPingWorkflowResult {
  workflowVersion: "v1";
  correlationId: string;
  queues: Record<"main" | "render" | "email" | "webhooks", SystemPingQueueProbeReport>;
}

const DEFAULT_ACTIVITY_OPTIONS = {
  startToCloseTimeout: "10s",
  retry: {
    maximumAttempts: 3,
    initialInterval: "500ms",
    backoffCoefficient: 2,
  },
} as const;

const mainActivities = proxyActivities<Pick<MainQueueActivities, "probeMainQueue">>({
  ...DEFAULT_ACTIVITY_OPTIONS,
  taskQueue: "main",
});

const renderActivities = proxyActivities<Pick<RenderQueueActivities, "probeRenderQueue">>({
  ...DEFAULT_ACTIVITY_OPTIONS,
  taskQueue: "render",
});

const emailActivities = proxyActivities<Pick<EmailQueueActivities, "probeEmailQueue">>({
  ...DEFAULT_ACTIVITY_OPTIONS,
  taskQueue: "email",
});

const webhookActivities = proxyActivities<Pick<WebhookQueueActivities, "probeWebhooksQueue">>({
  ...DEFAULT_ACTIVITY_OPTIONS,
  taskQueue: "webhooks",
});

export async function systemPingWorkflowV1(
  input?: SystemPingWorkflowInput,
): Promise<SystemPingWorkflowResult> {
  const correlationId = input?.correlationId?.trim() || uuid4();

  const [main, render, email, webhooks] = await Promise.all([
    mainActivities.probeMainQueue(),
    renderActivities.probeRenderQueue(),
    emailActivities.probeEmailQueue(),
    webhookActivities.probeWebhooksQueue(),
  ]);

  return {
    workflowVersion: "v1",
    correlationId,
    queues: {
      main,
      render,
      email,
      webhooks,
    },
  };
}
