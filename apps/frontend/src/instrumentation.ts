// Next.js 16 server-only instrumentation hook (F021 §4.3 & §4.5).
// Strictly isolated from @credify/server (Frontend Isolation ESLint rule).
import { resolveAppVersion, trimTrailingSlashes } from "@credify/helpers";

const SENSITIVE_KEY_REGEX =
  /pass(word)?|secret|token|authorization|cookie|private.?key|api.?key|signature|set-cookie/i;

function scrubObject(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubObject(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY_REGEX.test(key) ? "[REDACTED]" : scrubObject(entry, depth + 1);
  }
  return out;
}

function parseHeaders(raw: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!raw?.trim()) return headers;
  for (const part of raw.split(",")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();
    if (key.length > 0) headers[key] = value;
  }
  return headers;
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const serviceName = process.env.OTEL_SERVICE_NAME?.trim() || "credify-frontend";
  const appVersion = resolveAppVersion();
  const otelEnabled = process.env.OTEL_ENABLED?.trim() === "true";
  const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();

  if (otelEnabled && otlpEndpoint) {
    const [
      { NodeTracerProvider },
      { OTLPTraceExporter },
      { resourceFromAttributes },
      { BatchSpanProcessor, ParentBasedSampler, TraceIdRatioBasedSampler },
      { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION },
    ] = await Promise.all([
      import("@opentelemetry/sdk-trace-node"),
      import("@opentelemetry/exporter-trace-otlp-http"),
      import("@opentelemetry/resources"),
      import("@opentelemetry/sdk-trace-base"),
      import("@opentelemetry/semantic-conventions"),
    ]);

    const trimmedEndpoint = trimTrailingSlashes(otlpEndpoint);
    const normalizedUrl = trimmedEndpoint.endsWith("/v1/traces")
      ? trimmedEndpoint
      : `${trimmedEndpoint}/v1/traces`;

    const rawRatio = process.env.OTEL_TRACES_SAMPLER_RATIO?.trim();
    const parsedRatio = rawRatio ? Number(rawRatio) : Number.NaN;
    const ratio =
      Number.isFinite(parsedRatio) && parsedRatio >= 0 && parsedRatio <= 1
        ? parsedRatio
        : process.env.NODE_ENV === "production"
          ? 0.2
          : 1;

    const traceExporter = new OTLPTraceExporter({
      url: normalizedUrl,
      headers: parseHeaders(process.env.OTEL_EXPORTER_OTLP_HEADERS),
    });

    const provider = new NodeTracerProvider({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: serviceName,
        [ATTR_SERVICE_VERSION]: appVersion,
        "deployment.environment.name":
          process.env.SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV || "development",
      }),
      sampler: new ParentBasedSampler({
        root: new TraceIdRatioBasedSampler(ratio),
      }),
      spanProcessors: [new BatchSpanProcessor(traceExporter)],
    });
    provider.register();
  }

  const sentryDsn = process.env.SENTRY_DSN?.trim();
  if (sentryDsn) {
    const Sentry = await import("@sentry/node");
    const rawRate = process.env.SENTRY_TRACES_SAMPLE_RATE?.trim();
    const parsedRate = rawRate ? Number(rawRate) : 0;
    const tracesSampleRate =
      Number.isFinite(parsedRate) && parsedRate >= 0 && parsedRate <= 1 ? parsedRate : 0;

    Sentry.init({
      dsn: sentryDsn,
      environment: process.env.SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV || "development",
      release: appVersion,
      tracesSampleRate,
      enableOpenTelemetrySetup: !otelEnabled,
      beforeSend(event) {
        return scrubObject(event) as typeof event;
      },
    });
    Sentry.setTag("service", serviceName);
  }
}
