export const SDK_VERSION = "0.1.0";

export interface CredifyClientOptions {
  apiKey: string;
  baseUrl?: string;
}

export class CredifyClient {
  public readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(options: CredifyClientOptions) {
    if (!options.apiKey) {
      throw new Error("CredifyClient requires an apiKey.");
    }
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? "https://api.credify.dev/api/v1").replace(/\/+$/, "");
  }

  getHeaders(idempotencyKey?: string): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      "Credify-Version": "2026-11-01",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    };
  }
}
