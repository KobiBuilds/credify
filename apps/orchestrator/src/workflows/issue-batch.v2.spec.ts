import { beforeEach, describe, expect, it, vi } from "vitest";

const mockMarkBatchProcessingV1 = vi.fn();
const mockLoadBatchSliceV1 = vi.fn();
const mockSignSingleBatchItemV1 = vi.fn();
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
      loadBatchSliceV1: (...args: unknown[]) => mockLoadBatchSliceV1(...args),
      signSingleBatchItemV1: (...args: unknown[]) => mockSignSingleBatchItemV1(...args),
      recordBatchProgressV1: (...args: unknown[]) => mockRecordBatchProgressV1(...args),
      finalizeBatchV1: (...args: unknown[]) => mockFinalizeBatchV1(...args),
    };
  },
  executeChild: (...args: unknown[]) => mockExecuteChild(...args),
  startChild: (...args: unknown[]) => mockStartChild(...args),
  continueAsNew: (...args: unknown[]) => mockContinueAsNew(...args),
  workflowInfo: () => mockWorkflowInfo(),
}));

import { issueBatchWorkflowV2 } from "./issue-batch.v2.js";

describe("F010 issueBatchWorkflowV2 progress & continueAsNew", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWorkflowInfo.mockReturnValue({ continueAsNewSuggested: false });
    mockRecordBatchProgressV1.mockResolvedValue(undefined);
    mockExecuteChild.mockResolvedValue(undefined);
    mockStartChild.mockResolvedValue(undefined);
    mockEnqueueWebhookDeliveriesV1.mockResolvedValue([]);
    mockSignSingleBatchItemV1.mockImplementation(async ({ item }: { item: { index: number } }) => ({
      credentialId: `cred-${item.index}`,
      revision: 1,
      sendRecipientEmail: false,
    }));
  });

  it("persists incremental progress via recordBatchProgressV1 and invokes continueAsNew at 200 items (AC-5)", async () => {
    mockMarkBatchProcessingV1.mockResolvedValue({ totalCount: 225 });
    mockLoadBatchSliceV1.mockImplementation(
      async ({ offset, limit }: { offset: number; limit: number }) => {
        const remaining = Math.max(0, 225 - offset);
        const count = Math.min(limit, remaining);
        return Array.from({ length: count }, (_, idx) => ({
          index: offset + idx,
          recipientName: `Learner ${offset + idx}`,
          recipientEmail: `learner-${offset + idx}@acme.edu`,
          achievementName: "Scale Track",
          achievementDescription: "High-scale batch test",
        }));
      },
    );
    mockContinueAsNew.mockResolvedValue({ continued: true });

    await issueBatchWorkflowV2({
      organizationId: "org-1",
      workspaceId: "ws-1",
      batchId: "batch-scale-1",
      templateId: null,
      isTest: false,
      itemsStorageKey: "batches/org-1/batch-scale-1/items.json",
    });

    // 8 slices of 25 = 200 items before continueAsNew
    expect(mockRecordBatchProgressV1).toHaveBeenCalledTimes(8);
    expect(mockRecordBatchProgressV1).toHaveBeenLastCalledWith({
      batchId: "batch-scale-1",
      processedCount: 200,
      failedCount: 0,
    });
    expect(mockContinueAsNew).toHaveBeenCalledTimes(1);
    expect(mockContinueAsNew).toHaveBeenCalledWith(
      expect.objectContaining({
        batchId: "batch-scale-1",
        totalCount: 225,
        nextOffset: 200,
        processedCount: 200,
        failedCount: 0,
      }),
    );
    expect(mockFinalizeBatchV1).not.toHaveBeenCalled();

    // Resumed continuation processes final 25 items and finalizes cleanly
    mockFinalizeBatchV1.mockResolvedValue({ status: "COMPLETED" });
    const finalResult = await issueBatchWorkflowV2({
      organizationId: "org-1",
      workspaceId: "ws-1",
      batchId: "batch-scale-1",
      templateId: null,
      isTest: false,
      itemsStorageKey: "batches/org-1/batch-scale-1/items.json",
      totalCount: 225,
      nextOffset: 200,
      processedCount: 200,
      failedCount: 0,
      errors: [],
    });

    expect(finalResult).toEqual({
      batchId: "batch-scale-1",
      status: "COMPLETED",
      totalCount: 225,
      processedCount: 225,
      failedCount: 0,
    });
    expect(mockFinalizeBatchV1).toHaveBeenCalledTimes(1);
  });
});
