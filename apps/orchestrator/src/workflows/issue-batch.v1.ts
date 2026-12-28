import {
  ParentClosePolicy,
  continueAsNew,
  defineSignal,
  executeChild,
  proxyActivities,
  setHandler,
  startChild,
  workflowInfo,
} from "@temporalio/workflow";
import type { IssuanceBatchErrorItem } from "@credify/helpers";
import type { MainQueueActivities } from "../activities/main-queue.activities.js";
import type { WebhookQueueActivities } from "../activities/webhook-queue.activities.js";
import { deliverWebhookWorkflowV1 } from "./deliver-webhook.v1.js";
import { issueCredentialWorkflowV1 } from "./issue-credential.v1.js";

export const cancelBatchSignal = defineSignal("cancelBatch");

const mainActivities = proxyActivities<
  Pick<
    MainQueueActivities,
    | "markBatchProcessingV1"
    | "loadBatchSliceV1"
    | "signSingleBatchItemV1"
    | "recordBatchProgressV1"
    | "finalizeBatchV1"
    | "markBatchCancelledV1"
    | "appendBatchErrorsV1"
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

export interface IssueBatchWorkflowInput {
  organizationId: string;
  workspaceId: string;
  batchId: string;
  achievementId?: string | null;
  certificateDesignId?: string | null;
  badgeDesignId?: string | null;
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

/**
 * Clean v1.0 dual-artifact batch issuance workflow with cooperative `cancelBatch` signal
 * and continueAsNew support (F031 §4.4, CONSTITUTION.md Law #7).
 */
export async function issueBatchWorkflowV1(input: IssueBatchWorkflowInput): Promise<{
  batchId: string;
  status: string;
  totalCount: number;
  processedCount: number;
  failedCount: number;
}> {
  let cancelled = false;
  setHandler(cancelBatchSignal, () => {
    cancelled = true;
  });

  let offset = input.nextOffset ?? 0;
  let processedCount = input.processedCount ?? 0;
  let failedCount = input.failedCount ?? 0;
  const errors: IssuanceBatchErrorItem[] = Array.isArray(input.errors) ? [...input.errors] : [];

  let totalCount = input.totalCount ?? 0;
  if (offset === 0) {
    const started = await mainActivities.markBatchProcessingV1({ batchId: input.batchId });
    totalCount = started.totalCount;
  }

  let itemsProcessedInRun = 0;

  while (offset < totalCount) {
    if (cancelled) {
      await mainActivities.markBatchCancelledV1({
        batchId: input.batchId,
        processedCount,
        failedCount,
        errors,
      });
      return {
        batchId: input.batchId,
        status: "CANCELLED",
        totalCount,
        processedCount,
        failedCount,
      };
    }

    const slice = await mainActivities.loadBatchSliceV1({
      itemsStorageKey: input.itemsStorageKey,
      offset,
      limit: SLICE_SIZE,
    });
    if (slice.length === 0) {
      break;
    }

    for (let i = 0; i < slice.length; i += IN_SLICE_CONCURRENCY) {
      if (cancelled) {
        await mainActivities.markBatchCancelledV1({
          batchId: input.batchId,
          processedCount,
          failedCount,
          errors,
        });
        return {
          batchId: input.batchId,
          status: "CANCELLED",
          totalCount,
          processedCount,
          failedCount,
        };
      }

      let orgSuspended = false;
      const chunk = slice.slice(i, i + IN_SLICE_CONCURRENCY);
      const chunkResults = await Promise.all(
        chunk.map(async (item) => {
          try {
            const signed = await mainActivities.signSingleBatchItemV1({
              organizationId: input.organizationId,
              workspaceId: input.workspaceId,
              batchId: input.batchId,
              achievementId: input.achievementId ?? null,
              certificateDesignId: input.certificateDesignId ?? null,
              badgeDesignId: input.badgeDesignId ?? null,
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
                    certificateDesignId: signed.certificateDesignId,
                    badgeDesignId: signed.badgeDesignId,
                    isTest: input.isTest,
                    sendRecipientEmail: signed.sendRecipientEmail,
                    validFromIso: signed.validFromIso,
                  },
                ],
              });
            }

            return { ok: true as const, suspended: false as const };
          } catch (err) {
            const causeType =
              typeof err === "object" && err !== null && "cause" in err
                ? (err as { cause?: { type?: unknown } }).cause?.type
                : undefined;
            const errType =
              typeof err === "object" && err !== null && "type" in err
                ? (err as { type?: unknown }).type
                : undefined;
            const errMessage = err instanceof Error ? err.message : String(err);
            const suspended =
              causeType === "ORGANIZATION_SUSPENDED" ||
              errType === "ORGANIZATION_SUSPENDED" ||
              errMessage.includes("ORGANIZATION_SUSPENDED") ||
              errMessage.includes("has been suspended");
            return {
              ok: false as const,
              suspended,
              error: {
                index: item.index,
                recipientEmail: item.recipientEmail,
                reason: errMessage,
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
          errors.push(res.error);
          if (res.suspended) {
            orgSuspended = true;
          }
        }
      }

      if (orgSuspended) {
        const finalized = await mainActivities.finalizeBatchV1({
          batchId: input.batchId,
          processedCount,
          failedCount,
          errors,
        });
        return {
          batchId: input.batchId,
          status: finalized.status,
          totalCount,
          processedCount,
          failedCount,
        };
      }
    }

    offset += slice.length;
    itemsProcessedInRun += slice.length;

    await mainActivities.recordBatchProgressV1({
      batchId: input.batchId,
      processedCount,
      failedCount,
    });

    if (cancelled) {
      await mainActivities.markBatchCancelledV1({
        batchId: input.batchId,
        processedCount,
        failedCount,
        errors,
      });
      return {
        batchId: input.batchId,
        status: "CANCELLED",
        totalCount,
        processedCount,
        failedCount,
      };
    }

    if (
      offset < totalCount &&
      (workflowInfo().continueAsNewSuggested || itemsProcessedInRun >= ITEMS_PER_CONTINUE_AS_NEW)
    ) {
      if (errors.length > 0) {
        await mainActivities.appendBatchErrorsV1({
          organizationId: input.organizationId,
          batchId: input.batchId,
          errors,
        });
      }
      return continueAsNew<typeof issueBatchWorkflowV1>({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        batchId: input.batchId,
        achievementId: input.achievementId ?? null,
        certificateDesignId: input.certificateDesignId ?? null,
        badgeDesignId: input.badgeDesignId ?? null,
        isTest: input.isTest,
        itemsStorageKey: input.itemsStorageKey,
        totalCount,
        nextOffset: offset,
        processedCount,
        failedCount,
        errors: [],
      });
    }
  }

  if (cancelled) {
    await mainActivities.markBatchCancelledV1({
      batchId: input.batchId,
      processedCount,
      failedCount,
      errors,
    });
    return {
      batchId: input.batchId,
      status: "CANCELLED",
      totalCount,
      processedCount,
      failedCount,
    };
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
      workflowExecutionTimeout: "36h",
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
