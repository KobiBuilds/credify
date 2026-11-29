import {
  ParentClosePolicy,
  continueAsNew,
  executeChild,
  proxyActivities,
  startChild,
  workflowInfo,
} from "@temporalio/workflow";
import type { IssuanceBatchErrorItem } from "@credify/helpers";
import type { MainQueueActivities } from "../activities/main-queue.activities.js";
import type { WebhookQueueActivities } from "../activities/webhook-queue.activities.js";
import { deliverWebhookWorkflowV1 } from "./deliver-webhook.v1.js";
import { issueCredentialWorkflowV1 } from "./issue-credential.v1.js";

const mainActivities = proxyActivities<
  Pick<
    MainQueueActivities,
    | "markBatchProcessingV1"
    | "loadBatchSliceV2"
    | "signSingleBatchItemV2"
    | "recordBatchProgressV1"
    | "finalizeBatchV1"
  >
>({
  taskQueue: "main",
  startToCloseTimeout: "5m",
  retry: {
    maximumAttempts: 3,
    initialInterval: "1s",
    backoffCoefficient: 2,
  },
});

const webhookActivities = proxyActivities<
  Pick<WebhookQueueActivities, "enqueueWebhookDeliveriesV1">
>({
  taskQueue: "webhooks",
  startToCloseTimeout: "2m",
  retry: {
    maximumAttempts: 3,
    initialInterval: "1s",
    backoffCoefficient: 2,
  },
});

export interface IssueBatchWorkflowV3Input {
  organizationId: string;
  workspaceId: string;
  batchId: string;
  templateId?: string | null;
  isTest: boolean;
  itemsStorageKey: string;
  totalCount?: number;
  nextOffset?: number;
  processedCount?: number;
  failedCount?: number;
  errors?: IssuanceBatchErrorItem[];
}

const SLICE_SIZE = 25;
const IN_SLICE_CONCURRENCY = 5;
const ITEMS_PER_CONTINUE_AS_NEW = 200;
const MAX_CARRIED_ERRORS = 100;

/**
 * Versioned V3 batch issuance workflow for historical migrations, externalId deduplication,
 * and pre-revoked imports (F015, CONSTITUTION.md Law #7).
 * Leaves issueBatchWorkflowV1, issueBatchWorkflowV2, issueCredentialWorkflowV1,
 * loadBatchSliceV1, and signSingleBatchItemV1 100% immutable.
 */
export async function issueBatchWorkflowV3(input: IssueBatchWorkflowV3Input): Promise<{
  batchId: string;
  status: string;
  totalCount: number;
  processedCount: number;
  failedCount: number;
}> {
  let offset = input.nextOffset ?? 0;
  let processedCount = input.processedCount ?? 0;
  let failedCount = input.failedCount ?? 0;
  const errors: IssuanceBatchErrorItem[] = Array.isArray(input.errors)
    ? input.errors.slice(0, MAX_CARRIED_ERRORS)
    : [];

  let totalCount = input.totalCount ?? 0;
  if (offset === 0) {
    const started = await mainActivities.markBatchProcessingV1({ batchId: input.batchId });
    totalCount = started.totalCount;
  }

  let itemsProcessedInRun = 0;

  while (offset < totalCount) {
    const slice = await mainActivities.loadBatchSliceV2({
      itemsStorageKey: input.itemsStorageKey,
      offset,
      limit: SLICE_SIZE,
    });
    if (slice.length === 0) {
      break;
    }

    for (let i = 0; i < slice.length; i += IN_SLICE_CONCURRENCY) {
      const chunk = slice.slice(i, i + IN_SLICE_CONCURRENCY);
      const chunkResults = await Promise.all(
        chunk.map(async (item) => {
          try {
            const signed = await mainActivities.signSingleBatchItemV2({
              organizationId: input.organizationId,
              workspaceId: input.workspaceId,
              batchId: input.batchId,
              templateId: input.templateId ?? null,
              isTest: input.isTest,
              item,
            });

            if (!signed.skipChildWorkflow) {
              await executeChild(issueCredentialWorkflowV1, {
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
            }

            return { ok: true as const };
          } catch (err) {
            return {
              ok: false as const,
              error: {
                index: item.index,
                recipientEmail: item.recipientEmail,
                reason: err instanceof Error ? err.message : String(err),
              },
            };
          }
        }),
      );

      for (const res of chunkResults) {
        if (res.ok) {
          processedCount += 1;
        } else {
          failedCount += 1;
          if (errors.length < MAX_CARRIED_ERRORS) {
            errors.push(res.error);
          }
        }
      }
    }

    offset += slice.length;
    itemsProcessedInRun += slice.length;

    await mainActivities.recordBatchProgressV1({
      batchId: input.batchId,
      processedCount,
      failedCount,
    });

    if (
      offset < totalCount &&
      (workflowInfo().continueAsNewSuggested || itemsProcessedInRun >= ITEMS_PER_CONTINUE_AS_NEW)
    ) {
      return continueAsNew<typeof issueBatchWorkflowV3>({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        batchId: input.batchId,
        templateId: input.templateId ?? null,
        isTest: input.isTest,
        itemsStorageKey: input.itemsStorageKey,
        totalCount,
        nextOffset: offset,
        processedCount,
        failedCount,
        errors: errors.slice(0, MAX_CARRIED_ERRORS),
      });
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
    totalCount,
    processedCount,
    failedCount,
  };
}
