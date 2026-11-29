import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { McpOriginGuard } from "./mcp-origin.guard.js";

function makeContext(headers: Record<string, string | undefined>): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ headers }),
    }),
  } as unknown as ExecutionContext;
}

describe("McpOriginGuard (F013)", () => {
  const guard = new McpOriginGuard();

  it("permits headless requests with no Origin header and valid external HTTPS origins", () => {
    expect(guard.canActivate(makeContext({ host: "localhost:4000" }))).toBe(true);
    expect(
      guard.canActivate(makeContext({ host: "localhost:4000", origin: "https://claude.ai" })),
    ).toBe(true);
    expect(
      guard.canActivate(makeContext({ host: "localhost:4000", origin: "https://chatgpt.com" })),
    ).toBe(true);
  });

  it("rejects syntactically invalid Origin headers with 403", () => {
    expect(() =>
      guard.canActivate(makeContext({ host: "localhost:4000", origin: "not-a-valid-url" })),
    ).toThrow(ForbiddenException);
  });

  it("rejects unrecognized Host headers in production to defend against DNS rebinding", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevApi = process.env.API_BASE_URL;
    process.env.NODE_ENV = "production";
    process.env.API_BASE_URL = "https://api.credify.dev/api";

    try {
      expect(guard.canActivate(makeContext({ host: "api.credify.dev" }))).toBe(true);
      expect(() => guard.canActivate(makeContext({ host: "evil-rebind.example" }))).toThrow(
        ForbiddenException,
      );
    } finally {
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
      if (prevApi === undefined) delete process.env.API_BASE_URL;
      else process.env.API_BASE_URL = prevApi;
    }
  });
});
