import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import type { HealthComponentStatus } from "@credify/helpers";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  resetAtUnix: number;
  currentCount?: number;
}

export interface RedisHealthCheckResult {
  status: HealthComponentStatus;
  mode: "redis" | "memory";
  detail?: string;
}

interface MemoryBucket {
  count: number;
  resetAtMs: number;
}

const REDIS_HEALTH_TIMEOUT_MS = 1_500;
const DEFAULT_MAX_MEMORY_BUCKETS = 10_000;

const CONSUME_RATE_LIMIT_LUA = `
local cost = tonumber(ARGV[2])
local current = redis.call('INCRBY', KEYS[1], cost)
local ttl = redis.call('TTL', KEYS[1])
if current == cost or ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`;

@Injectable()
export class RateLimiterService implements OnModuleDestroy {
  private readonly logger = new Logger(RateLimiterService.name);
  private readonly memoryBuckets = new Map<string, MemoryBucket>();
  private maxMemoryBuckets = DEFAULT_MAX_MEMORY_BUCKETS;
  private redis: Redis | null = null;
  private readonly redisConfigured: boolean;

  constructor() {
    const redisUrl = process.env.REDIS_URL?.trim();
    const disableRedisInTests =
      process.env.NODE_ENV === "test" && !process.env.FORCE_REDIS_IN_TESTS;
    this.redisConfigured = Boolean(redisUrl && !disableRedisInTests);

    if (redisUrl && !disableRedisInTests) {
      try {
        const client = new Redis(redisUrl, {
          lazyConnect: true,
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectTimeout: 500,
          retryStrategy: (times: number) => Math.min(times * 250, 5_000),
        });

        client.on("error", (err: Error) => {
          this.logger.debug(
            `Redis rate limiter unavailable, using memory fallback: ${err.message}`,
          );
        });

        this.redis = client;
        void client.connect().catch((err: unknown) => {
          this.logger.debug(
            `Initial Redis rate limiter connect failed (will retry): ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      } catch {
        this.redis = null;
      }
    }
  }

  private isRedisReady(): boolean {
    return this.redis !== null && this.redis.status === "ready";
  }

  async checkHealth(): Promise<RedisHealthCheckResult> {
    if (!this.redisConfigured) {
      return { status: "ok", mode: "memory" };
    }

    if (!this.redis || this.redis.status !== "ready") {
      return {
        status: "error",
        mode: "redis",
        detail: "Redis client is not connected.",
      };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const pong = await Promise.race([
        this.redis.ping(),
        new Promise<string>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("Redis ping timed out")),
            REDIS_HEALTH_TIMEOUT_MS,
          );
        }),
      ]);
      if (pong === "PONG") {
        return { status: "ok", mode: "redis" };
      }
      return {
        status: "error",
        mode: "redis",
        detail: "Unexpected Redis ping response.",
      };
    } catch {
      return {
        status: "error",
        mode: "redis",
        detail: "Redis connectivity check failed.",
      };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  private parseLuaInt(value: unknown): number | null {
    if (typeof value === "number" && Number.isInteger(value)) {
      return value;
    }
    if (typeof value === "string" && /^-?\d+$/.test(value)) {
      const parsed = Number(value);
      return Number.isSafeInteger(parsed) ? parsed : null;
    }
    return null;
  }

  async getCurrentCount(key: string): Promise<number> {
    if (this.redis && this.isRedisReady()) {
      try {
        const raw = await this.redis.get(`credify:rl:${key}`);
        if (raw === null) {
          return 0;
        }
        const parsed = this.parseLuaInt(raw);
        if (parsed !== null && parsed >= 0) {
          return parsed;
        }
      } catch (err) {
        this.logger.debug(
          `Redis rate limiter GET failed, falling back to memory: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    const now = Date.now();
    const existing = this.memoryBuckets.get(key);
    if (!existing || existing.resetAtMs <= now) {
      return 0;
    }
    return existing.count;
  }

  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
    cost = 1,
  ): Promise<RateLimitResult> {
    if (!Number.isInteger(cost) || cost < 1) {
      throw new RangeError("Rate limit cost must be a positive integer.");
    }

    if (this.redis && this.isRedisReady()) {
      try {
        const redisKey = `credify:rl:${key}`;
        const rawResult = await this.redis.eval(
          CONSUME_RATE_LIMIT_LUA,
          1,
          redisKey,
          String(windowSeconds),
          String(cost),
        );
        if (Array.isArray(rawResult) && rawResult.length >= 2) {
          const count = this.parseLuaInt(rawResult[0]);
          const ttl = this.parseLuaInt(rawResult[1]);
          if (count !== null && count >= cost && ttl !== null && ttl >= 0) {
            const retryAfterSeconds = ttl > 0 ? ttl : 1;
            const resetAtUnix = Math.ceil(Date.now() / 1000) + retryAfterSeconds;
            return {
              allowed: count <= limit,
              remaining: Math.max(0, limit - count),
              retryAfterSeconds,
              resetAtUnix,
              currentCount: count,
            };
          }
        }
      } catch (err) {
        this.logger.debug(
          `Redis rate limiter EVAL failed, falling back to memory: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return this.consumeMemory(key, limit, windowSeconds, cost);
  }

  private evictMemoryBucketsIfNeeded(now: number): void {
    if (this.memoryBuckets.size < this.maxMemoryBuckets) {
      return;
    }
    for (const [bucketKey, bucket] of this.memoryBuckets) {
      if (bucket.resetAtMs <= now) {
        this.memoryBuckets.delete(bucketKey);
      }
    }
    while (this.memoryBuckets.size >= this.maxMemoryBuckets) {
      const oldestKey = this.memoryBuckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.memoryBuckets.delete(oldestKey);
    }
  }

  private consumeMemory(
    key: string,
    limit: number,
    windowSeconds: number,
    cost: number,
  ): RateLimitResult {
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    const existing = this.memoryBuckets.get(key);

    if (!existing || existing.resetAtMs <= now) {
      if (existing) {
        this.memoryBuckets.delete(key);
      }
      this.evictMemoryBucketsIfNeeded(now);
      const resetAtMs = now + windowMs;
      this.memoryBuckets.set(key, { count: cost, resetAtMs });
      return {
        allowed: cost <= limit,
        remaining: Math.max(0, limit - cost),
        retryAfterSeconds: windowSeconds,
        resetAtUnix: Math.ceil(resetAtMs / 1000),
        currentCount: cost,
      };
    }

    existing.count += cost;
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAtMs - now) / 1000));
    return {
      allowed: existing.count <= limit,
      remaining: Math.max(0, limit - existing.count),
      retryAfterSeconds,
      resetAtUnix: Math.ceil(existing.resetAtMs / 1000),
      currentCount: existing.count,
    };
  }

  setMaxMemoryBucketsForTesting(maxBuckets: number): void {
    this.maxMemoryBuckets = Math.max(1, Math.floor(maxBuckets));
  }

  setRedisClientForTesting(client: Redis | null, ready = Boolean(client)): void {
    this.redis = ready ? client : null;
  }

  getMemoryBucketCountForTesting(): number {
    return this.memoryBuckets.size;
  }

  resetMemoryBuckets(): void {
    this.memoryBuckets.clear();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.quit();
      } catch {
        this.redis.disconnect();
      }
      this.redis = null;
    }
  }
}
