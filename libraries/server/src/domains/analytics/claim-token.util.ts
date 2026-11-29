import { createHmac, timingSafeEqual } from "node:crypto";

const CLAIM_TOKEN_PREFIX = "credify:claim:v1:";

function getRequiredJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret || secret.length < 16) {
    throw new Error("JWT_SECRET must be configured with at least 16 characters.");
  }
  return secret;
}

/**
 * Generates a deterministic, URL-safe, stateless HMAC-SHA256 claim token bound
 * to each credential's `id` and private `identitySalt` (F012 §4.2).
 */
export function generateCredentialClaimToken(
  credentialId: string,
  identitySalt: string,
  secretOverride?: string,
): string {
  const secret = secretOverride ?? getRequiredJwtSecret();
  return createHmac("sha256", secret)
    .update(`${CLAIM_TOKEN_PREFIX}${credentialId}:${identitySalt}`, "utf8")
    .digest("base64url");
}

/**
 * Timing-safe verification with explicit byte-length guard to prevent
 * `RangeError` / HTTP 500 on arbitrary-length tokens (F012 AC-2).
 */
export function verifyCredentialClaimToken(
  providedToken: string | undefined | null,
  credentialId: string,
  identitySalt: string,
  secretOverride?: string,
): boolean {
  if (typeof providedToken !== "string" || providedToken.trim().length === 0) {
    return false;
  }

  const expected = generateCredentialClaimToken(credentialId, identitySalt, secretOverride);
  const providedBuf = Buffer.from(providedToken.trim(), "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(providedBuf, expectedBuf);
}
