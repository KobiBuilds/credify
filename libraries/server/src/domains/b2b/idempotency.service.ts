import { createHash } from "node:crypto";
import { ConflictException, Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import { Prisma } from "../../database/generated/prisma/client.js";
import { IdempotencyRecordRepository } from "../../database/repositories/idempotency-record.repository.js";

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_REDIS_CACHE_TTL_SECONDS = 300;
const IDEMPOTENCY_REDIS_MAX_BYTES = 16_384;
const IDEMPOTENCY_IN_FLIGHT_LEASE_MS = 120_000;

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
          retryStrategy: (times: number) => Math.min(times * 250, 5_000),
        });

        client.on("error", (err: Error) => {
          this.logger.debug(
            `Redis idempotency cache unavailable, falling back to PostgreSQL: ${err.message}`,
          );
        });

        this.redis = client;
        void client.connect().catch((err: unknown) => {
          this.logger.debug(
            `Initial Redis idempotency connect failed (will retry): ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      } catch {
        this.redis = null;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      const client = this.redis;
      this.redis = null;
      await client.quit().catch(() => {
        client.disconnect();
      });
    }
  }

  /**
   * Read-only pre-quota lookup (F008 §4.3 step 3, F040 §4.4).
   * Never inserts a statusCode=null lock so a subsequent 402 from PlanGateGuard cannot orphan a lock.
   * Reclaims crashed in-flight locks older than 120 seconds.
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

    const nowMs = Date.now();
    if (existing.expiresAt.getTime() <= nowMs) {
      await this.repository.deleteById(existing.id);
      return { kind: "NONE" };
    }

    if (existing.statusCode === null) {
      if (nowMs - existing.createdAt.getTime() > IDEMPOTENCY_IN_FLIGHT_LEASE_MS) {
        await this.repository.deleteStaleInFlightById(
          existing.id,
          new Date(nowMs - IDEMPOTENCY_IN_FLIGHT_LEASE_MS),
        );
        return { kind: "NONE" };
      }
      if (existing.requestHash !== input.requestHash) {
        return { kind: "CONFLICT_PAYLOAD" };
      }
      return { kind: "IN_PROGRESS" };
    }

    if (existing.requestHash !== input.requestHash) {
      return { kind: "CONFLICT_PAYLOAD" };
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
   * Post-guard in-flight lock acquisition (F008 §4.3 step 5, F040 §4.4).
   * Atomically reclaims stale (>120s) statusCode=null locks on P2002 before failing with 409.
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
        const staleBefore = new Date(Date.now() - IDEMPOTENCY_IN_FLIGHT_LEASE_MS);
        const reclaimed = await this.repository.deleteStaleInFlightByCompositeKey(
          input.workspaceId,
          input.method,
          input.path,
          input.idempotencyKey,
          staleBefore,
        );
        if (reclaimed > 0) {
          try {
            const retried = await this.repository.createInFlight({
              workspaceId: input.workspaceId,
              method: input.method,
              path: input.path,
              idempotencyKey: input.idempotencyKey,
              requestHash: input.requestHash,
              expiresAt,
            });
            return { recordId: retried.id };
          } catch (retryErr) {
            if (
              !(retryErr instanceof Prisma.PrismaClientKnownRequestError) ||
              retryErr.code !== "P2002"
            ) {
              throw retryErr;
            }
          }
        }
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
    if (!this.redis || this.redis.status !== "ready") {
      return null;
    }
    try {
      return await this.redis.get(key);
    } catch {
      return null;
    }
  }

  private async writeRedisCache(key: string, entry: CachedIdempotencyEntry): Promise<void> {
    if (!this.redis || this.redis.status !== "ready") {
      return;
    }
    try {
      const serialized = JSON.stringify(entry);
      if (Buffer.byteLength(serialized, "utf8") > IDEMPOTENCY_REDIS_MAX_BYTES) {
        return;
      }
      await this.redis.set(key, serialized, "EX", IDEMPOTENCY_REDIS_CACHE_TTL_SECONDS);
    } catch {
      // Non-fatal: PostgreSQL remains the authoritative idempotency store
    }
  }
}
