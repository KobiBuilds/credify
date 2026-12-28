import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  proxyConfigs,
  mockDeliverWebhookAttemptV1,
  mockEnqueueWebhookDeliveriesV1,
  mockRenderAndBakeCredentialV1,
  mockSendCredentialEmailV1,
  mockSleep,
  mockStartChild,
} = vi.hoisted(() => ({
  proxyConfigs: [] as Array<Record<string, unknown>>,
  mockDeliverWebhookAttemptV1: vi.fn(),
  mockEnqueueWebhookDeliveriesV1: vi.fn(),
  mockRenderAndBakeCredentialV1: vi.fn(),
  mockSendCredentialEmailV1: vi.fn(),
  mockSleep: vi.fn(),
  mockStartChild: vi.fn(),
}));

vi.mock("@temporalio/workflow", () => ({
  ParentClosePolicy: { ABANDON: 2 },
  proxyActivities: (config: Record<string, unknown>) => {
    proxyConfigs.push(config);
    const queue = config.taskQueue;
    if (queue === "webhooks") {
      return {
        deliverWebhookAttemptV1: (...args: unknown[]) => mockDeliverWebhookAttemptV1(...args),
        enqueueWebhookDeliveriesV1: (...args: unknown[]) => mockEnqueueWebhookDeliveriesV1(...args),
      };
    }
    if (queue === "render") {
      return {
        renderAndBakeCredentialV1: (...args: unknown[]) => mockRenderAndBakeCredentialV1(...args),
      };
    }
    if (queue === "email") {
      return {
        sendCredentialEmailV1: (...args: unknown[]) => mockSendCredentialEmailV1(...args),
      };
    }
    return {};
  },
  sleep: (...args: unknown[]) => mockSleep(...args),
  startChild: (...args: unknown[]) => mockStartChild(...args),
}));

import { deliverWebhookWorkflowV1 } from "./deliver-webhook.v1.js";
import { issueCredentialWorkflowV1 } from "./issue-credential.v1.js";
import { sendCredentialEmailWorkflowV1 } from "./send-credential-email.v1.js";

describe("F040 Temporal v1 Workflows — 22.3h Webhook Backoff, Detached Email & Error Isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSleep.mockResolvedValue(undefined);
    mockStartChild.mockResolvedValue(undefined);
    mockRenderAndBakeCredentialV1.mockResolvedValue({
      certificatePdfKey: "cert.pdf",
      certificatePngKey: "cert.png",
      certificateSvgKey: "cert.svg",
      badgePngKey: null,
      badgeSvgKey: null,
      ogImageKey: "og.png",
    });
    mockEnqueueWebhookDeliveriesV1.mockResolvedValue([]);
    mockSendCredentialEmailV1.mockResolvedValue({ sent: true, messageId: "msg-1" });
  });

  it("deliverWebhookWorkflowV1 enforces activity maximumAttempts=1 and 9-attempt ~22.3h backoff schedule", async () => {
    const webhookDeliverProxy = proxyConfigs.find(
      (cfg) => cfg.taskQueue === "webhooks" && cfg.startToCloseTimeout === "30s",
    );
    expect(webhookDeliverProxy?.retry).toEqual({ maximumAttempts: 1 });

    mockDeliverWebhookAttemptV1.mockResolvedValue({
      delivered: false,
      retryable: true,
      httpStatus: 500,
      errorMessage: "Downstream 500",
    });

    const res = await deliverWebhookWorkflowV1({ deliveryId: "whd_01" });
    expect(res).toEqual({
      delivered: false,
      attempts: 9,
      httpStatus: 500,
    });
    expect(mockDeliverWebhookAttemptV1).toHaveBeenCalledTimes(9);
    expect(mockSleep.mock.calls.map((c) => c[0])).toEqual([
      10_000, 60_000, 300_000, 900_000, 3_600_000, 10_800_000, 21_600_000, 43_200_000,
    ]);
  });

  it("sendCredentialEmailWorkflowV1 sleeps until future validFromIso before sending and forwards forceResend/existingJobId", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2027-01-01T00:00:00.000Z"));
    try {
      const res = await sendCredentialEmailWorkflowV1({
        organizationId: "org_1",
        workspaceId: "ws_1",
        credentialId: "crd_1",
        validFromIso: "2027-01-01T01:00:00.000Z",
        forceResend: true,
        existingJobId: "job_99",
      });

      expect(mockSleep).toHaveBeenCalledTimes(1);
      expect(mockSleep).toHaveBeenCalledWith(3_600_000);
      expect(mockSendCredentialEmailV1).toHaveBeenCalledWith({
        organizationId: "org_1",
        workspaceId: "ws_1",
        credentialId: "crd_1",
        forceResend: true,
        existingJobId: "job_99",
      });
      expect(res.sent).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("issueCredentialWorkflowV1 emits webhooks immediately, starts detached ABANDON child for future validFrom, and isolates immediate email errors", async () => {
    const callOrder: string[] = [];
    mockEnqueueWebhookDeliveriesV1.mockImplementation(
      async ({ eventType }: { eventType: string }) => {
        callOrder.push(`webhook:${eventType}`);
        return [`whd_${eventType}`];
      },
    );
    mockSendCredentialEmailV1.mockImplementation(async () => {
      callOrder.push("email");
      throw new Error("EMAIL_VELOCITY_RAMP_EXCEEDED");
    });

    // 1. Immediate credential: webhooks run before email, and email failure is non-fatal
    const immediateRes = await issueCredentialWorkflowV1({
      organizationId: "org_1",
      workspaceId: "ws_1",
      credentialId: "crd_now",
      revision: 1,
      certificateDesignId: "dsn_1",
      badgeDesignId: null,
      isTest: false,
      sendRecipientEmail: true,
      validFromIso: null,
    });

    expect(immediateRes.rendered).toMatchObject({ certificatePdfKey: "cert.pdf" });
    expect(immediateRes.emailSent).toBe(false);
    expect(callOrder).toEqual([
      "webhook:credential.issued",
      "webhook:credential.rendered",
      "email",
    ]);
    expect(mockStartChild).toHaveBeenCalledWith(
      deliverWebhookWorkflowV1,
      expect.objectContaining({
        workflowExecutionTimeout: "36h",
        parentClosePolicy: 2,
      }),
    );

    // 2. Future validFrom: detached sendCredentialEmailWorkflowV1 started with ParentClosePolicy.ABANDON
    vi.clearAllMocks();
    mockEnqueueWebhookDeliveriesV1.mockResolvedValue(["whd_future"]);
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2027-01-01T00:00:00.000Z"));
    try {
      const futureRes = await issueCredentialWorkflowV1({
        organizationId: "org_1",
        workspaceId: "ws_1",
        credentialId: "crd_future",
        revision: 1,
        certificateDesignId: null,
        badgeDesignId: null,
        isTest: false,
        sendRecipientEmail: true,
        validFromIso: "2027-06-01T00:00:00.000Z",
      });

      expect(futureRes.emailSent).toBe(false);
      expect(mockSendCredentialEmailV1).not.toHaveBeenCalled();
      expect(mockStartChild).toHaveBeenCalledWith(
        sendCredentialEmailWorkflowV1,
        expect.objectContaining({
          workflowId: "send-credential-email:crd_future:2027-06-01T00:00:00.000Z",
          parentClosePolicy: 2,
          args: [
            expect.objectContaining({
              credentialId: "crd_future",
              validFromIso: "2027-06-01T00:00:00.000Z",
            }),
          ],
        }),
      );
    } finally {
      nowSpy.mockRestore();
    }
  });
});
