import { Inject, Injectable, Logger, OnModuleDestroy, Optional } from "@nestjs/common";
import { Redis, type RedisOptions } from "ioredis";

export const REDIS_CLIENT_OPTIONS = Symbol("REDIS_CLIENT_OPTIONS");

export interface RedisSubscriptionHandle {
  subscribed: boolean;
  unsubscribe: () => Promise<void>;
}

export type RedisClientFactory = (url: string, options: RedisOptions) => Redis;

export interface RedisClientServiceOptions {
  env?: NodeJS.ProcessEnv;
  clientFactory?: RedisClientFactory;
}

const DEFAULT_CONNECT_TIMEOUT_MS = 3_000;

function defaultRetryStrategy(times: number): number {
  return Math.min(times * 250, 5_000);
}

/**
 * Shared NestJS singleton managing at most 2 Redis connections per process (F042 §4.4):
 * - 1 eagerly-connecting command client (GET/SET/DEL/EVAL/PUBLISH/PING) with offline queue disabled.
 * - 1 lazily-connecting multiplexed Pub/Sub subscriber client with serialized per-channel
 *   SUBSCRIBE/UNSUBSCRIBE chains and automatic reconnect re-subscription.
 *
 * Consumer services MUST NEVER call `.connect()`, `.quit()`, or `.disconnect()` on clients
 * returned by this service; shutdown is owned exclusively by `RedisClientService.onModuleDestroy()`.
 */
@Injectable()
export class RedisClientService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisClientService.name);
  private readonly enabled: boolean;
  private readonly redisUrl: string | null;
  private readonly clientFactory: RedisClientFactory;

  private commandClient: Redis | null = null;
  private commandConnectStarted = false;

  private subClient: Redis | null = null;
  private subConnectPromise: Promise<void> | null = null;
  private readonly channelListeners = new Map<string, Set<(message: string) => void>>();
  private readonly subscribedChannels = new Set<string>();
  private readonly channelOpChains = new Map<string, Promise<void>>();
  private destroyed = false;

  static shouldUseRedis(env: NodeJS.ProcessEnv = process.env): boolean {
    const redisUrl = env.REDIS_URL?.trim();
    if (!redisUrl) {
      return false;
    }
    if (env.NODE_ENV === "test" && env.FORCE_REDIS_IN_TESTS !== "true") {
      return false;
    }
    return true;
  }

  constructor(
    @Optional()
    @Inject(REDIS_CLIENT_OPTIONS)
    options?: RedisClientServiceOptions,
  ) {
    const env = options?.env ?? process.env;
    this.clientFactory =
      options?.clientFactory ?? ((url: string, opts: RedisOptions) => new Redis(url, opts));
    this.enabled = RedisClientService.shouldUseRedis(env);
    this.redisUrl = this.enabled ? (env.REDIS_URL?.trim() ?? null) : null;

    if (this.enabled && this.redisUrl) {
      this.initializeCommandClient(this.redisUrl);
    }
  }

  isEnabled(): boolean {
    return this.enabled && !this.destroyed;
  }

  getCommandClient(): Redis | null {
    if (!this.isEnabled()) {
      return null;
    }
    return this.commandClient;
  }

  isCommandReady(): boolean {
    return this.isEnabled() && this.commandClient !== null && this.commandClient.status === "ready";
  }

  async publish(channel: string, message: string): Promise<boolean> {
    const client = this.getCommandClient();
    if (!client || client.status !== "ready") {
      return false;
    }
    try {
      await client.publish(channel, message);
      return true;
    } catch (err) {
      this.logger.debug(
        `Redis PUBLISH failed on channel "${channel}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  async subscribe(
    channel: string,
    listener: (message: string) => void,
  ): Promise<RedisSubscriptionHandle> {
    if (!this.isEnabled()) {
      return {
        subscribed: false,
        unsubscribe: async () => undefined,
      };
    }

    let listeners = this.channelListeners.get(channel);
    if (!listeners) {
      listeners = new Set();
      this.channelListeners.set(channel, listeners);
    }
    listeners.add(listener);

    let subscribed = false;
    try {
      const sub = await this.ensureSubscriberConnected();
      if (sub && !this.destroyed) {
        subscribed = await this.enqueueChannelOp(channel, async () => {
          const current = this.channelListeners.get(channel);
          if (!current || current.size === 0 || this.destroyed || !this.subClient) {
            return false;
          }
          if (!this.subscribedChannels.has(channel)) {
            await this.subClient.subscribe(channel);
            this.subscribedChannels.add(channel);
          }
          return true;
        });
      }
    } catch (err) {
      this.logger.debug(
        `Redis SUBSCRIBE failed for channel "${channel}": ${err instanceof Error ? err.message : String(err)}`,
      );
      subscribed = false;
    }

    let unsubscribed = false;
    const unsubscribe = async (): Promise<void> => {
      if (unsubscribed) {
        return;
      }
      unsubscribed = true;

      const current = this.channelListeners.get(channel);
      if (current) {
        current.delete(listener);
        if (current.size === 0) {
          this.channelListeners.delete(channel);
        }
      }

      await this.enqueueChannelOp(channel, async () => {
        const remaining = this.channelListeners.get(channel);
        if (remaining && remaining.size > 0) {
          return;
        }
        if (this.subscribedChannels.has(channel) && this.subClient && !this.destroyed) {
          this.subscribedChannels.delete(channel);
          await this.subClient.unsubscribe(channel).catch(() => undefined);
        } else {
          this.subscribedChannels.delete(channel);
        }
      }).catch(() => undefined);
    };

    return { subscribed, unsubscribe };
  }

  async onModuleDestroy(): Promise<void> {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.channelListeners.clear();
    this.subscribedChannels.clear();
    this.channelOpChains.clear();
    this.subConnectPromise = null;

    const clients = [this.subClient, this.commandClient];
    this.subClient = null;
    this.commandClient = null;

    await Promise.allSettled(
      clients.map(async (client) => {
        if (!client) {
          return;
        }
        try {
          await client.quit();
        } catch {
          client.disconnect();
        }
      }),
    );
  }

  private initializeCommandClient(url: string): void {
    try {
      const client = this.clientFactory(url, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        connectTimeout: DEFAULT_CONNECT_TIMEOUT_MS,
        retryStrategy: defaultRetryStrategy,
      });

      client.on("error", (err: Error) => {
        this.logger.debug(`Shared Redis command client error: ${err.message}`);
      });

      this.commandClient = client;

      if (!this.commandConnectStarted) {
        this.commandConnectStarted = true;
        void client.connect().catch((err: unknown) => {
          this.logger.debug(
            `Initial shared Redis command connect failed (will retry): ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    } catch (err) {
      this.logger.debug(
        `Failed to construct shared Redis command client: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.commandClient = null;
    }
  }

  private getOrCreateSubscriberClient(): Redis | null {
    if (!this.isEnabled() || !this.redisUrl) {
      return null;
    }
    if (this.subClient) {
      return this.subClient;
    }

    try {
      const sub = this.clientFactory(this.redisUrl, {
        lazyConnect: true,
        enableOfflineQueue: true,
        maxRetriesPerRequest: null,
        connectTimeout: DEFAULT_CONNECT_TIMEOUT_MS,
        retryStrategy: defaultRetryStrategy,
      });

      sub.on("error", (err: Error) => {
        this.logger.debug(`Shared Redis subscriber client error: ${err.message}`);
      });

      sub.on("close", () => {
        this.subscribedChannels.clear();
      });

      sub.on("end", () => {
        this.subscribedChannels.clear();
      });

      sub.on("ready", () => {
        if (this.destroyed) {
          return;
        }
        for (const [channel, listeners] of this.channelListeners.entries()) {
          if (listeners.size === 0) {
            continue;
          }
          void this.enqueueChannelOp(channel, async () => {
            const current = this.channelListeners.get(channel);
            if (!current || current.size === 0 || this.destroyed || !this.subClient) {
              return;
            }
            if (!this.subscribedChannels.has(channel)) {
              await this.subClient.subscribe(channel);
              this.subscribedChannels.add(channel);
            }
          }).catch(() => undefined);
        }
      });

      sub.on("message", (channel: string, message: string) => {
        const listeners = this.channelListeners.get(channel);
        if (!listeners || listeners.size === 0) {
          return;
        }
        for (const fn of Array.from(listeners)) {
          try {
            fn(message);
          } catch (err) {
            this.logger.warn(
              `Redis Pub/Sub listener threw on channel "${channel}": ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      });

      this.subClient = sub;
      return sub;
    } catch (err) {
      this.logger.debug(
        `Failed to construct shared Redis subscriber client: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.subClient = null;
      return null;
    }
  }

  private async ensureSubscriberConnected(): Promise<Redis | null> {
    if (!this.isEnabled()) {
      return null;
    }
    const sub = this.getOrCreateSubscriberClient();
    if (!sub) {
      return null;
    }
    if (sub.status === "ready") {
      return sub;
    }

    if (!this.subConnectPromise) {
      const connectTask = (async () => {
        if (sub.status === "wait") {
          await sub.connect();
        } else if (
          sub.status === "connecting" ||
          sub.status === "connect" ||
          sub.status === "reconnecting"
        ) {
          await new Promise<void>((resolve, reject) => {
            const cleanup = () => {
              sub.off("ready", onReady);
              sub.off("error", onError);
              sub.off("close", onClose);
            };
            const onReady = () => {
              cleanup();
              resolve();
            };
            const onError = (err: Error) => {
              cleanup();
              reject(err);
            };
            const onClose = () => {
              cleanup();
              reject(new Error("Redis subscriber closed before ready."));
            };
            sub.once("ready", onReady);
            sub.once("error", onError);
            sub.once("close", onClose);
          });
        }
      })();

      this.subConnectPromise = connectTask.finally(() => {
        if (this.subConnectPromise === connectTask) {
          this.subConnectPromise = null;
        }
      });
    }

    try {
      await this.subConnectPromise;
      const currentStatus: string = sub.status;
      return this.destroyed || currentStatus !== "ready" ? null : sub;
    } catch {
      return null;
    }
  }

  private enqueueChannelOp<T>(channel: string, op: () => Promise<T>): Promise<T> {
    const prev = this.channelOpChains.get(channel) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(op);
    const sentinel = next.then(
      () => undefined,
      () => undefined,
    );
    this.channelOpChains.set(channel, sentinel);
    void sentinel.finally(() => {
      if (this.channelOpChains.get(channel) === sentinel) {
        this.channelOpChains.delete(channel);
      }
    });
    return next;
  }
}
