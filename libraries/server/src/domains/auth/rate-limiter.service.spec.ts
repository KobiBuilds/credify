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
    expect(first).toMatchObject({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 60,
      currentCount: 1,
    });
    expect(first.resetAtUnix).toBeGreaterThan(0);

    const third = await limiter.consume("api:client-1", 2, 60);
    expect(third).toMatchObject({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 45,
      currentCount: 3,
    });
    expect(third.resetAtUnix).toBeGreaterThan(0);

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
    expect(subSecond).toMatchObject({
      allowed: true,
      remaining: 1,
      retryAfterSeconds: 1,
      currentCount: 1,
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

  it("charges weighted batch cost atomically across in-memory and Redis Lua paths (SEC-M4)", async () => {
    const limiter = new RateLimiterService();
    limiter.resetMemoryBuckets();

    const batch1 = await limiter.consume("mcp:rpc:127.0.0.1", 10, 60, 6);
    expect(batch1.allowed).toBe(true);
    expect(batch1.remaining).toBe(4);

    const batch2 = await limiter.consume("mcp:rpc:127.0.0.1", 10, 60, 5);
    expect(batch2.allowed).toBe(false);
    expect(batch2.remaining).toBe(0);

    await expect(limiter.consume("mcp:rpc:127.0.0.1", 10, 60, 0)).rejects.toThrow(RangeError);

    const evalMock = vi.fn().mockResolvedValueOnce([15, 58]);
    limiter.setRedisClientForTesting({ status: "ready", eval: evalMock } as never);
    const redisBatch = await limiter.consume("mcp:rpc:10.0.0.1", 20, 60, 15);
    expect(redisBatch).toMatchObject({
      allowed: true,
      remaining: 5,
      retryAfterSeconds: 58,
      currentCount: 15,
    });
    expect(redisBatch.resetAtUnix).toBeGreaterThan(0);
    const [luaScript, , , windowArg, costArg] = evalMock.mock.calls[0]!;
    expect(String(luaScript)).toContain("INCRBY");
    expect(windowArg).toBe("60");
    expect(costArg).toBe("15");

    limiter.setRedisClientForTesting(null);
    await limiter.onModuleDestroy();
  });
});
