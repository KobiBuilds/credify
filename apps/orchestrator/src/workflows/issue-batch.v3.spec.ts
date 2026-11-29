import { beforeEach, describe, expect, it, vi } from "vitest";

const mockMarkBatchProcessingV1 = vi.fn();
const mockLoadBatchSliceV2 = vi.fn();
const mockSignSingleBatchItemV2 = vi.fn();
const mockRecordBatchProgressV1 = vi.fn();
const mockFinalizeBatchV1 = vi.fn();
const mockEnqueueWebhookDeliveriesV1 = vi.fn();
const mockExecuteChild = vi.fn();
const mockStartChild = vi.fn();
const mockContinueAsNew = vi.fn();
const mockWorkflowInfo = vi.fn();

vi.mock("@temporalio/workflow", () => ({
  ParentClosePolicy: { ABANDON: 2 },
  proxyActivities: ({ taskQueue }: { taskQueue: string }) => {
    if (taskQueue === "webhooks") {
      return {
        enqueueWebhookDeliveriesV1: (...args: unknown[]) => mockEnqueueWebhookDeliveriesV1(...args),
      };
    }
    return {
      markBatchProcessingV1: (...args: unknown[]) => mockMarkBatchProcessingV1(...args),
      loadBatchSliceV2: (...args: unknown[]) => mockLoadBatchSliceV2(...args),
      signSingleBatchItemV2: (...args: unknown[]) => mockSignSingleBatchItemV2(...args),
      recordBatchProgressV1: (...args: unknown[]) => mockRecordBatchProgressV1(...args),
      finalizeBatchV1: (...args: unknown[]) => mockFinalizeBatchV1(...args),
    };
  },
  executeChild: (...args: unknown[]) => mockExecuteChild(...args),
  startChild: (...args: unknown[]) => mockStartChild(...args),
  continueAsNew: (...args: unknown[]) => mockContinueAsNew(...args),
  workflowInfo: () => mockWorkflowInfo(),
}));

import { issueBatchWorkflowV3 } from "./issue-batch.v3.js";

describe("F015 issueBatchWorkflowV3 historical & pre-revoked orchestration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWorkflowInfo.mockReturnValue({ continueAsNewSuggested: false });
    mockRecordBatchProgressV1.mockResolvedValue(undefined);
    mockExecuteChild.mockResolvedValue(undefined);
    mockStartChild.mockResolvedValue(undefined);
    mockEnqueueWebhookDeliveriesV1.mockResolvedValue([]);
    mockFinalizeBatchV1.mockResolvedValue({ status: "COMPLETED" });
  });

  it("skips child workflows and credential.issued webhooks for pre-revoked and deduplicated items while dispatching active items (AC-2, AC-4)", async () => {
    mockMarkBatchProcessingV1.mockResolvedValue({ totalCount: 3 });
    mockLoadBatchSliceV2.mockImplementation(async ({ offset }: { offset: number }) => {
      if (offset > 0) return [];
      return [
        {
          index: 0,
          recipientName: "Active Learner",
          recipientEmail: "active@acme.edu",
          achievementName: "Legacy Track",
          achievementDescription: "Imported active credential",
          externalId: "ext-active",
          issuedAt: "2023-01-10T00:00:00.000Z",
          sendRecipientEmail: false,
        },
        {
          index: 1,
          recipientName: "Revoked Learner",
          recipientEmail: "revoked@acme.edu",
          achievementName: "Legacy Track",
          achievementDescription: "Imported pre-revoked credential",
          externalId: "ext-revoked",
          issuedAt: "2023-01-10T00:00:00.000Z",
          revokedAt: "2023-02-10T00:00:00.000Z",
          revocationReason: "Historical revocation",
          sendRecipientEmail: false,
        },
        {
          index: 2,
          recipientName: "Deduped Learner",
          recipientEmail: "dedup@acme.edu",
          achievementName: "Legacy Track",
          achievementDescription: "Already migrated",
          externalId: "ext-dedup",
          issuedAt: "2023-01-10T00:00:00.000Z",
          sendRecipientEmail: false,
        },
      ];
    });

    mockSignSingleBatchItemV2.mockImplementation(async ({ item }: { item: { index: number } }) => {
      if (item.index === 0) {
        return {
          credentialId: "cred-active",
          revision: 1,
          sendRecipientEmail: false,
          skipChildWorkflow: false,
          deduplicated: false,
          status: "ACTIVE",
        };
      }
      if (item.index === 1) {
        return {
          credentialId: "cred-revoked",
          revision: 1,
          sendRecipientEmail: false,
          skipChildWorkflow: true,
          deduplicated: false,
          status: "REVOKED",
        };
      }
      return {
        credentialId: "cred-dedup",
        revision: 1,
        sendRecipientEmail: false,
        skipChildWorkflow: true,
        deduplicated: true,
        status: "ACTIVE",
      };
    });

    const result = await issueBatchWorkflowV3({
      organizationId: "org-1",
      workspaceId: "ws-1",
      batchId: "batch-f015-1",
      templateId: null,
      isTest: false,
      itemsStorageKey: "batches/org-1/batch-f015-1/items.json",
    });

    expect(result).toEqual({
      batchId: "batch-f015-1",
      status: "COMPLETED",
      totalCount: 3,
      processedCount: 3,
      failedCount: 0,
    });

    // Only the active non-deduplicated item launches issueCredentialWorkflowV1
    expect(mockExecuteChild).toHaveBeenCalledTimes(1);
    expect(mockExecuteChild).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        args: [
          expect.objectContaining({
            credentialId: "cred-active",
            sendRecipientEmail: false,
          }),
        ],
      }),
    );

    // Batch workflow enqueues batch.completed once; credential.issued webhooks are dispatched
    // inside issueCredentialWorkflowV1 (which ran ONLY for cred-active)
    expect(mockEnqueueWebhookDeliveriesV1).toHaveBeenCalledTimes(1);
    expect(mockEnqueueWebhookDeliveriesV1).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "batch.completed",
        payload: expect.objectContaining({
          batchId: "batch-f015-1",
          processedCount: 3,
          failedCount: 0,
        }),
      }),
    );
  });
});
