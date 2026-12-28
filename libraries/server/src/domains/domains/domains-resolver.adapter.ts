import { Injectable, Logger, type OnModuleDestroy, Optional } from "@nestjs/common";
import type { Redis } from "ioredis";
import { RedisClientService } from "../../common/redis-client.service.js";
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

  constructor(
    private readonly customDomainRepository: CustomDomainRepository,
    @Optional() private readonly redisClientService?: RedisClientService,
  ) {}

  private getReadyRedis(): Redis | null {
    const client = this.redisClientService?.getCommandClient() ?? null;
    return client && client.status === "ready" ? client : null;
  }

  async resolveOrganizationByHost(rawHost: string): Promise<ResolvedCustomHostOrg | null> {
    const normalized = normalizeIncomingHostname(rawHost);
    if (!normalized) {
      return null;
    }

    const redis = this.getReadyRedis();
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
    if (redis && redis.status === "ready") {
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

    const redis = this.getReadyRedis();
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
    if (redis && redis.status === "ready") {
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
    const redis = this.getReadyRedis();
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
    // Shared Redis lifecycle is owned by RedisClientService.
  }
}
