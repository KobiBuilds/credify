import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import type { ApiKeyModeValue } from "@credify/helpers";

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
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;

  // Multiplexed listener registry: channel -> Set of listeners
  private readonly channelListeners = new Map<string, Set<(message: string) => void>>();

  // Bounded in-memory fallback when Redis is unavailable (e.g. unit tests without FORCE_REDIS_IN_TESTS)
  private readonly memorySessions = new Map<
    string,
    { meta: McpSessionMetadata; expiresAtMs: number }
  >();
  private readonly memoryEmitter = new EventEmitter();

  constructor() {
    this.memoryEmitter.setMaxListeners(0);

    const redisUrl = process.env.REDIS_URL?.trim();
    const disableRedisInTests =
      process.env.NODE_ENV === "test" && !process.env.FORCE_REDIS_IN_TESTS;

    if (redisUrl && !disableRedisInTests) {
      try {
        const pub = new Redis(redisUrl, {
          lazyConnect: true,
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectTimeout: 500,
          retryStrategy: (times: number) => Math.min(times * 250, 5_000),
        });
        const sub = new Redis(redisUrl, {
          lazyConnect: true,
          enableOfflineQueue: true,
          maxRetriesPerRequest: null,
          connectTimeout: 500,
          retryStrategy: (times: number) => Math.min(times * 250, 5_000),
        });

        pub.on("error", (err: Error) => {
          this.logger.debug(`MCP Redis pub unavailable: ${err.message}`);
        });

        sub.on("ready", () => {
          // Re-subscribe to any active local channels after reconnect
          const channels = Array.from(this.channelListeners.keys());
          if (channels.length > 0) {
            void sub.subscribe(...channels).catch(() => undefined);
          }
        });
        sub.on("error", (err: Error) => {
          this.logger.debug(`MCP Redis sub unavailable: ${err.message}`);
        });

        sub.on("message", (channel: string, message: string) => {
          const listeners = this.channelListeners.get(channel);
          if (!listeners) return;
          for (const listener of listeners) {
            try {
              listener(message);
            } catch (err) {
              this.logger.warn(
                `MCP SSE listener threw on channel ${channel}: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        });

        this.pubClient = pub;
        this.subClient = sub;
        void pub.connect().catch((err: unknown) => {
          this.logger.debug(
            `Initial MCP Redis pub connect failed (will retry): ${err instanceof Error ? err.message : String(err)}`,
          );
        });
        void sub.connect().catch((err: unknown) => {
          this.logger.debug(
            `Initial MCP Redis sub connect failed (will retry): ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      } catch {
        this.pubClient = null;
        this.subClient = null;
      }
    }
  }

  private isPubReady(): boolean {
    return this.pubClient !== null && this.pubClient.status === "ready";
  }

  private isSubReady(): boolean {
    return this.subClient !== null && this.subClient.status === "ready";
  }

  async onModuleDestroy(): Promise<void> {
    this.channelListeners.clear();
    this.memoryEmitter.removeAllListeners();

    const clients = [this.subClient, this.pubClient];
    this.subClient = null;
    this.pubClient = null;

    for (const client of clients) {
      if (!client) continue;
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    }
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

    if (this.pubClient && this.isPubReady()) {
      try {
        const sessionKey = `${SESSION_KEY_PREFIX}${sessionId}`;
        const principalKey = `${PRINCIPAL_SESSIONS_PREFIX}${input.principalKey}`;
        await this.pubClient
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

    if (this.pubClient && this.isPubReady()) {
      try {
        const sessionKey = `${SESSION_KEY_PREFIX}${sessionId}`;
        const raw = await this.pubClient.get(sessionKey);
        if (!raw) {
          return null;
        }
        if (refreshTtl) {
          await this.pubClient.expire(sessionKey, SESSION_TTL_SECONDS).catch(() => undefined);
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

    if (this.pubClient && this.isPubReady()) {
      try {
        const sessionKey = `${SESSION_KEY_PREFIX}${sessionId}`;
        const raw = await this.pubClient.get(sessionKey);
        await this.pubClient.del(sessionKey);
        if (raw) {
          const meta = JSON.parse(raw) as McpSessionMetadata;
          await this.pubClient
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

    if (this.pubClient && this.isPubReady()) {
      try {
        const setKey = `${PRINCIPAL_SESSIONS_PREFIX}${principalKey}`;
        const sessionIds = await this.pubClient.smembers(setKey);
        if (sessionIds.length > 0) {
          const keys = sessionIds.map((id) => `${SESSION_KEY_PREFIX}${id}`);
          await this.pubClient.del(...keys, setKey);
        } else {
          await this.pubClient.del(setKey);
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
    let listeners = this.channelListeners.get(channel);
    const isFirstListener = !listeners;
    if (!listeners) {
      listeners = new Set();
      this.channelListeners.set(channel, listeners);
    }
    listeners.add(onMessage);

    if (this.subClient && this.isSubReady()) {
      if (isFirstListener) {
        await this.subClient.subscribe(channel).catch(() => undefined);
      }
    } else {
      this.memoryEmitter.on(channel, onMessage);
    }

    return async () => {
      const current = this.channelListeners.get(channel);
      if (current) {
        current.delete(onMessage);
        if (current.size === 0) {
          this.channelListeners.delete(channel);
          if (this.subClient && this.isSubReady()) {
            await this.subClient.unsubscribe(channel).catch(() => undefined);
          }
        }
      }
      this.memoryEmitter.off(channel, onMessage);
    };
  }

  async publishSessionMessage(sessionId: string, payload: unknown): Promise<void> {
    const channel = `${SSE_CHANNEL_PREFIX}${sessionId}`;
    const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);

    if (this.pubClient && this.isPubReady()) {
      try {
        await this.pubClient.publish(channel, serialized);
        return;
      } catch (err) {
        this.logger.debug(
          `MCP Redis publishSessionMessage failed, using memory emitter: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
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
