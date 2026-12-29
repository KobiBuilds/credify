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

function primaryCacheKey(organizationId: string, workspaceId?: string | null): string {
  return `credify:domain:primary:${organizationId}:${workspaceId ?? "org"}`;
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
          const parsed = JSON.parse(cached) as Partial<ResolvedCustomHostOrg>;
          if (parsed.organizationId && parsed.organizationSlug && parsed.hostname) {
            return {
              organizationId: parsed.organizationId,
              workspaceId: parsed.workspaceId ?? null,
              organizationSlug: parsed.organizationSlug,
              hostname: parsed.hostname,
              isPrimary: Boolean(parsed.isPrimary),
            };
          }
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

  private async resolvePrimaryForExactScope(
    organizationId: string,
    workspaceId: string | null,
  ): Promise<string | null> {
    const redis = this.getReadyRedis();
    const key = primaryCacheKey(organizationId, workspaceId);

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
      typeof this.customDomainRepository.findPrimaryActiveByScope === "function"
        ? await this.customDomainRepository.findPrimaryActiveByScope(organizationId, workspaceId)
        : workspaceId === null
          ? await this.customDomainRepository.findPrimaryActiveByOrganizationId(organizationId)
          : null;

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

  async resolvePrimaryDomainByOrganizationId(
    organizationId: string,
    workspaceId?: string | null,
  ): Promise<string | null> {
    if (!organizationId) {
      return null;
    }

    if (workspaceId) {
      const wsPrimary = await this.resolvePrimaryForExactScope(organizationId, workspaceId);
      if (wsPrimary) {
        return wsPrimary;
      }
    }

    return this.resolvePrimaryForExactScope(organizationId, null);
  }

  async invalidateDomainCache(
    organizationId: string,
    hostnames: string[] = [],
    workspaceScope?: string | null | readonly string[],
  ): Promise<void> {
    const redis = this.getReadyRedis();
    if (!redis) {
      return;
    }

    const keys = new Set<string>();
    if (Array.isArray(workspaceScope)) {
      keys.add(primaryCacheKey(organizationId, null));
      for (const wsId of workspaceScope) {
        keys.add(primaryCacheKey(organizationId, wsId));
      }
    } else if (typeof workspaceScope === "string" && workspaceScope.length > 0) {
      keys.add(primaryCacheKey(organizationId, workspaceScope));
    } else {
      keys.add(primaryCacheKey(organizationId, null));
    }

    for (const rawHost of hostnames) {
      const normalized = normalizeIncomingHostname(rawHost);
      if (normalized) {
        keys.add(hostCacheKey(normalized));
      }
    }

    try {
      await redis.del(...Array.from(keys));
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
