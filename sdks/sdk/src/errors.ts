export class CredifyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CredifyError";
  }
}

export class CredifyApiError extends CredifyError {
  public readonly status: number;
  public readonly code: string;
  public readonly retryAfterSeconds?: number;
  public readonly details?: unknown;

  constructor(options: {
    status: number;
    code: string;
    message: string;
    retryAfterSeconds?: number;
    details?: unknown;
  }) {
    super(options.message);
    this.name = "CredifyApiError";
    this.status = options.status;
    this.code = options.code;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.details = options.details;
  }
}

export class PlanLimitExceededError extends CredifyApiError {
  public readonly metric: string | undefined;
  public readonly currentUsage: number | undefined;
  public readonly effectiveLimit: number | undefined;
  public readonly upgradeUrl: string | undefined;

  constructor(options: {
    status?: number;
    code?: string;
    message: string;
    metric?: string;
    currentUsage?: number;
    effectiveLimit?: number;
    upgradeUrl?: string;
    details?: unknown;
  }) {
    super({
      status: options.status ?? 402,
      code: options.code ?? "PLAN_LIMIT_EXCEEDED",
      message: options.message,
      details: options.details,
    });
    this.name = "PlanLimitExceededError";
    this.metric = options.metric;
    this.currentUsage = options.currentUsage;
    this.effectiveLimit = options.effectiveLimit;
    this.upgradeUrl = options.upgradeUrl;
  }
}

export class RateLimitExceededError extends CredifyApiError {
  public readonly metric: string | undefined;

  constructor(options: {
    status?: number;
    code?: string;
    message: string;
    metric?: string;
    retryAfterSeconds?: number;
    details?: unknown;
  }) {
    super({
      status: options.status ?? 429,
      code: options.code ?? "RATE_LIMIT_EXCEEDED",
      message: options.message,
      retryAfterSeconds: options.retryAfterSeconds,
      details: options.details,
    });
    this.name = "RateLimitExceededError";
    this.metric = options.metric;
  }
}

export class CredifySignatureVerificationError extends CredifyError {
  constructor(message: string) {
    super(message);
    this.name = "CredifySignatureVerificationError";
  }
}

export class CredifyTimeoutError extends CredifyError {
  public readonly timeoutMs: number;

  constructor(message: string, timeoutMs: number) {
    super(message);
    this.name = "CredifyTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}
