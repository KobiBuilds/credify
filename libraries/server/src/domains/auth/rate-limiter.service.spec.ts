import { describe, expect, it } from "vitest";
import { RateLimiterService } from "./rate-limiter.service.js";

describe("RateLimiterService (in-memory fallback)", () => {
  it("enforces request limits and calculates Retry-After", async () => {
    const limiter = new RateLimiterService();
    limiter.resetMemoryBuckets();

    const r1 = await limiter.consume("login:127.0.0.1", 2, 60);
    const r2 = await limiter.consume("login:127.0.0.1", 2, 60);
    const r3 = await limiter.consume("login:127.0.0.1", 2, 60);

    expect(r1.allowed).toBe(true);
    expect(r1.remaining).toBe(1);
    expect(r2.allowed).toBe(true);
    expect(r2.remaining).toBe(0);
    expect(r3.allowed).toBe(false);
    expect(r3.remaining).toBe(0);
    expect(r3.retryAfterSeconds).toBeGreaterThan(0);
    expect(r3.retryAfterSeconds).toBeLessThanOrEqual(60);

    await limiter.onModuleDestroy();
  });
});
