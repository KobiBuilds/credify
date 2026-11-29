import { createHmac } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { canonicalizeJsonValue, hashCanonicalRequestBody } from "./idempotency.service.js";
import { WebhooksService, buildWebhookSecretAad, signWebhookPayload } from "./webhooks.service.js";
import { SsrfSafeHttpClient } from "../verifier/ssrf-safe-http.client.js";

describe("F008 Idempotency Hashing, Webhook HMAC & Law #8 No-Throw SSRF", () => {
  it("produces identical canonical hashes regardless of JSON key ordering", () => {
    const a = { z: 1, a: { d: true, c: "hello" }, arr: [{ y: 2, x: 1 }] };
    const b = { arr: [{ x: 1, y: 2 }], a: { c: "hello", d: true }, z: 1 };
    expect(canonicalizeJsonValue(a)).toBe(canonicalizeJsonValue(b));
    expect(hashCanonicalRequestBody(a)).toBe(hashCanonicalRequestBody(b));
  });

  it("signs outbound webhook payloads with Stripe-style t=<unix>,v1=<hmacSha256> format", () => {
    const secret = "cred_whs_testsecret1234567890abcdef";
    const ts = 1764350000;
    const rawBody = JSON.stringify({ id: "evt-1", type: "credential.issued" });
    const header = signWebhookPayload(secret, ts, rawBody);

    const expectedSig = createHmac("sha256", secret)
      .update(`${ts}.${rawBody}`, "utf8")
      .digest("hex");
    expect(header).toBe(`t=${ts},v1=${expectedSig}`);
  });

  it("blocks private/loopback webhook targets when ALLOW_PRIVATE_WEBHOOK_TARGETS=false and never throws in deliverAttempt", async () => {
    const originalEnv = process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS;
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "false";

    const ssrfClient = new SsrfSafeHttpClient();
    const recordAttemptOutcome = vi.fn().mockResolvedValue({});
    const webhookService = new WebhooksService(
      {
        findForDeliveryById: vi.fn().mockResolvedValue({
          id: "ep-1",
          organizationId: "org-1",
          workspaceId: "ws-1",
          url: "http://127.0.0.1:9999/hook",
          description: null,
          events: ["credential.issued"],
          encryptedSecret: "enc-secret",
          isActive: true,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      } as never,
      {
        findById: vi.fn().mockResolvedValue({
          id: "del-1",
          organizationId: "org-1",
          workspaceId: "ws-1",
          webhookEndpointId: "ep-1",
          eventId: "evt-1",
          eventType: "credential.issued",
          isTest: false,
          payloadJson: { id: "evt-1" },
          status: "PENDING",
          attemptCount: 0,
        }),
        recordAttemptOutcome,
      } as never,
      {
        encrypt: vi.fn(),
        decrypt: vi.fn().mockResolvedValue("cred_whs_testsecret1234567890abcdef"),
      } as never,
      ssrfClient,
      { startDeliverWebhookWorkflow: vi.fn() } as never,
    );

    try {
      await expect(
        webhookService.createEndpoint("org-1", "ws-1", {
          url: "http://127.0.0.1:9999/hook",
          events: ["credential.issued"],
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        webhookService.createEndpoint("org-1", "ws-1", {
          url: "https://169.254.169.254/latest/meta-data",
          events: ["credential.issued"],
        }),
      ).rejects.toThrow(BadRequestException);

      const outcome = await webhookService.deliverAttempt("del-1", 1, null);
      expect(outcome.delivered).toBe(false);
      expect(outcome.httpStatus).toBeNull();
      expect(outcome.errorMessage).toBeTruthy();
      expect(recordAttemptOutcome).toHaveBeenCalledWith(
        "del-1",
        expect.objectContaining({ status: "FAILED", attemptCount: 1 }),
      );
      expect(buildWebhookSecretAad("org-1", "ep-1")).toBe("org:org-1:webhook:ep-1");
    } finally {
      if (originalEnv === undefined) {
        delete process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS;
      } else {
        process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = originalEnv;
      }
    }
  });
});
