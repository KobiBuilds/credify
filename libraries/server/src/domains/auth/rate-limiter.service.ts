import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import type { HealthComponentStatus } from "@credify/helpers";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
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

@Injectable()
export class RateLimiterService implements OnModuleDestroy {
  private readonly logger = new Logger(RateLimiterService.name);
  private readonly memoryBuckets = new Map<string, MemoryBucket>();
  private redis: Redis | null = null;
  private redisReady = false;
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
          retryStrategy: (times: number) => Math.min(times * 500, 15_000),
        });

        client.on("ready", () => {
          this.redisReady = true;
        });
        client.on("close", () => {
          this.redisReady = false;
        });
        client.on("error", (err: Error) => {
          this.redisReady = false;
          this.logger.debug(
            `Redis rate limiter unavailable, using memory fallback: ${err.message}`,
          );
        });

        this.redis = client;
        void client.connect().catch(() => {
          this.redisReady = false;
        });
      } catch {
        this.redis = null;
        this.redisReady = false;
      }
    }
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

  async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    if (this.redis && this.redisReady) {
      try {
        const redisKey = `credify:rl:${key}`;
        const count = await this.redis.incr(redisKey);
        if (count === 1) {
          await this.redis.expire(redisKey, windowSeconds);
        }
        const ttl = await this.redis.ttl(redisKey);
        const retryAfterSeconds = ttl > 0 ? ttl : windowSeconds;
        return {
          allowed: count <= limit,
          remaining: Math.max(0, limit - count),
          retryAfterSeconds,
        };
      } catch {
        this.redisReady = false;
      }
    }

    return this.consumeMemory(key, limit, windowSeconds);
  }

  private consumeMemory(key: string, limit: number, windowSeconds: number): RateLimitResult {
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    const existing = this.memoryBuckets.get(key);

    if (!existing || existing.resetAtMs <= now) {
      const resetAtMs = now + windowMs;
      this.memoryBuckets.set(key, { count: 1, resetAtMs });
      return {
        allowed: 1 <= limit,
        remaining: Math.max(0, limit - 1),
        retryAfterSeconds: windowSeconds,
      };
    }

    existing.count += 1;
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAtMs - now) / 1000));
    return {
      allowed: existing.count <= limit,
      remaining: Math.max(0, limit - existing.count),
      retryAfterSeconds,
    };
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
      this.redisReady = false;
    }
  }
}
