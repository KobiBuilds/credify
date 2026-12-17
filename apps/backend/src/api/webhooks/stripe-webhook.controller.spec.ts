import "reflect-metadata";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Test } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { BillingService, RateLimiterService } from "@credify/server";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { StripeWebhookController } from "./stripe-webhook.controller.js";

describe("StripeWebhookController (No-Throw RawBody Handler)", () => {
  let app: INestApplication;
  let billingServiceMock: {
    handleStripeWebhook: ReturnType<typeof vi.fn>;
  };

  beforeAll(async () => {
    billingServiceMock = {
      handleStripeWebhook: vi.fn(),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [StripeWebhookController],
      providers: [
        { provide: BillingService, useValue: billingServiceMock },
        RateLimiterService,
        AuthRateLimitGuard,
      ],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.setGlobalPrefix("api");
    await app.init();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it("passes rawBody buffer and stripe-signature header and mirrors status/body (AC-7)", async () => {
    billingServiceMock.handleStripeWebhook.mockResolvedValueOnce({
      httpStatus: 200,
      body: { received: true },
    });

    const res = await request(app.getHttpServer())
      .post("/api/webhooks/stripe")
      .set("stripe-signature", "t=123,v1=abc")
      .set("content-type", "application/json")
      .send('{"id":"evt_1"}')
      .expect(200);

    expect(res.body).toEqual({ received: true });
    const [rawBuf, sig] = billingServiceMock.handleStripeWebhook.mock.calls[0]!;
    expect(Buffer.isBuffer(rawBuf)).toBe(true);
    expect((rawBuf as Buffer).toString("utf8")).toBe('{"id":"evt_1"}');
    expect(sig).toBe("t=123,v1=abc");
  });

  it("returns 400 on invalid signature and catches unexpected service errors without throwing (AC-7)", async () => {
    billingServiceMock.handleStripeWebhook.mockResolvedValueOnce({
      httpStatus: 400,
      body: { received: false, error: "Invalid Stripe webhook signature." },
    });

    await request(app.getHttpServer())
      .post("/api/webhooks/stripe")
      .set("content-type", "application/json")
      .send("{}")
      .expect(400);

    billingServiceMock.handleStripeWebhook.mockRejectedValueOnce(new Error("Boom"));
    const res500 = await request(app.getHttpServer())
      .post("/api/webhooks/stripe")
      .set("content-type", "application/json")
      .send("{}")
      .expect(500);
    expect(res500.body).toEqual({ received: true, status: "failed", retryable: true });
  });
});
