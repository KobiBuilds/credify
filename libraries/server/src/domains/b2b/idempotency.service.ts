import { createHash } from "node:crypto";
import { ConflictException, Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import { Prisma } from "../../database/generated/prisma/client.js";
import { IdempotencyRecordRepository } from "../../database/repositories/idempotency-record.repository.js";

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

export type IdempotencyReadOnlyLookup =
  | { kind: "NONE" }
  | { kind: "REPLAY"; statusCode: number; responseJson: unknown }
  | { kind: "CONFLICT_PAYLOAD" }
  | { kind: "IN_PROGRESS" };

interface CachedIdempotencyEntry {
  requestHash: string;
  statusCode: number;
  responseJson: unknown;
}

export function canonicalizeJsonValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJsonValue(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  const entries = sortedKeys.map((k) => `${JSON.stringify(k)}:${canonicalizeJsonValue(obj[k])}`);
  return `{${entries.join(",")}}`;
}

export function hashCanonicalRequestBody(body: unknown): string {
  const canonical = canonicalizeJsonValue(body ?? {});
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function buildRedisKey(
  workspaceId: string,
  method: string,
  path: string,
  idempotencyKey: string,
): string {
  const digest = createHash("sha256")
    .update(`${workspaceId}:${method}:${path}:${idempotencyKey}`, "utf8")
    .digest("hex");
  return `credify:idempotency:${digest}`;
}

@Injectable()
export class IdempotencyService implements OnModuleDestroy {
  private readonly logger = new Logger(IdempotencyService.name);
  private redis: Redis | null = null;
  private redisReady = false;

  constructor(private readonly repository: IdempotencyRecordRepository) {
    const redisUrl = process.env.REDIS_URL?.trim();
    const disableRedisInTests =
      process.env.NODE_ENV === "test" && !process.env.FORCE_REDIS_IN_TESTS;

    if (redisUrl && !disableRedisInTests) {
      try {
        const client = new Redis(redisUrl, {
          lazyConnect: true,
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectTimeout: 500,
          retryStrategy: (times: number) => (times > 10 ? null : Math.min(times * 250, 2_000)),
        });

        client.on("ready", () => {
          this.redisReady = true;
        });
        client.on("close", () => {
          this.redisReady = false;
        });
        client.on("error", () => {
          this.redisReady = false;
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

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      const client = this.redis;
      this.redis = null;
      this.redisReady = false;
      await client.quit().catch(() => {
        client.disconnect();
      });
    }
  }

  /**
   * Read-only pre-quota lookup (F008 §4.3 step 3).
   * Never inserts a statusCode=null lock so a subsequent 402 from PlanGateGuard cannot orphan a lock.
   */
  async lookupReadOnly(input: {
    workspaceId: string;
    method: string;
    path: string;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<IdempotencyReadOnlyLookup> {
    const cacheKey = buildRedisKey(
      input.workspaceId,
      input.method,
      input.path,
      input.idempotencyKey,
    );

    const cachedRaw = await this.readRedisCache(cacheKey);
    if (cachedRaw) {
      try {
        const cached = JSON.parse(cachedRaw) as CachedIdempotencyEntry;
        if (cached.requestHash !== input.requestHash) {
          return { kind: "CONFLICT_PAYLOAD" };
        }
        return {
          kind: "REPLAY",
          statusCode: cached.statusCode,
          responseJson: cached.responseJson,
        };
      } catch {
        // Ignore malformed cache entry and fall back to PostgreSQL
      }
    }

    const existing = await this.repository.findByCompositeKey(
      input.workspaceId,
      input.method,
      input.path,
      input.idempotencyKey,
    );

    if (!existing) {
      return { kind: "NONE" };
    }

    if (existing.expiresAt.getTime() <= Date.now()) {
      await this.repository.deleteById(existing.id);
      return { kind: "NONE" };
    }

    if (existing.requestHash !== input.requestHash) {
      return { kind: "CONFLICT_PAYLOAD" };
    }

    if (existing.statusCode === null) {
      return { kind: "IN_PROGRESS" };
    }

    await this.writeRedisCache(cacheKey, {
      requestHash: existing.requestHash,
      statusCode: existing.statusCode,
      responseJson: existing.responseJson,
    });

    return {
      kind: "REPLAY",
      statusCode: existing.statusCode,
      responseJson: existing.responseJson,
    };
  }

  /**
   * Post-guard in-flight lock acquisition (F008 §4.3 step 5).
   * Maps concurrent P2002 unique constraint race cleanly to 409 IDEMPOTENCY_IN_PROGRESS.
   */
  async acquireInFlightLock(input: {
    workspaceId: string;
    method: string;
    path: string;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ recordId: string }> {
    const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);

    try {
      const created = await this.repository.createInFlight({
        workspaceId: input.workspaceId,
        method: input.method,
        path: input.path,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        expiresAt,
      });
      return { recordId: created.id };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new ConflictException({
          code: "IDEMPOTENCY_IN_PROGRESS",
          message: "A request with this Idempotency-Key is currently in progress.",
        });
      }
      throw err;
    }
  }

  async commitResponse(input: {
    recordId: string;
    workspaceId: string;
    method: string;
    path: string;
    idempotencyKey: string;
    requestHash: string;
    statusCode: number;
    responseJson: unknown;
  }): Promise<void> {
    await this.repository.complete(
      input.recordId,
      input.statusCode,
      (input.responseJson ?? null) as Prisma.InputJsonValue,
    );

    const cacheKey = buildRedisKey(
      input.workspaceId,
      input.method,
      input.path,
      input.idempotencyKey,
    );
    await this.writeRedisCache(cacheKey, {
      requestHash: input.requestHash,
      statusCode: input.statusCode,
      responseJson: input.responseJson,
    });
  }

  async rollbackInFlight(recordId: string): Promise<void> {
    try {
      await this.repository.deleteInFlightById(recordId);
    } catch (err) {
      this.logger.warn(
        `Failed to rollback in-flight idempotency record ${recordId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async readRedisCache(key: string): Promise<string | null> {
    if (!this.redis || !this.redisReady) {
      return null;
    }
    try {
      return await this.redis.get(key);
    } catch {
      return null;
    }
  }

  private async writeRedisCache(key: string, entry: CachedIdempotencyEntry): Promise<void> {
    if (!this.redis || !this.redisReady) {
      return;
    }
    try {
      await this.redis.set(key, JSON.stringify(entry), "EX", IDEMPOTENCY_TTL_SECONDS);
    } catch {
      // Non-fatal: PostgreSQL remains the authoritative idempotency store
    }
  }
}
