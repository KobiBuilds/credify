import { afterEach, describe, expect, it } from "vitest";
import { MetricsService, normalizeExpressRoute, toStatusClass } from "./metrics.service.js";
import { startMetricsServer } from "./metrics-server.js";
import {
  getActiveObservabilityHandle,
  initObservability,
  parseOtlpHeaders,
  resolveOtlpTracesUrl,
} from "./otel.bootstrap.js";
import { redactSensitiveData, redactString } from "./redact.util.js";
import { RequestContextStore } from "./request-context.store.js";
import { initSentry, isSentryInitialized, scrubSentryEvent } from "./sentry.bootstrap.js";
import { createCredifyLogger } from "./structured-logger.service.js";

describe("F021 Observability Spine Unit Suite", () => {
  const originalEnv = { ...process.env };

  afterEach(async () => {
    const handle = getActiveObservabilityHandle();
    if (handle) {
      await handle.shutdown();
    }
    process.env = { ...originalEnv };
  });

  it("redacts sensitive object keys and secret patterns in strings and errors (AC-1)", () => {
    const sampleJwt = [
      Buffer.from('{"alg":"HS256"}').toString("base64url"),
      Buffer.from('{"sub":"user-1"}').toString("base64url"),
      "syntheticSigPart",
    ].join(".");
    const samplePem = [
      ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
      "synthetic-base64-key-body-for-redaction-unit-test",
      ["-----END", "PRIVATE KEY-----"].join(" "),
    ].join("\n");
    const sampleStripeKey = ["sk", "live", "abc123"].join("_");
    const sampleStripeWh = ["whsec", "xyz789"].join("_");
    const input = {
      password: "super-secret-password",
      authorization: `Bearer ${sampleJwt}`,
      nested: {
        apiKey: "cred_live_abc123456789",
        webhookSecret: "cred_whs_0123456789abcdef",
        safeField: "ok-value",
        note: `Tokens: cred_test_123 cred_mcp_live_abc cred_mcpr_xyz enc:v1:k1:YWJj ${sampleStripeKey} ${sampleStripeWh}`,
        pem: samplePem,
      },
      err: new Error(`Failed with Bearer ${sampleJwt}`),
    };

    const redacted = redactSensitiveData(input);
    expect(redacted.password).toBe("[REDACTED]");
    expect(redacted.authorization).toBe("[REDACTED]");
    expect(redacted.nested.apiKey).toBe("[REDACTED]");
    expect(redacted.nested.webhookSecret).toBe("[REDACTED]");
    expect(redacted.nested.safeField).toBe("ok-value");
    expect(redacted.nested.note).not.toContain("cred_test_123");
    expect(redacted.nested.note).not.toContain("cred_mcp_live_abc");
    expect(redacted.nested.note).not.toContain("cred_mcpr_xyz");
    expect(redacted.nested.note).not.toContain("enc:v1:k1:YWJj");
    expect(redacted.nested.note).not.toContain("sk_live_abc123");
    expect(redacted.nested.note).not.toContain("whsec_xyz789");
    expect(redacted.nested.pem).toBe("[REDACTED_PRIVATE_KEY]");
    expect((redacted.err as unknown as { message: string }).message).not.toContain(sampleJwt);
    expect(redactString(`Bearer ${sampleJwt}`)).toBe("Bearer [REDACTED]");
    expect(
      redactString(
        "Reset: https://app.example.com/reset-password?token=secret_rst_123&next=/login and https://app.example.com/c/123?claim=secret_clm_456",
      ),
    ).toBe(
      "Reset: https://app.example.com/reset-password?token=[REDACTED]&next=/login and https://app.example.com/c/123?claim=[REDACTED]",
    );
  });

  it("emits GCP Cloud Logging compatible single-line JSON with trace correlation and redaction (AC-1)", () => {
    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];
    const logger = createCredifyLogger("credify-backend", {
      format: "json",
      level: "debug",
      gcpProjectId: "credify-prod-123",
      stdout: { write: (chunk) => stdoutLines.push(chunk) },
      stderr: { write: (chunk) => stderrLines.push(chunk) },
    });

    RequestContextStore.run(
      {
        requestId: "req-abc-123",
        traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
        spanId: "00f067aa0ba902b7",
        orgId: "org-1",
        workspaceId: "ws-1",
      },
      () => {
        logger.log("Issued credential with token cred_live_secret999", "CredentialsService");
        logger.error("Failure with enc:v1:k1:c2VjcmV0", "Error: boom", "GlobalFilter");
      },
    );

    expect(stdoutLines).toHaveLength(1);
    expect(stderrLines).toHaveLength(1);

    const parsedLog = JSON.parse(stdoutLines[0]!.trim()) as Record<string, unknown>;
    expect(parsedLog).toMatchObject({
      severity: "INFO",
      service: "credify-backend",
      context: "CredentialsService",
      requestId: "req-abc-123",
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
      orgId: "org-1",
      workspaceId: "ws-1",
      "logging.googleapis.com/trace":
        "projects/credify-prod-123/traces/4bf92f3577b34da6a3ce929d0e0e4736",
      "logging.googleapis.com/spanId": "00f067aa0ba902b7",
    });
    expect(String(parsedLog.message)).not.toContain("cred_live_secret999");

    const parsedErr = JSON.parse(stderrLines[0]!.trim()) as Record<string, unknown>;
    expect(parsedErr.severity).toBe("ERROR");
    expect(String(parsedErr.message)).not.toContain("enc:v1:k1:c2VjcmV0");
  });

  it("exposes all 9 Prometheus metrics with cardinality-safe route labels and dedicated /metrics server (AC-4)", async () => {
    const metrics = new MetricsService({ collectDefault: false });
    expect(normalizeExpressRoute({ baseUrl: "/api", routePath: "/credentials/:id" })).toBe(
      "/api/credentials/:id",
    );
    expect(normalizeExpressRoute({ baseUrl: "/api", routePath: ["/a", "/b"] })).toBe("/api/a");
    expect(normalizeExpressRoute({ baseUrl: "" })).toBe("/__unmatched");
    expect(toStatusClass(201)).toBe("2xx");
    expect(toStatusClass(503)).toBe("5xx");

    metrics.recordHttpRequest("GET", "/api/public/credentials/:id", 200, 0.042);
    metrics.recordCredentialIssued("OPEN_BADGES_V3", false);
    metrics.recordCredentialVerification("VALID");
    metrics.observeRenderDuration("pdf", 0.25);
    metrics.recordRenderError("png");
    metrics.recordEmailDelivery("org_custom_smtp", "succeeded");
    metrics.recordWebhookDelivery("succeeded");
    metrics.recordBillingMeterDelivery("reported");

    const server = await startMetricsServer({ metricsService: metrics, port: 0 });
    try {
      const res = await fetch(`http://${server.host}:${server.port}/metrics`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/plain");
      const text = await res.text();
      for (const metricName of [
        "credify_http_requests_total",
        "credify_http_request_duration_seconds",
        "credify_credentials_issued_total",
        "credify_credential_verifications_total",
        "credify_render_duration_seconds",
        "credify_render_errors_total",
        "credify_email_deliveries_total",
        "credify_webhook_deliveries_total",
        "credify_billing_meter_deliveries_total",
      ]) {
        expect(text).toContain(metricName);
      }

      const notFoundRes = await fetch(`http://${server.host}:${server.port}/other`);
      expect(notFoundRes.status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it("initializes OTel as no-op when disabled and resolves OTLP URL/headers cleanly when enabled (AC-3)", async () => {
    delete process.env.OTEL_ENABLED;
    const noop = initObservability({ serviceName: "credify-test" });
    expect(noop.enabled).toBe(false);
    expect(noop.spanExporter).toBeUndefined();
    await noop.shutdown();

    expect(resolveOtlpTracesUrl("http://127.0.0.1:4318")).toBe("http://127.0.0.1:4318/v1/traces");
    expect(resolveOtlpTracesUrl("http://127.0.0.1:4318/v1/traces")).toBe(
      "http://127.0.0.1:4318/v1/traces",
    );
    expect(parseOtlpHeaders("x-api-key=abc, x-tenant = dev")).toEqual({
      "x-api-key": "abc",
      "x-tenant": "dev",
    });

    process.env.OTEL_ENABLED = "true";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4318";
    process.env.CREDIFY_VERSION = "v0.5.0";
    const active = initObservability({ serviceName: "credify-test" });
    expect(active.enabled).toBe(true);
    expect(active.spanExporter).toBeDefined();
    expect(active.spanProcessor).toBeDefined();
    expect(active.resource).toBeDefined();
    expect(active.resource?.attributes["service.version"]).toBe("0.5.0");
    await active.shutdown();
  });

  it("keeps Sentry as no-op when SENTRY_DSN is unset and scrubs secrets + attaches trace tags in scrubSentryEvent (AC-5)", () => {
    delete process.env.SENTRY_DSN;
    expect(initSentry({ serviceName: "credify-backend" })).toBe(false);
    expect(isSentryInitialized()).toBe(false);

    const scrubbed = RequestContextStore.run(
      {
        requestId: "req-sentry-1",
        traceId: "11112222333344445555666677778888",
        spanId: "aaaabbbbccccdddd",
        orgId: "org-9",
      },
      () =>
        scrubSentryEvent<Record<string, unknown>>({
          request: {
            headers: {
              authorization: "Bearer topsecret",
              cookie: "session=xyz",
              "x-api-key": "cred_live_hidden",
              "content-type": "application/json",
            },
          },
          extra: {
            envelope: "enc:v1:k1:secretpayload",
          },
        }),
    );

    const reqHeaders = (scrubbed.request as { headers: Record<string, string> }).headers;
    expect(reqHeaders.authorization).toBe("[REDACTED]");
    expect(reqHeaders.cookie).toBe("[REDACTED]");
    expect(reqHeaders["x-api-key"]).toBe("[REDACTED]");
    expect(reqHeaders["content-type"]).toBe("application/json");
    expect((scrubbed.extra as { envelope: string }).envelope).toBe("[REDACTED_ENVELOPE]");
    expect(scrubbed.tags).toMatchObject({
      requestId: "req-sentry-1",
      traceId: "11112222333344445555666677778888",
      spanId: "aaaabbbbccccdddd",
      orgId: "org-9",
    });
  });
});
