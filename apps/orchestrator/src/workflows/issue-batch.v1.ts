import { ParentClosePolicy, executeChild, proxyActivities, startChild } from "@temporalio/workflow";
import { deliverWebhookWorkflowV1 } from "./deliver-webhook.v1.js";
import { issueCredentialWorkflowV1 } from "./issue-credential.v1.js";

export interface IssueBatchWorkflowInput {
  organizationId: string;
  workspaceId: string;
  batchId: string;
  templateId?: string | null;
  isTest: boolean;
  itemsStorageKey: string;
}

interface StoredBatchItem {
  index: number;
  recipientName: string;
  recipientEmail: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative?: string;
  achievementImageUrl?: string;
  expiresAt?: string;
  customFields?: Record<string, string | number | boolean>;
  evidence?: Array<{ id?: string; name?: string; narrative?: string }>;
  sendRecipientEmail: boolean;
}

interface MainBatchActivitiesProxy {
  markBatchProcessingV1(input: { batchId: string }): Promise<{ totalCount: number }>;
  loadBatchSliceV1(input: {
    itemsStorageKey: string;
    offset: number;
    limit: number;
  }): Promise<StoredBatchItem[]>;
  signSingleBatchItemV1(input: {
    organizationId: string;
    workspaceId: string;
    batchId: string;
    templateId?: string | null;
    isTest: boolean;
    item: StoredBatchItem;
  }): Promise<{ credentialId: string; revision: number; sendRecipientEmail: boolean }>;
  finalizeBatchV1(input: {
    batchId: string;
    processedCount: number;
    failedCount: number;
    errors: Array<{ index: number; recipientEmail?: string; reason: string }>;
  }): Promise<{ status: string }>;
}

interface WebhookEnqueueActivitiesProxy {
  enqueueWebhookDeliveriesV1(input: {
    organizationId: string;
    workspaceId: string;
    eventType: "batch.completed";
    isTest: boolean;
    payload: Record<string, unknown>;
  }): Promise<string[]>;
}

const mainActivities = proxyActivities<MainBatchActivitiesProxy>({
  taskQueue: "main",
  startToCloseTimeout: "1m",
  retry: {
    initialInterval: "2s",
    maximumAttempts: 3,
  },
});

const webhookActivities = proxyActivities<WebhookEnqueueActivitiesProxy>({
  taskQueue: "webhooks",
  startToCloseTimeout: "30s",
  retry: {
    initialInterval: "2s",
    maximumAttempts: 3,
  },
});

const SLICE_SIZE = 25;

export async function issueBatchWorkflowV1(input: IssueBatchWorkflowInput): Promise<{
  batchId: string;
  status: string;
  processedCount: number;
  failedCount: number;
}> {
  const { totalCount } = await mainActivities.markBatchProcessingV1({ batchId: input.batchId });

  let processedCount = 0;
  let failedCount = 0;
  const errors: Array<{ index: number; recipientEmail?: string; reason: string }> = [];

  for (let offset = 0; offset < totalCount; offset += SLICE_SIZE) {
    const slice = await mainActivities.loadBatchSliceV1({
      itemsStorageKey: input.itemsStorageKey,
      offset,
      limit: SLICE_SIZE,
    });
    if (slice.length === 0) {
      break;
    }

    for (const item of slice) {
      try {
        const signed = await mainActivities.signSingleBatchItemV1({
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          batchId: input.batchId,
          templateId: input.templateId ?? null,
          isTest: input.isTest,
          item,
        });

        await executeChild(issueCredentialWorkflowV1, {
          taskQueue: "main",
          workflowId: `issue-credential:${signed.credentialId}:r${signed.revision}`,
          args: [
            {
              organizationId: input.organizationId,
              workspaceId: input.workspaceId,
              credentialId: signed.credentialId,
              revision: signed.revision,
              templateId: input.templateId ?? null,
              isTest: input.isTest,
              sendRecipientEmail: signed.sendRecipientEmail,
            },
          ],
        });

        processedCount += 1;
      } catch (err) {
        failedCount += 1;
        errors.push({
          index: item.index,
          recipientEmail: item.recipientEmail,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const finalized = await mainActivities.finalizeBatchV1({
    batchId: input.batchId,
    processedCount,
    failedCount,
    errors,
  });

  const deliveryIds = await webhookActivities.enqueueWebhookDeliveriesV1({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    eventType: "batch.completed",
    isTest: input.isTest,
    payload: {
      batchId: input.batchId,
      status: finalized.status,
      totalCount,
      processedCount,
      failedCount,
      isTest: input.isTest,
    },
  });

  for (const deliveryId of deliveryIds) {
    await startChild(deliverWebhookWorkflowV1, {
      taskQueue: "main",
      workflowId: `deliver-webhook:${deliveryId}`,
      args: [{ deliveryId }],
      parentClosePolicy: ParentClosePolicy.ABANDON,
    });
  }

  return {
    batchId: input.batchId,
    status: finalized.status,
    processedCount,
    failedCount,
  };
}
