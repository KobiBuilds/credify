import { proxyActivities } from "@temporalio/workflow";

export interface FlushBillingMetersWorkflowInput {
  includeActiveHostedSnapshot?: boolean;
  snapshotBucketKey?: string;
  batchSize?: number;
}

export interface FlushBillingMetersWorkflowResult {
  billingEnabled: boolean;
  reportedCount: number;
  failedCount: number;
  snapshotsQueued: number;
}

interface BillingMeterMainActivities {
  snapshotActiveHostedCredentialsMeterV1(input: {
    snapshotBucketKey?: string;
  }): Promise<{ billingEnabled: boolean; snapshotsQueued: number }>;
  flushPendingBillingMeterEventsV1(input: {
    batchSize?: number;
  }): Promise<{ billingEnabled: boolean; reportedCount: number; failedCount: number }>;
}

const mainActivities = proxyActivities<BillingMeterMainActivities>({
  taskQueue: "main",
  startToCloseTimeout: "5 minutes",
  retry: {
    initialInterval: "2s",
    backoffCoefficient: 2,
    maximumInterval: "30s",
    maximumAttempts: 5,
  },
});

export async function flushBillingMetersWorkflowV1(
  input: FlushBillingMetersWorkflowInput = {},
): Promise<FlushBillingMetersWorkflowResult> {
  let snapshotsQueued = 0;

  if (input.includeActiveHostedSnapshot) {
    const snap = await mainActivities.snapshotActiveHostedCredentialsMeterV1({
      snapshotBucketKey: input.snapshotBucketKey,
    });
    if (!snap.billingEnabled) {
      return {
        billingEnabled: false,
        reportedCount: 0,
        failedCount: 0,
        snapshotsQueued: 0,
      };
    }
    snapshotsQueued = snap.snapshotsQueued;
  }

  const flushed = await mainActivities.flushPendingBillingMeterEventsV1({
    batchSize: input.batchSize,
  });

  return {
    billingEnabled: flushed.billingEnabled,
    reportedCount: flushed.reportedCount,
    failedCount: flushed.failedCount,
    snapshotsQueued,
  };
}
