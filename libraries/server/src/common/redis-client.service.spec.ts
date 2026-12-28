import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { Redis, RedisOptions } from "ioredis";
import { RedisClientService } from "./redis-client.service.js";

class FakeRedisClient extends EventEmitter {
  status: string = "wait";
  readonly options: RedisOptions;
  connect = vi.fn(async () => {
    this.status = "ready";
    this.emit("ready");
  });
  publish = vi.fn(async (_channel: string, _message: string) => 1);
  subscribe = vi.fn(async (..._channels: string[]) => 1);
  unsubscribe = vi.fn(async (..._channels: string[]) => 0);
  quit = vi.fn(async () => {
    this.status = "end";
    this.emit("end");
    return "OK";
  });
  disconnect = vi.fn(() => {
    this.status = "end";
    this.emit("end");
  });

  constructor(options: RedisOptions) {
    super();
    this.options = options;
  }
}

describe("RedisClientService (F042 AC-4)", () => {
  it("disables Redis cleanly in unit tests unless FORCE_REDIS_IN_TESTS=true", async () => {
    const factory = vi.fn();
    const svc = new RedisClientService({
      env: { NODE_ENV: "test", REDIS_URL: "redis://localhost:6379" },
      clientFactory: factory as never,
    });

    expect(svc.isEnabled()).toBe(false);
    expect(svc.getCommandClient()).toBeNull();
    expect(svc.isCommandReady()).toBe(false);
    expect(await svc.publish("ch", "msg")).toBe(false);

    const subHandle = await svc.subscribe("ch", () => {});
    expect(subHandle.subscribed).toBe(false);
    await subHandle.unsubscribe();
    expect(factory).not.toHaveBeenCalled();

    await svc.onModuleDestroy();
  });

  it("eagerly connects 1 command client and lazily creates at most 1 multiplexed subscriber client", async () => {
    const created: FakeRedisClient[] = [];
    const factory = vi.fn((_url: string, opts: RedisOptions) => {
      const client = new FakeRedisClient(opts);
      created.push(client);
      return client as unknown as Redis;
    });

    const svc = new RedisClientService({
      env: { NODE_ENV: "production", REDIS_URL: "redis://localhost:6379" },
      clientFactory: factory,
    });

    // Only 1 command client created at construction; subscriber is lazy
    expect(created).toHaveLength(1);
    const cmdClient = created[0]!;
    expect(cmdClient.options.lazyConnect).toBe(true);
    expect(cmdClient.options.enableOfflineQueue).toBe(false);
    expect(cmdClient.connect).toHaveBeenCalledTimes(1);
    expect(svc.isCommandReady()).toBe(true);
    expect(svc.getCommandClient()).toBe(cmdClient);

    // Publish delegates to shared command client
    expect(await svc.publish("credify:jobs:ws:ws_1", '{"ok":true}')).toBe(true);
    expect(cmdClient.publish).toHaveBeenCalledWith("credify:jobs:ws:ws_1", '{"ok":true}');

    // Concurrent subscribe() calls deduplicate subscriber connect() and share 1 subscriber client
    let resolveSubConnect!: () => void;
    const subConnectDeferred = new Promise<void>((resolve) => {
      resolveSubConnect = resolve;
    });

    factory.mockImplementationOnce((_url: string, opts: RedisOptions) => {
      const sub = new FakeRedisClient(opts);
      sub.connect = vi.fn(async () => {
        sub.status = "connecting";
        await subConnectDeferred;
        sub.status = "ready";
        sub.emit("ready");
      });
      created.push(sub);
      return sub as unknown as Redis;
    });

    const receivedA: string[] = [];
    const receivedB: string[] = [];
    const subPromiseA = svc.subscribe("credify:jobs:ws:ws_1", (m) => receivedA.push(m));
    const subPromiseB = svc.subscribe("mcp:sse:sess_1", (m) => receivedB.push(m));

    expect(created).toHaveLength(2);
    const subClient = created[1]!;
    expect(subClient.connect).toHaveBeenCalledTimes(1);

    resolveSubConnect();
    const [handleA, handleB] = await Promise.all([subPromiseA, subPromiseB]);
    expect(handleA.subscribed).toBe(true);
    expect(handleB.subscribed).toBe(true);
    expect(subClient.subscribe).toHaveBeenCalledWith("credify:jobs:ws:ws_1");
    expect(subClient.subscribe).toHaveBeenCalledWith("mcp:sse:sess_1");

    // Multiplexed dispatch isolates exceptions across listeners
    const throwingHandle = await svc.subscribe("credify:jobs:ws:ws_1", () => {
      throw new Error("boom");
    });
    expect(throwingHandle.subscribed).toBe(true);

    subClient.emit("message", "credify:jobs:ws:ws_1", "hello-job");
    subClient.emit("message", "mcp:sse:sess_1", "hello-mcp");
    expect(receivedA).toEqual(["hello-job"]);
    expect(receivedB).toEqual(["hello-mcp"]);

    // Unsubscribing one listener on a shared channel does NOT call Redis UNSUBSCRIBE
    await throwingHandle.unsubscribe();
    expect(subClient.unsubscribe).not.toHaveBeenCalled();

    // Unsubscribing the last listener calls Redis UNSUBSCRIBE once
    await handleA.unsubscribe();
    expect(subClient.unsubscribe).toHaveBeenCalledWith("credify:jobs:ws:ws_1");

    // Reconnect "ready" after "close" automatically re-subscribes still-active channels
    subClient.subscribe.mockClear();
    subClient.emit("close");
    subClient.emit("ready");
    await vi.waitFor(() => {
      expect(subClient.subscribe).toHaveBeenCalledWith("mcp:sse:sess_1");
    });
    expect(subClient.subscribe).not.toHaveBeenCalledWith("credify:jobs:ws:ws_1");

    await handleB.unsubscribe();
    await svc.onModuleDestroy();
    expect(cmdClient.quit).toHaveBeenCalledTimes(1);
    expect(subClient.quit).toHaveBeenCalledTimes(1);
  });

  it("serializes rapid subscribe -> unsubscribe -> subscribe on the same channel without dropping active subscription", async () => {
    const created: FakeRedisClient[] = [];
    const factory = vi.fn((_url: string, opts: RedisOptions) => {
      const client = new FakeRedisClient(opts);
      created.push(client);
      return client as unknown as Redis;
    });

    const svc = new RedisClientService({
      env: { NODE_ENV: "production", REDIS_URL: "redis://localhost:6379" },
      clientFactory: factory,
    });

    const order: string[] = [];
    let releaseUnsub!: () => void;
    const unsubGate = new Promise<void>((resolve) => {
      releaseUnsub = resolve;
    });

    const handle1 = await svc.subscribe("mcp:sse:race", () => {});
    const subClient = created[1]!;
    subClient.subscribe.mockImplementation(async (ch: string) => {
      order.push(`sub:${ch}`);
      return 1;
    });
    subClient.unsubscribe.mockImplementation(async (ch: string) => {
      order.push(`unsub-start:${ch}`);
      await unsubGate;
      order.push(`unsub-end:${ch}`);
      return 0;
    });

    // Kick off unsubscribe (in-flight on wire), then immediately re-subscribe same channel
    const unsubPromise = handle1.unsubscribe();
    await vi.waitFor(() => {
      expect(order).toEqual(["unsub-start:mcp:sse:race"]);
    });

    const received2: string[] = [];
    const resubPromise = svc.subscribe("mcp:sse:race", (m) => received2.push(m));
    releaseUnsub();

    const [, handle2] = await Promise.all([unsubPromise, resubPromise]);
    expect(handle2.subscribed).toBe(true);
    expect(order).toEqual([
      "unsub-start:mcp:sse:race",
      "unsub-end:mcp:sse:race",
      "sub:mcp:sse:race",
    ]);

    subClient.emit("message", "mcp:sse:race", "after-resub");
    expect(received2).toEqual(["after-resub"]);

    await handle2.unsubscribe();
    await svc.onModuleDestroy();
  });

  it("falls back to disconnect() when quit() rejects during onModuleDestroy()", async () => {
    const created: FakeRedisClient[] = [];
    const factory = vi.fn((_url: string, opts: RedisOptions) => {
      const client = new FakeRedisClient(opts);
      client.quit = vi.fn(async () => {
        throw new Error("socket closed");
      });
      created.push(client);
      return client as unknown as Redis;
    });

    const svc = new RedisClientService({
      env: { NODE_ENV: "production", REDIS_URL: "redis://localhost:6379" },
      clientFactory: factory,
    });
    await svc.subscribe("ch:1", () => {});

    await svc.onModuleDestroy();
    expect(created[0]!.disconnect).toHaveBeenCalledTimes(1);
    expect(created[1]!.disconnect).toHaveBeenCalledTimes(1);
  });

  it("returns subscribed=false without blocking when subscriber is in transient close status and re-subscribes on ready", async () => {
    const created: FakeRedisClient[] = [];
    const factory = vi.fn((_url: string, opts: RedisOptions) => {
      const client = new FakeRedisClient(opts);
      created.push(client);
      return client as unknown as Redis;
    });

    const svc = new RedisClientService({
      env: { NODE_ENV: "production", REDIS_URL: "redis://localhost:6379" },
      clientFactory: factory,
    });

    const first = await svc.subscribe("ch:initial", () => {});
    expect(first.subscribed).toBe(true);
    const subClient = created[1]!;

    // Simulate transient closed socket before reconnect
    subClient.status = "close";
    subClient.emit("close");
    subClient.subscribe.mockClear();

    const duringOutage = await svc.subscribe("ch:outage", () => {});
    expect(duringOutage.subscribed).toBe(false);
    expect(subClient.subscribe).not.toHaveBeenCalled();

    // When subscriber reconnects, both active channels are auto-subscribed
    subClient.status = "ready";
    subClient.emit("ready");
    await vi.waitFor(() => {
      expect(subClient.subscribe).toHaveBeenCalledWith("ch:initial");
      expect(subClient.subscribe).toHaveBeenCalledWith("ch:outage");
    });

    await first.unsubscribe();
    await duringOutage.unsubscribe();
    await svc.onModuleDestroy();
  });
});
