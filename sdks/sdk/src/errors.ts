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
