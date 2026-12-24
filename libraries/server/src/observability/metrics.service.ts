import { Inject, Injectable, Optional } from "@nestjs/common";
import { Counter, Histogram, Registry, collectDefaultMetrics } from "prom-client";

export const METRICS_SERVICE_OPTIONS = Symbol("METRICS_SERVICE_OPTIONS");

export interface MetricsServiceOptions {
  collectDefault?: boolean;
}

export function normalizeExpressRoute(input: {
  baseUrl?: string;
  routePath?: string | string[] | RegExp;
}): string {
  const { baseUrl = "", routePath } = input;
  if (!routePath) {
    return "/__unmatched";
  }

  let pathSegment: string;
  if (typeof routePath === "string") {
    pathSegment = routePath;
  } else if (Array.isArray(routePath)) {
    pathSegment = routePath[0] ?? "/__unmatched";
  } else {
    return "/__unmatched";
  }

  const combined = `${baseUrl}${pathSegment}`.replace(/\/+/g, "/");
  return combined.startsWith("/") ? combined : `/${combined}`;
}

export function toStatusClass(statusCode: number): string {
  if (!Number.isFinite(statusCode) || statusCode < 100) {
    return "unknown";
  }
  const bucket = Math.floor(statusCode / 100);
  if (bucket >= 1 && bucket <= 5) {
    return `${bucket}xx`;
  }
  return "other";
}

@Injectable()
export class MetricsService {
  readonly registry: Registry;

  private readonly httpRequestsTotal: Counter<"method" | "route" | "status_class">;
  private readonly httpRequestDurationSeconds: Histogram<"method" | "route" | "status_class">;
  private readonly credentialsIssuedTotal: Counter<"standard" | "mode">;
  private readonly credentialVerificationsTotal: Counter<"status">;
  private readonly renderDurationSeconds: Histogram<"format">;
  private readonly renderErrorsTotal: Counter<"format">;
  private readonly emailDeliveriesTotal: Counter<"provider" | "status">;
  private readonly emailSuppressedTotal: Counter<"reason" | "provider">;
  private readonly webhookDeliveriesTotal: Counter<"status">;
  private readonly billingMeterDeliveriesTotal: Counter<"status">;
  private readonly quotaRejectionsTotal: Counter<"code" | "metric">;

  constructor(@Optional() @Inject(METRICS_SERVICE_OPTIONS) options?: MetricsServiceOptions) {
    this.registry = new Registry();

    const shouldCollectDefaults =
      options?.collectDefault ?? process.env.METRICS_ENABLED?.trim() === "true";
    if (shouldCollectDefaults) {
      collectDefaultMetrics({ register: this.registry });
    }

    this.httpRequestsTotal = new Counter({
      name: "credify_http_requests_total",
      help: "Total HTTP requests processed by Credify",
      labelNames: ["method", "route", "status_class"],
      registers: [this.registry],
    });

    this.httpRequestDurationSeconds = new Histogram({
      name: "credify_http_request_duration_seconds",
      help: "HTTP request latency in seconds",
      labelNames: ["method", "route", "status_class"],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });

    this.credentialsIssuedTotal = new Counter({
      name: "credify_credentials_issued_total",
      help: "Total credentials issued by standard and mode",
      labelNames: ["standard", "mode"],
      registers: [this.registry],
    });

    this.credentialVerificationsTotal = new Counter({
      name: "credify_credential_verifications_total",
      help: "Total public credential verifications by status",
      labelNames: ["status"],
      registers: [this.registry],
    });

    this.renderDurationSeconds = new Histogram({
      name: "credify_render_duration_seconds",
      help: "Credential rendering duration in seconds by format",
      labelNames: ["format"],
      buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
      registers: [this.registry],
    });

    this.renderErrorsTotal = new Counter({
      name: "credify_render_errors_total",
      help: "Total credential rendering errors by format",
      labelNames: ["format"],
      registers: [this.registry],
    });

    this.emailDeliveriesTotal = new Counter({
      name: "credify_email_deliveries_total",
      help: "Total email delivery attempts by provider and status",
      labelNames: ["provider", "status"],
      registers: [this.registry],
    });

    this.emailSuppressedTotal = new Counter({
      name: "credify_email_suppressed_total",
      help: "Total suppressed outbound email recipients by suppression reason and provider",
      labelNames: ["reason", "provider"],
      registers: [this.registry],
    });

    this.webhookDeliveriesTotal = new Counter({
      name: "credify_webhook_deliveries_total",
      help: "Total outbound webhook delivery attempts by status",
      labelNames: ["status"],
      registers: [this.registry],
    });

    this.billingMeterDeliveriesTotal = new Counter({
      name: "credify_billing_meter_deliveries_total",
      help: "Total Stripe billing meter flush deliveries by status",
      labelNames: ["status"],
      registers: [this.registry],
    });

    this.quotaRejectionsTotal = new Counter({
      name: "credify_quota_rejections_total",
      help: "Total plan quota, safety ceiling, and rate limit rejections by error code and metric",
      labelNames: ["code", "metric"],
      registers: [this.registry],
    });
  }

  recordHttpRequest(
    method: string,
    route: string,
    statusCode: number,
    durationSeconds: number,
  ): void {
    const labels = {
      method: method.toUpperCase(),
      route,
      status_class: toStatusClass(statusCode),
    };
    this.httpRequestsTotal.inc(labels);
    if (Number.isFinite(durationSeconds) && durationSeconds >= 0) {
      this.httpRequestDurationSeconds.observe(labels, durationSeconds);
    }
  }

  recordCredentialIssued(standard: string, isTest: boolean): void {
    this.credentialsIssuedTotal.inc({
      standard: standard || "unknown",
      mode: isTest ? "test" : "live",
    });
  }

  recordCredentialVerification(status: string): void {
    this.credentialVerificationsTotal.inc({
      status: status || "UNKNOWN",
    });
  }

  observeRenderDuration(format: string, durationSeconds: number): void {
    if (Number.isFinite(durationSeconds) && durationSeconds >= 0) {
      this.renderDurationSeconds.observe({ format }, durationSeconds);
    }
  }

  recordRenderError(format: string): void {
    this.renderErrorsTotal.inc({ format });
  }

  recordEmailDelivery(provider: string, status: "succeeded" | "failed"): void {
    this.emailDeliveriesTotal.inc({
      provider: provider || "unknown",
      status,
    });
  }

  recordEmailSuppressed(reason: string, provider: string): void {
    this.emailSuppressedTotal.inc({
      reason: reason || "UNKNOWN",
      provider: provider || "unknown",
    });
  }

  recordWebhookDelivery(status: "succeeded" | "retryable_failed" | "failed"): void {
    this.webhookDeliveriesTotal.inc({ status });
  }

  recordBillingMeterDelivery(status: "reported" | "failed"): void {
    this.billingMeterDeliveriesTotal.inc({ status });
  }

  recordQuotaRejection(code: string, metric: string): void {
    this.quotaRejectionsTotal.inc({
      code: code || "UNKNOWN",
      metric: metric || "unknown",
    });
  }

  getContentType(): string {
    return this.registry.contentType;
  }

  async getMetricsText(): Promise<string> {
    return this.registry.metrics();
  }
}
