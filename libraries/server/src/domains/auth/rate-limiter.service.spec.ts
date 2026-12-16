import { describe, expect, it, vi } from "vitest";
import { RateLimiterService } from "./rate-limiter.service.js";

describe("RateLimiterService (in-memory fallback & Redis Lua)", () => {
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

  it("caps in-memory buckets by sweeping expired entries and FIFO-evicting oldest keys (SEC-M7)", async () => {
    const limiter = new RateLimiterService();
    limiter.resetMemoryBuckets();
    limiter.setMaxMemoryBucketsForTesting(3);

    await limiter.consume("bucket-1", 5, 60);
    await limiter.consume("bucket-2", 5, 60);
    await limiter.consume("bucket-3", 5, 60);
    expect(limiter.getMemoryBucketCountForTesting()).toBe(3);

    // 4th distinct key must evict oldest entry rather than growing unbounded
    await limiter.consume("bucket-4", 5, 60);
    expect(limiter.getMemoryBucketCountForTesting()).toBe(3);

    await limiter.onModuleDestroy();
  });

  it("executes atomic Redis Lua eval with self-healing TTL handling (SEC-M7)", async () => {
    const limiter = new RateLimiterService();
    const evalMock = vi.fn().mockResolvedValueOnce([1, 60]).mockResolvedValueOnce([3, 45]);

    limiter.setRedisClientForTesting({
      status: "ready",
      eval: evalMock,
    } as never);

    const first = await limiter.consume("api:client-1", 2, 60);
    expect(first).toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 60,
    });

    const third = await limiter.consume("api:client-1", 2, 60);
    expect(third).toEqual({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 45,
    });

    expect(evalMock).toHaveBeenCalledTimes(2);
    const [luaScript, numKeys, keyArg, windowArg] = evalMock.mock.calls[0]!;
    expect(String(luaScript)).toContain("INCR");
    expect(String(luaScript)).toContain("EXPIRE");
    expect(String(luaScript)).toContain("ttl < 0");
    expect(numKeys).toBe(1);
    expect(keyArg).toBe("credify:rl:api:client-1");
    expect(windowArg).toBe("60");

    // ttl=0 (< 1000ms remaining) reports retryAfterSeconds: 1
    evalMock.mockResolvedValueOnce([1, 0]);
    const subSecond = await limiter.consume("api:client-subsec", 2, 60);
    expect(subSecond).toEqual({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 1,
    });

    // Malformed [null, null] reply MUST fall back to consumeMemory() instead of failing open!
    limiter.resetMemoryBuckets();
    evalMock.mockResolvedValue([null, null]);
    const m1 = await limiter.consume("api:fallback", 1, 60);
    const m2 = await limiter.consume("api:fallback", 1, 60);
    expect(m1.allowed).toBe(true);
    expect(m2.allowed).toBe(false);

    limiter.setRedisClientForTesting(null);
    await limiter.onModuleDestroy();
  });
});
