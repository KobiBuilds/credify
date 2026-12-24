import { beforeEach, describe, expect, it, vi } from "vitest";

const mockMarkBatchProcessingV1 = vi.fn();
const mockLoadBatchSliceV1 = vi.fn();
const mockSignSingleBatchItemV1 = vi.fn();
const mockRecordBatchProgressV1 = vi.fn();
const mockFinalizeBatchV1 = vi.fn();
const mockMarkBatchCancelledV1 = vi.fn();
const mockAppendBatchErrorsV1 = vi.fn();
const mockEnqueueWebhookDeliveriesV1 = vi.fn();
const mockExecuteChild = vi.fn();
const mockStartChild = vi.fn();
const mockContinueAsNew = vi.fn();
const mockWorkflowInfo = vi.fn();
let registeredCancelHandler: (() => void) | null = null;

vi.mock("@temporalio/workflow", () => ({
  ParentClosePolicy: { ABANDON: 2 },
  defineSignal: (name: string) => ({ name }),
  setHandler: (_sig: unknown, handler: () => void) => {
    registeredCancelHandler = handler;
  },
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
      markBatchCancelledV1: (...args: unknown[]) => mockMarkBatchCancelledV1(...args),
      appendBatchErrorsV1: (...args: unknown[]) => mockAppendBatchErrorsV1(...args),
    };
  },
  executeChild: (...args: unknown[]) => mockExecuteChild(...args),
  startChild: (...args: unknown[]) => mockStartChild(...args),
  continueAsNew: (...args: unknown[]) => mockContinueAsNew(...args),
  workflowInfo: () => mockWorkflowInfo(),
}));

import { issueBatchWorkflowV1 } from "./issue-batch.v1.js";

describe("F031 collapsed issueBatchWorkflowV1 orchestration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registeredCancelHandler = null;
    mockWorkflowInfo.mockReturnValue({ continueAsNewSuggested: false });
    mockRecordBatchProgressV1.mockResolvedValue(undefined);
    mockAppendBatchErrorsV1.mockResolvedValue({ errorsStorageKey: null, totalErrors: 0 });
    mockExecuteChild.mockResolvedValue(undefined);
    mockStartChild.mockResolvedValue(undefined);
    mockEnqueueWebhookDeliveriesV1.mockResolvedValue([]);
    mockFinalizeBatchV1.mockResolvedValue({ status: "COMPLETED" });
    mockMarkBatchCancelledV1.mockResolvedValue({ status: "CANCELLED" });
  });

  it("skips child workflows for pre-revoked and deduplicated items while dispatching dual-artifact issueCredentialWorkflowV1 for active items", async () => {
    mockMarkBatchProcessingV1.mockResolvedValue({ totalCount: 3 });
    mockLoadBatchSliceV1.mockImplementation(async ({ offset }: { offset: number }) => {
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

    mockSignSingleBatchItemV1.mockImplementation(async ({ item }: { item: { index: number } }) => {
      if (item.index === 0) {
        return {
          credentialId: "crd_0196f8a2b3c47abc8def012345",
          revision: 1,
          certificateDesignId: "dsn_0196f8a2b3c47abc8def012346",
          badgeDesignId: "dsn_0196f8a2b3c47abc8def012347",
          sendRecipientEmail: false,
          skipChildWorkflow: false,
          deduplicated: false,
        };
      }
      if (item.index === 1) {
        return {
          credentialId: "crd_0196f8a2b3c47abc8def012348",
          revision: 1,
          certificateDesignId: null,
          badgeDesignId: null,
          sendRecipientEmail: false,
          skipChildWorkflow: true,
          deduplicated: false,
        };
      }
      return {
        credentialId: "crd_0196f8a2b3c47abc8def012349",
        revision: 1,
        certificateDesignId: null,
        badgeDesignId: null,
        sendRecipientEmail: false,
        skipChildWorkflow: true,
        deduplicated: true,
      };
    });

    const result = await issueBatchWorkflowV1({
      organizationId: "org_0196f8a2b3c47abc8def012340",
      workspaceId: "ws_0196f8a2b3c47abc8def012341",
      batchId: "bat_0196f8a2b3c47abc8def012342",
      achievementId: null,
      certificateDesignId: "dsn_0196f8a2b3c47abc8def012346",
      badgeDesignId: "dsn_0196f8a2b3c47abc8def012347",
      isTest: false,
      itemsStorageKey: "batches/org_01/bat_01/items.json",
    });

    expect(result).toEqual({
      batchId: "bat_0196f8a2b3c47abc8def012342",
      status: "COMPLETED",
      totalCount: 3,
      processedCount: 3,
      failedCount: 0,
    });

    expect(mockExecuteChild).toHaveBeenCalledTimes(1);
    expect(mockExecuteChild).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        args: [
          expect.objectContaining({
            credentialId: "crd_0196f8a2b3c47abc8def012345",
            certificateDesignId: "dsn_0196f8a2b3c47abc8def012346",
            badgeDesignId: "dsn_0196f8a2b3c47abc8def012347",
            sendRecipientEmail: false,
          }),
        ],
      }),
    );

    expect(mockEnqueueWebhookDeliveriesV1).toHaveBeenCalledTimes(1);
    expect(mockEnqueueWebhookDeliveriesV1).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "batch.completed",
        payload: expect.objectContaining({
          batchId: "bat_0196f8a2b3c47abc8def012342",
          processedCount: 3,
          failedCount: 0,
        }),
      }),
    );
  });

  it("cooperatively cancels via cancelBatchSignal without calling finalizeBatchV1", async () => {
    mockMarkBatchProcessingV1.mockImplementation(async () => {
      registeredCancelHandler?.();
      return { totalCount: 10 };
    });

    const result = await issueBatchWorkflowV1({
      organizationId: "org_0196f8a2b3c47abc8def012340",
      workspaceId: "ws_0196f8a2b3c47abc8def012341",
      batchId: "bat_0196f8a2b3c47abc8def012342",
      isTest: true,
      itemsStorageKey: "batches/org_01/bat_01/items.json",
    });

    expect(result.status).toBe("CANCELLED");
    expect(mockMarkBatchCancelledV1).toHaveBeenCalledTimes(1);
    expect(mockFinalizeBatchV1).not.toHaveBeenCalled();
  });

  it("calls continueAsNew after slice when continueAsNewSuggested is true", async () => {
    mockMarkBatchProcessingV1.mockResolvedValue({ totalCount: 50 });
    mockLoadBatchSliceV1.mockResolvedValue([
      {
        index: 0,
        recipientName: "Learner 0",
        recipientEmail: "l0@acme.edu",
        achievementName: "Track",
        achievementDescription: "Desc",
        sendRecipientEmail: false,
      },
    ]);
    mockSignSingleBatchItemV1.mockResolvedValue({
      credentialId: "crd_0196f8a2b3c47abc8def012345",
      revision: 1,
      certificateDesignId: null,
      badgeDesignId: null,
      sendRecipientEmail: false,
      skipChildWorkflow: false,
      deduplicated: false,
    });
    mockWorkflowInfo.mockReturnValue({ continueAsNewSuggested: true });
    mockContinueAsNew.mockResolvedValue({ continued: true });

    await issueBatchWorkflowV1({
      organizationId: "org_0196f8a2b3c47abc8def012340",
      workspaceId: "ws_0196f8a2b3c47abc8def012341",
      batchId: "bat_0196f8a2b3c47abc8def012342",
      isTest: true,
      itemsStorageKey: "batches/org_01/bat_01/items.json",
    });

    expect(mockContinueAsNew).toHaveBeenCalledWith(
      expect.objectContaining({
        batchId: "bat_0196f8a2b3c47abc8def012342",
        nextOffset: 1,
        processedCount: 1,
        totalCount: 50,
      }),
    );
  });
});
