import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { Injectable, Logger, OnModuleDestroy, Optional } from "@nestjs/common";
import type { Redis } from "ioredis";
import type { ApiKeyModeValue } from "@credify/helpers";
import { RedisClientService } from "../../common/redis-client.service.js";

export interface McpSessionMetadata {
  sessionId: string;
  organizationId: string;
  workspaceId: string;
  mode: ApiKeyModeValue;
  principalKey: string; // "apikey:<id>" | "oauth:<familyId>"
  createdAt: string;
}

const SESSION_TTL_SECONDS = 24 * 60 * 60; // 24 hours sliding
const SESSION_KEY_PREFIX = "mcp:session:";
const PRINCIPAL_SESSIONS_PREFIX = "mcp:principal-sessions:";
const SSE_CHANNEL_PREFIX = "mcp:sse:";

@Injectable()
export class McpSessionService implements OnModuleDestroy {
  private readonly logger = new Logger(McpSessionService.name);

  // Bounded in-memory fallback when Redis is unavailable (e.g. unit tests without FORCE_REDIS_IN_TESTS)
  private readonly memorySessions = new Map<
    string,
    { meta: McpSessionMetadata; expiresAtMs: number }
  >();
  private readonly memoryEmitter = new EventEmitter();
  private readonly activeSessionCleanups = new Set<() => Promise<void>>();

  constructor(@Optional() private readonly redisClientService?: RedisClientService) {
    this.memoryEmitter.setMaxListeners(0);
  }

  private getReadyRedis(): Redis | null {
    const client = this.redisClientService?.getCommandClient() ?? null;
    return client && client.status === "ready" ? client : null;
  }

  async onModuleDestroy(): Promise<void> {
    this.memoryEmitter.removeAllListeners();
    const cleanups = Array.from(this.activeSessionCleanups);
    this.activeSessionCleanups.clear();
    await Promise.allSettled(cleanups.map((cleanup) => cleanup()));
  }

  async createSession(input: {
    organizationId: string;
    workspaceId: string;
    mode: ApiKeyModeValue;
    principalKey: string;
  }): Promise<McpSessionMetadata> {
    const sessionId = `mcp_sess_${randomUUID()}`;
    const meta: McpSessionMetadata = {
      sessionId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      mode: input.mode,
      principalKey: input.principalKey,
      createdAt: new Date().toISOString(),
    };

    const serialized = JSON.stringify(meta);

    const redis = this.getReadyRedis();
    if (redis) {
      try {
        const sessionKey = `${SESSION_KEY_PREFIX}${sessionId}`;
        const principalKey = `${PRINCIPAL_SESSIONS_PREFIX}${input.principalKey}`;
        await redis
          .multi()
          .set(sessionKey, serialized, "EX", SESSION_TTL_SECONDS)
          .sadd(principalKey, sessionId)
          .expire(principalKey, SESSION_TTL_SECONDS)
          .exec();
        return meta;
      } catch (err) {
        this.logger.debug(
          `MCP Redis createSession failed, using memory fallback: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    this.pruneMemorySessions();
    this.memorySessions.set(sessionId, {
      meta,
      expiresAtMs: Date.now() + SESSION_TTL_SECONDS * 1000,
    });
    return meta;
  }

  async getSession(sessionId: string, refreshTtl = true): Promise<McpSessionMetadata | null> {
    if (!sessionId || !sessionId.startsWith("mcp_sess_")) {
      return null;
    }

    const redis = this.getReadyRedis();
    if (redis) {
      try {
        const sessionKey = `${SESSION_KEY_PREFIX}${sessionId}`;
        const raw = await redis.get(sessionKey);
        if (!raw) {
          return null;
        }
        if (refreshTtl) {
          await redis.expire(sessionKey, SESSION_TTL_SECONDS).catch(() => undefined);
        }
        return JSON.parse(raw) as McpSessionMetadata;
      } catch (err) {
        this.logger.debug(
          `MCP Redis getSession failed, using memory fallback: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const entry = this.memorySessions.get(sessionId);
    if (!entry) return null;
    if (entry.expiresAtMs <= Date.now()) {
      this.memorySessions.delete(sessionId);
      return null;
    }
    if (refreshTtl) {
      entry.expiresAtMs = Date.now() + SESSION_TTL_SECONDS * 1000;
    }
    return entry.meta;
  }

  async deleteSession(sessionId: string): Promise<void> {
    if (!sessionId) return;

    const redis = this.getReadyRedis();
    if (redis) {
      try {
        const sessionKey = `${SESSION_KEY_PREFIX}${sessionId}`;
        const raw = await redis.get(sessionKey);
        await redis.del(sessionKey);
        if (raw) {
          const meta = JSON.parse(raw) as McpSessionMetadata;
          await redis
            .srem(`${PRINCIPAL_SESSIONS_PREFIX}${meta.principalKey}`, sessionId)
            .catch(() => undefined);
        }
        return;
      } catch (err) {
        this.logger.debug(
          `MCP Redis deleteSession failed, falling back to memory: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    this.memorySessions.delete(sessionId);
  }

  async revokePrincipalSessions(principalKey: string): Promise<void> {
    if (!principalKey) return;

    const redis = this.getReadyRedis();
    if (redis) {
      try {
        const setKey = `${PRINCIPAL_SESSIONS_PREFIX}${principalKey}`;
        const sessionIds = await redis.smembers(setKey);
        if (sessionIds.length > 0) {
          const keys = sessionIds.map((id) => `${SESSION_KEY_PREFIX}${id}`);
          await redis.del(...keys, setKey);
        } else {
          await redis.del(setKey);
        }
        return;
      } catch (err) {
        this.logger.debug(
          `MCP Redis revokePrincipalSessions failed, falling back to memory: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    for (const [sid, entry] of this.memorySessions.entries()) {
      if (entry.meta.principalKey === principalKey) {
        this.memorySessions.delete(sid);
      }
    }
  }

  async subscribeSession(
    sessionId: string,
    onMessage: (payload: string) => void,
  ): Promise<() => Promise<void>> {
    const channel = `${SSE_CHANNEL_PREFIX}${sessionId}`;
    this.memoryEmitter.on(channel, onMessage);

    const redisHandle = this.redisClientService?.isEnabled()
      ? await this.redisClientService.subscribe(channel, onMessage)
      : null;

    let cleanedUp = false;
    const cleanup = async () => {
      if (cleanedUp) return;
      cleanedUp = true;
      this.activeSessionCleanups.delete(cleanup);
      this.memoryEmitter.off(channel, onMessage);
      if (redisHandle) {
        await redisHandle.unsubscribe().catch(() => undefined);
      }
    };
    this.activeSessionCleanups.add(cleanup);
    return cleanup;
  }

  async publishSessionMessage(sessionId: string, payload: unknown): Promise<void> {
    const channel = `${SSE_CHANNEL_PREFIX}${sessionId}`;
    const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);

    const published = await this.redisClientService?.publish(channel, serialized);
    if (published) {
      return;
    }

    this.memoryEmitter.emit(channel, serialized);
  }

  private pruneMemorySessions(): void {
    const now = Date.now();
    for (const [sid, entry] of this.memorySessions.entries()) {
      if (entry.expiresAtMs <= now) {
        this.memorySessions.delete(sid);
      }
    }
  }
}
