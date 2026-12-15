import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes, type Resource } from "@opentelemetry/resources";
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  type SpanExporter,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import { resolveAppVersion, trimTrailingSlashes } from "@credify/helpers";

export interface InitObservabilityOptions {
  serviceName: string;
  serviceVersion?: string;
}

export interface ObservabilityHandle {
  enabled: boolean;
  serviceName: string;
  spanExporter?: SpanExporter;
  spanProcessor?: SpanProcessor;
  resource?: Resource;
  shutdown: () => Promise<void>;
}

let activeHandle: ObservabilityHandle | null = null;

export function resolveOtlpTracesUrl(rawEndpoint: string): string {
  const trimmed = trimTrailingSlashes(rawEndpoint.trim());
  if (trimmed.endsWith("/v1/traces")) {
    return trimmed;
  }
  return `${trimmed}/v1/traces`;
}

export function parseOtlpHeaders(rawHeaders: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!rawHeaders || !rawHeaders.trim()) {
    return headers;
  }
  for (const part of rawHeaders.split(",")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();
    if (key.length > 0) {
      headers[key] = value;
    }
  }
  return headers;
}

function resolveSamplerRatio(): number {
  const raw = process.env.OTEL_TRACES_SAMPLER_RATIO?.trim();
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
      return parsed;
    }
  }
  return process.env.NODE_ENV === "production" ? 0.2 : 1;
}

export function initObservability(options: InitObservabilityOptions): ObservabilityHandle {
  const serviceName = process.env.OTEL_SERVICE_NAME?.trim() || options.serviceName;
  const serviceVersion = options.serviceVersion || resolveAppVersion();

  if (process.env.OTEL_ENABLED?.trim() !== "true") {
    const noopHandle: ObservabilityHandle = {
      enabled: false,
      serviceName,
      shutdown: async () => {},
    };
    activeHandle = noopHandle;
    return noopHandle;
  }

  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (!endpoint) {
    const noopHandle: ObservabilityHandle = {
      enabled: false,
      serviceName,
      shutdown: async () => {},
    };
    activeHandle = noopHandle;
    return noopHandle;
  }

  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: serviceName,
    [ATTR_SERVICE_VERSION]: serviceVersion,
    "deployment.environment.name":
      process.env.SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV || "development",
  });

  const traceExporter = new OTLPTraceExporter({
    url: resolveOtlpTracesUrl(endpoint),
    headers: parseOtlpHeaders(process.env.OTEL_EXPORTER_OTLP_HEADERS),
  });

  const spanProcessor = new BatchSpanProcessor(traceExporter);

  const sampler = new ParentBasedSampler({
    root: new TraceIdRatioBasedSampler(resolveSamplerRatio()),
  });

  const provider = new NodeTracerProvider({
    resource,
    sampler,
    spanProcessors: [spanProcessor],
  });

  provider.register();

  const handle: ObservabilityHandle = {
    enabled: true,
    serviceName,
    spanExporter: traceExporter,
    spanProcessor,
    resource,
    shutdown: async () => {
      try {
        await provider.shutdown();
      } catch {
        // Non-fatal shutdown safeguard
      }
      if (activeHandle === handle) {
        activeHandle = null;
      }
    },
  };

  activeHandle = handle;
  return handle;
}

export function getActiveObservabilityHandle(): ObservabilityHandle | null {
  return activeHandle;
}
