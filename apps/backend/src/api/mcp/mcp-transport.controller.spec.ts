import { HttpException, HttpStatus } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { MAX_MCP_JSONRPC_BATCH_SIZE } from "@credify/server";
import { McpTransportController } from "./mcp-transport.controller.js";

function createMockResponse() {
  const headers = new Map<string, string>();
  const statusFn = vi.fn().mockReturnThis();
  const jsonFn = vi.fn().mockReturnThis();
  const endFn = vi.fn().mockReturnThis();
  const res = {
    setHeader: vi.fn((k: string, v: string) => {
      headers.set(k.toLowerCase(), v);
    }),
    status: statusFn,
    json: jsonFn,
    end: endFn,
  };
  return { res, headers, statusFn, jsonFn };
}

describe("McpTransportController (SEC-M4 batch cap & weighted token consumption)", () => {
  const principal = {
    orgContext: { organization: { id: "org-1" } },
    workspaceContext: { workspace: { id: "ws-1" } },
    mode: "LIVE" as const,
    principalKey: "key-1",
  };

  it("rejects batches > MAX_MCP_JSONRPC_BATCH_SIZE immediately before session lookup", async () => {
    const mcpServerService = { handleJsonRpcPayload: vi.fn() };
    const mcpSessionService = { getSession: vi.fn(), publishSessionMessage: vi.fn() };
    const rateLimiter = { consume: vi.fn() };
    const controller = new McpTransportController(
      mcpServerService as never,
      mcpSessionService as never,
      rateLimiter as never,
    );

    const oversizedBatch = Array.from({ length: MAX_MCP_JSONRPC_BATCH_SIZE + 1 }, (_, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: "ping",
    }));

    const { res, statusFn, jsonFn } = createMockResponse();
    await controller.handleStreamableHttpPost(
      {
        body: oversizedBatch,
        ip: "127.0.0.1",
        socket: { remoteAddress: "127.0.0.1" },
        mcpPrincipal: principal,
      } as never,
      res as never,
      "session-123",
    );

    expect(statusFn).toHaveBeenCalledWith(200);
    expect(jsonFn).toHaveBeenCalledWith(
      expect.objectContaining({
        jsonrpc: "2.0",
        id: null,
        error: expect.objectContaining({ code: -32600 }),
      }),
    );
    expect(mcpSessionService.getSession).not.toHaveBeenCalled();
    expect(rateLimiter.consume).not.toHaveBeenCalled();
    expect(mcpServerService.handleJsonRpcPayload).not.toHaveBeenCalled();

    // Legacy SSE /messages endpoint also rejects > 20 immediately
    const legacy = createMockResponse();
    await controller.handleLegacySseMessage(
      {
        body: oversizedBatch,
        query: { sessionId: "session-123" },
        ip: "127.0.0.1",
        socket: { remoteAddress: "127.0.0.1" },
        mcpPrincipal: principal,
      } as never,
      legacy.res as never,
    );
    expect(legacy.statusFn).toHaveBeenCalledWith(400);
    expect(legacy.jsonFn).toHaveBeenCalledWith(
      expect.objectContaining({
        jsonrpc: "2.0",
        id: null,
        error: expect.objectContaining({ code: -32600 }),
      }),
    );
    expect(mcpSessionService.getSession).not.toHaveBeenCalled();
  });

  it("charges batch.length - 1 extra tokens up front and throws 429 with Retry-After when exceeded", async () => {
    const mcpServerService = { handleJsonRpcPayload: vi.fn() };
    const mcpSessionService = { getSession: vi.fn() };
    const rateLimiter = {
      consume: vi.fn().mockResolvedValue({
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 42,
      }),
    };
    const controller = new McpTransportController(
      mcpServerService as never,
      mcpSessionService as never,
      rateLimiter as never,
    );

    const batchOf5 = Array.from({ length: 5 }, (_, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: "ping",
    }));

    const { res, headers } = createMockResponse();
    let caught: unknown;
    try {
      await controller.handleStreamableHttpPost(
        {
          body: batchOf5,
          ip: "203.0.113.10",
          socket: { remoteAddress: "203.0.113.10" },
          mcpPrincipal: principal,
        } as never,
        res as never,
      );
    } catch (err) {
      caught = err;
    }

    expect(rateLimiter.consume).toHaveBeenCalledWith("mcp:rpc:203.0.113.10", 1200, 60, 4);
    expect(headers.get("retry-after")).toBe("42");
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(mcpServerService.handleJsonRpcPayload).not.toHaveBeenCalled();
  });

  it("charges batch.length - 1 tokens against org mcpRateLimitPerMin and throws 429 RATE_LIMIT_EXCEEDED with X-RateLimit-Reset (F035 §4.1 #24)", async () => {
    const mcpServerService = { handleJsonRpcPayload: vi.fn() };
    const mcpSessionService = { getSession: vi.fn() };
    const rateLimiter = {
      consume: vi.fn().mockResolvedValue({
        allowed: true,
        remaining: 1195,
        retryAfterSeconds: 60,
        resetAtUnix: 1_900_000_060,
        currentCount: 5,
      }),
    };
    const billingService = {
      consumeOrgRateLimit: vi.fn().mockResolvedValue({
        allowed: false,
        limit: 10,
        remaining: 0,
        retryAfterSeconds: 25,
        resetAtUnix: 1_900_000_025,
        currentCount: 11,
      }),
    };
    const controller = new McpTransportController(
      mcpServerService as never,
      mcpSessionService as never,
      rateLimiter as never,
      undefined,
      billingService as never,
    );

    const batchOf4 = Array.from({ length: 4 }, (_, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: "ping",
    }));

    const { res, headers } = createMockResponse();
    let caught: unknown;
    try {
      await controller.handleStreamableHttpPost(
        {
          body: batchOf4,
          ip: "203.0.113.10",
          socket: { remoteAddress: "203.0.113.10" },
          mcpPrincipal: principal,
        } as never,
        res as never,
      );
    } catch (err) {
      caught = err;
    }

    expect(billingService.consumeOrgRateLimit).toHaveBeenCalledWith(
      "org-1",
      "mcpRateLimitPerMin",
      3,
    );
    expect(headers.get("retry-after")).toBe("25");
    expect(headers.get("x-ratelimit-limit")).toBe("10");
    expect(headers.get("x-ratelimit-reset")).toBe("1900000025");
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(mcpServerService.handleJsonRpcPayload).not.toHaveBeenCalled();
  });
});
