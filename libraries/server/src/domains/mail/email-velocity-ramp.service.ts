import { createHash } from "node:crypto";
import { Inject, Injectable, Logger, type OnModuleDestroy, Optional } from "@nestjs/common";
import { Redis } from "ioredis";
import { resolveNewOrgEmailRampDay1, resolveNewOrgEmailRampDay7 } from "@credify/helpers";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { MetricsService } from "../../observability/metrics.service.js";
import { BILLING_EMAIL_PORT, type BillingEmailPort } from "../billing/billing.tokens.js";
import {
  SafetyLimitExceededException,
  markQuotaRejectionRecorded,
} from "../billing/safety-limit-exceeded.exception.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * DAY_MS;
const MAX_MEMORY_KEYS = 2_000;

/**
 * Atomic Redis Lua script: checks projected unique recipient count BEFORE calling SADD
 * so rejected bursts never pollute the org's daily velocity ramp set (F036 §4.5 / AC-6).
 *
 * Returns { allowed (0|1), usageAfterOrCurrent, projected }.
 */
const VELOCITY_RAMP_LUA = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
local current = redis.call('SCARD', key)
local newCount = 0
for i = 3, #ARGV do
  if redis.call('SISMEMBER', key, ARGV[i]) == 0 then
    newCount = newCount + 1
  end
end
local projected = current + newCount
if projected > limit then
  return {0, current, projected}
end
if newCount > 0 then
  for i = 3, #ARGV do
    redis.call('SADD', key, ARGV[i])
  end
  redis.call('EXPIRE', key, ttl)
end
return {1, projected, projected}
`;

export class EmailVelocityRampExceededError extends Error {
  readonly code = "EMAIL_VELOCITY_RAMP_EXCEEDED";
  readonly organizationId: string;
  readonly limit: number;
  readonly retryAfterSeconds: number;

  constructor(organizationId: string, limit: number, retryAfterSeconds: number) {
    super(
      `New-organization daily email velocity ramp limit (${limit} unique recipients/day) exceeded for organization "${organizationId}".`,
    );
    this.name = "EmailVelocityRampExceededError";
    this.organizationId = organizationId;
    this.limit = limit;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function hashRecipientEmail(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase(), "utf8").digest("hex");
}

function formatUtcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function getNextUtcMidnightMs(now: Date): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0);
}

@Injectable()
export class EmailVelocityRampService implements OnModuleDestroy {
  private readonly logger = new Logger(EmailVelocityRampService.name);
  private redis: Redis | null = null;
  private readonly memorySets = new Map<string, { hashes: Set<string>; expiresAtMs: number }>();

  constructor(
    private readonly organizationRepository: OrganizationRepository,
    @Optional()
    @Inject(BILLING_EMAIL_PORT)
    private readonly billingEmailPort?: BillingEmailPort,
    @Optional()
    private readonly metricsService?: MetricsService,
  ) {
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
            `Redis velocity ramp unavailable, using memory fallback: ${err.message}`,
          );
        });
        this.redis = client;
        void client.connect().catch((err: unknown) => {
          this.logger.debug(
            `Initial Redis velocity ramp connect failed (will retry): ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      } catch {
        this.redis = null;
      }
    }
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
    this.memorySets.clear();
  }

  /**
   * Enforces the Free Cloud unverified new-org daily unique external recipient ramp (F036 §4.5):
   * - `< 24h`: max `NEW_ORG_EMAIL_RAMP_DAY1` (default 25)
   * - `< 7d`: max `NEW_ORG_EMAIL_RAMP_DAY7` (default 100)
   * - Lifted automatically upon domain verification, active custom SMTP/SES, paid plan, or org age >= 7d.
   */
  async assertWithinVelocityRamp(
    organizationId: string,
    recipientEmails: ReadonlyArray<string>,
    options?: {
      mode?: "sync" | "async";
      excludeEmail?: string | null;
      now?: Date;
    },
  ): Promise<void> {
    const billingEnabled = this.billingEmailPort
      ? this.billingEmailPort.isBillingEnabled()
      : process.env.BILLING_ENABLED?.trim() === "true";
    if (!billingEnabled) {
      return;
    }

    const normalizedExclude = options?.excludeEmail?.trim().toLowerCase() ?? null;
    const uniqueHashes = Array.from(
      new Set(
        recipientEmails
          .map((email) => email.trim().toLowerCase())
          .filter((email) => email.length > 0 && email !== normalizedExclude)
          .map(hashRecipientEmail),
      ),
    );
    if (uniqueHashes.length === 0) {
      return;
    }

    const rampState = await this.organizationRepository.findEmailRampStateById(organizationId);
    if (!rampState) {
      return;
    }

    // Lifted when domain is verified
    if (rampState.verifiedDomain !== null) {
      return;
    }

    // Lifted when org has active custom SMTP or SES DKIM mail
    if (
      rampState.smtpConfig &&
      rampState.smtpConfig.activeMode !== "PLATFORM_DEFAULT" &&
      rampState.smtpConfig.verificationStatus === "VERIFIED"
    ) {
      return;
    }

    // Lifted when org is not on the default Free plan
    const defaultPlanKey = this.billingEmailPort?.getDefaultPlanKey?.() ?? "free";
    if (rampState.planKey !== defaultPlanKey) {
      return;
    }

    const now = options?.now ?? new Date();
    const ageMs = now.getTime() - rampState.createdAt.getTime();
    if (ageMs >= SEVEN_DAYS_MS) {
      return;
    }

    const limit = ageMs < DAY_MS ? resolveNewOrgEmailRampDay1() : resolveNewOrgEmailRampDay7();
    const dayKey = formatUtcDay(now);
    const redisKey = `org:${organizationId}:email-ramp:${dayKey}`;
    const nextMidnightMs = getNextUtcMidnightMs(now);
    const retryAfterSeconds = Math.max(1, Math.ceil((nextMidnightMs - now.getTime()) / 1000));
    const ttlSeconds = retryAfterSeconds + 3600;

    const outcome = await this.checkAndRecordHashes(
      redisKey,
      uniqueHashes,
      limit,
      ttlSeconds,
      now.getTime(),
    );
    if (outcome.allowed) {
      return;
    }

    this.metricsService?.recordQuotaRejection("EMAIL_VELOCITY_RAMP_EXCEEDED", "emailVelocityRamp");
    this.logger.warn("New-organization daily email velocity ramp exceeded.", {
      errorCode: "EMAIL_VELOCITY_RAMP_EXCEEDED",
      metric: "emailVelocityRamp",
      httpStatus: 429,
      organizationId,
      currentUsage: outcome.currentUsage,
      effectiveLimit: limit,
      requestedUnique: uniqueHashes.length,
    });

    const mode = options?.mode ?? "sync";
    if (mode === "async") {
      throw new EmailVelocityRampExceededError(organizationId, limit, retryAfterSeconds);
    }

    const resetAtUnix = Math.ceil(nextMidnightMs / 1000);
    throw markQuotaRejectionRecorded(
      new SafetyLimitExceededException({
        code: "EMAIL_VELOCITY_RAMP_EXCEEDED",
        metric: "emailVelocityRamp",
        currentUsage: outcome.currentUsage,
        effectiveLimit: limit,
        retryAfterSeconds,
        resetAtUnix,
        message: `New-organization daily email ramp limit (${limit} unique recipients/day) exceeded. Verify your organization domain on /domains or upgrade your plan to lift this limit.`,
      }),
    );
  }

  private async checkAndRecordHashes(
    key: string,
    hashes: string[],
    limit: number,
    ttlSeconds: number,
    nowMs: number,
  ): Promise<{ allowed: boolean; currentUsage: number }> {
    if (this.redis && this.redis.status === "ready") {
      try {
        const raw = (await this.redis.eval(
          VELOCITY_RAMP_LUA,
          1,
          key,
          String(limit),
          String(ttlSeconds),
          ...hashes,
        )) as [number, number, number];
        return {
          allowed: Number(raw[0]) === 1,
          currentUsage: Number(raw[1]) || 0,
        };
      } catch (err) {
        this.logger.debug(
          `Redis velocity ramp EVAL failed, falling back to memory: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return this.checkAndRecordInMemory(key, hashes, limit, ttlSeconds, nowMs);
  }

  private checkAndRecordInMemory(
    key: string,
    hashes: string[],
    limit: number,
    ttlSeconds: number,
    nowMs: number,
  ): { allowed: boolean; currentUsage: number } {
    let entry = this.memorySets.get(key);
    if (entry && entry.expiresAtMs <= nowMs) {
      this.memorySets.delete(key);
      entry = undefined;
    }

    const currentSet = entry?.hashes ?? new Set<string>();
    let newCount = 0;
    for (const hash of hashes) {
      if (!currentSet.has(hash)) {
        newCount += 1;
      }
    }

    const currentUsage = currentSet.size;
    if (currentUsage + newCount > limit) {
      return { allowed: false, currentUsage };
    }

    if (!entry) {
      if (this.memorySets.size >= MAX_MEMORY_KEYS) {
        const oldestKey = this.memorySets.keys().next().value;
        if (oldestKey !== undefined) {
          this.memorySets.delete(oldestKey);
        }
      }
      entry = {
        hashes: new Set<string>(),
        expiresAtMs: nowMs + ttlSeconds * 1000,
      };
      this.memorySets.set(key, entry);
    }

    for (const hash of hashes) {
      entry.hashes.add(hash);
    }
    entry.expiresAtMs = nowMs + ttlSeconds * 1000;

    return { allowed: true, currentUsage: entry.hashes.size };
  }
}
