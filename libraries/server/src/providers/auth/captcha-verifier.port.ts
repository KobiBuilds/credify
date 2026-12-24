import { BadRequestException, Injectable, Logger } from "@nestjs/common";

export const CAPTCHA_VERIFIER_PORT = Symbol("CAPTCHA_VERIFIER_PORT");

export interface CaptchaVerificationResult {
  ok: boolean;
  reason?: string;
}

export interface CaptchaVerifierPort {
  verify(token: string | undefined, remoteIp?: string): Promise<CaptchaVerificationResult>;
}

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TURNSTILE_TIMEOUT_MS = 5_000;

@Injectable()
export class NoopCaptchaProvider implements CaptchaVerifierPort {
  async verify(_token: string | undefined, _remoteIp?: string): Promise<CaptchaVerificationResult> {
    return { ok: true };
  }
}

export type TurnstileFetchFn = (
  input: string | URL,
  init?: RequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

@Injectable()
export class CloudflareTurnstileProvider implements CaptchaVerifierPort {
  private readonly logger = new Logger(CloudflareTurnstileProvider.name);
  private customFetch: TurnstileFetchFn | null = null;

  setFetchForTesting(fn: TurnstileFetchFn | null): void {
    this.customFetch = fn;
  }

  async verify(token: string | undefined, remoteIp?: string): Promise<CaptchaVerificationResult> {
    const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
    if (!secret) {
      return { ok: true };
    }

    const trimmedToken = typeof token === "string" ? token.trim() : "";
    if (!trimmedToken) {
      return { ok: false, reason: "missing_captcha_token" };
    }

    const body = new URLSearchParams({
      secret,
      response: trimmedToken,
      ...(remoteIp?.trim() ? { remoteip: remoteIp.trim() } : {}),
    });

    const fetchFn: TurnstileFetchFn =
      this.customFetch ?? ((url, init) => globalThis.fetch(url, init));

    try {
      const res = await fetchFn(TURNSTILE_VERIFY_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
        signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
      });

      if (!res.ok) {
        this.logger.warn(`Cloudflare Turnstile verification HTTP ${res.status}.`);
        return { ok: false, reason: `http_${res.status}` };
      }

      const data = (await res.json()) as {
        success?: unknown;
        "error-codes"?: unknown;
      };

      if (data?.success === true) {
        return { ok: true };
      }

      const codes = Array.isArray(data?.["error-codes"])
        ? data["error-codes"].filter((c): c is string => typeof c === "string")
        : [];
      return {
        ok: false,
        reason: codes.length > 0 ? codes.join(",") : "turnstile_rejected",
      };
    } catch (err) {
      this.logger.warn(
        `Cloudflare Turnstile verification request failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { ok: false, reason: "turnstile_network_error" };
    }
  }
}

@Injectable()
export class EnvAwareCaptchaVerifier implements CaptchaVerifierPort {
  constructor(
    private readonly noopProvider: NoopCaptchaProvider,
    private readonly turnstileProvider: CloudflareTurnstileProvider,
  ) {}

  async verify(token: string | undefined, remoteIp?: string): Promise<CaptchaVerificationResult> {
    if (process.env.TURNSTILE_SECRET_KEY?.trim()) {
      return this.turnstileProvider.verify(token, remoteIp);
    }
    return this.noopProvider.verify(token, remoteIp);
  }
}

export async function assertCaptchaVerified(
  verifier: CaptchaVerifierPort | undefined,
  token: string | undefined,
  remoteIp?: string,
): Promise<void> {
  if (!verifier) {
    return;
  }
  const result = await verifier.verify(token, remoteIp);
  if (!result.ok) {
    throw new BadRequestException({
      code: "CAPTCHA_VERIFICATION_FAILED",
      message: "CAPTCHA verification failed. Please complete the security check and try again.",
    });
  }
}
