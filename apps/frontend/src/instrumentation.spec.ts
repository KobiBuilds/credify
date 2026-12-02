import { afterEach, describe, expect, it } from "vitest";
import { register } from "./instrumentation.js";

describe("Frontend Next.js instrumentation.ts (F021 AC-6)", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("is a clean no-op outside Node.js runtime (edge/browser) and when OTEL/Sentry are disabled", async () => {
    process.env.NEXT_RUNTIME = "edge";
    process.env.OTEL_ENABLED = "true";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4318";
    await expect(register()).resolves.toBeUndefined();

    process.env.NEXT_RUNTIME = "nodejs";
    process.env.OTEL_ENABLED = "false";
    delete process.env.SENTRY_DSN;
    await expect(register()).resolves.toBeUndefined();
  });
});
