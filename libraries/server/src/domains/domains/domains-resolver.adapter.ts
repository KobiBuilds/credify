import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import { CustomDomainRepository } from "../../database/repositories/custom-domain.repository.js";
import type { DomainResolverPort, ResolvedCustomHostOrg } from "../keys/domain-resolver.port.js";
import { normalizeIncomingHostname } from "./hostname.util.js";

const DOMAIN_CACHE_TTL_SECONDS = 60;
const NEGATIVE_CACHE_SENTINEL = "__NONE__";

function hostCacheKey(hostname: string): string {
  return `credify:domain:host:${hostname}`;
}

function primaryCacheKey(organizationId: string): string {
  return `credify:domain:primary:${organizationId}`;
}

@Injectable()
export class DomainsResolverAdapter implements DomainResolverPort, OnModuleDestroy {
  private readonly logger = new Logger(DomainsResolverAdapter.name);
  private redis: Redis | null = null;
  private redisInitialized = false;

  constructor(private readonly customDomainRepository: CustomDomainRepository) {}

  private getRedis(): Redis | null {
    if (this.redisInitialized) {
      return this.redis;
    }
    this.redisInitialized = true;

    const url = process.env.REDIS_URL?.trim();
    const skipRedis =
      process.env.NODE_ENV === "test" && process.env.FORCE_REDIS_IN_TESTS !== "true";
    if (!url || skipRedis) {
      return null;
    }

    try {
      const client = new Redis(url, {
        maxRetriesPerRequest: 1,
        enableReadyCheck: false,
        lazyConnect: true,
      });
      client.on("error", (err) => {
        this.logger.warn(`Redis domain cache error (falling back to DB): ${err.message}`);
      });
      this.redis = client;
    } catch (err) {
      this.logger.warn(
        `Failed to initialize Redis domain cache: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.redis = null;
    }

    return this.redis;
  }

  async resolveOrganizationByHost(rawHost: string): Promise<ResolvedCustomHostOrg | null> {
    const normalized = normalizeIncomingHostname(rawHost);
    if (!normalized) {
      return null;
    }

    const redis = this.getRedis();
    const key = hostCacheKey(normalized);

    if (redis) {
      try {
        const cached = await redis.get(key);
        if (cached === NEGATIVE_CACHE_SENTINEL) {
          return null;
        }
        if (cached) {
          return JSON.parse(cached) as ResolvedCustomHostOrg;
        }
      } catch (err) {
        this.logger.warn(
          `Redis GET failed for ${key}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const found = await this.customDomainRepository.findVerifiedActiveByHostname(normalized);
    if (redis) {
      try {
        await redis.set(
          key,
          found ? JSON.stringify(found) : NEGATIVE_CACHE_SENTINEL,
          "EX",
          DOMAIN_CACHE_TTL_SECONDS,
        );
      } catch (err) {
        this.logger.warn(
          `Redis SET failed for ${key}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return found;
  }

  async resolveOrganizationSlugByHost(rawHost: string): Promise<string | null> {
    const resolved = await this.resolveOrganizationByHost(rawHost);
    return resolved?.organizationSlug ?? null;
  }

  async resolvePrimaryDomainByOrganizationId(organizationId: string): Promise<string | null> {
    if (!organizationId) {
      return null;
    }

    const redis = this.getRedis();
    const key = primaryCacheKey(organizationId);

    if (redis) {
      try {
        const cached = await redis.get(key);
        if (cached === NEGATIVE_CACHE_SENTINEL) {
          return null;
        }
        if (cached) {
          return cached;
        }
      } catch (err) {
        this.logger.warn(
          `Redis GET failed for ${key}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const primaryHostname =
      await this.customDomainRepository.findPrimaryActiveByOrganizationId(organizationId);
    if (redis) {
      try {
        await redis.set(
          key,
          primaryHostname ?? NEGATIVE_CACHE_SENTINEL,
          "EX",
          DOMAIN_CACHE_TTL_SECONDS,
        );
      } catch (err) {
        this.logger.warn(
          `Redis SET failed for ${key}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return primaryHostname;
  }

  async invalidateDomainCache(organizationId: string, hostnames: string[] = []): Promise<void> {
    const redis = this.getRedis();
    if (!redis) {
      return;
    }

    const keys = [primaryCacheKey(organizationId)];
    for (const rawHost of hostnames) {
      const normalized = normalizeIncomingHostname(rawHost);
      if (normalized) {
        keys.push(hostCacheKey(normalized));
      }
    }

    try {
      await redis.del(...keys);
    } catch (err) {
      this.logger.warn(
        `Redis DEL failed for domain cache invalidation: ${err instanceof Error ? err.message : String(err)}`,
      );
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
  }
}
