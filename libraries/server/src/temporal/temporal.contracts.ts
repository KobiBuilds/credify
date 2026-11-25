export const TEMPORAL_TASK_QUEUES = {
  MAIN: "main",
  RENDER: "render",
  EMAIL: "email",
  WEBHOOKS: "webhooks",
} as const;

export type TemporalTaskQueue = (typeof TEMPORAL_TASK_QUEUES)[keyof typeof TEMPORAL_TASK_QUEUES];

export const SYSTEM_PING_WORKFLOW_V1 = "systemPingWorkflowV1" as const;

export const MAX_TEMPORAL_PAYLOAD_BYTES = 65_536;

export interface SystemPingInput {
  correlationId?: string;
}

export interface QueueProbeReport {
  queue: TemporalTaskQueue;
  ok: true;
  workerPid: number;
  checkedAtIso: string;
  systemRoleCount?: number;
  storageProvider?: string;
  emailProvider?: string;
  billingEnabled?: boolean;
}

export interface SystemPingResult {
  workflowVersion: "v1";
  correlationId: string;
  queues: Record<TemporalTaskQueue, QueueProbeReport>;
}
