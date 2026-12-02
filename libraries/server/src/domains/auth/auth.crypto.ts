import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

export interface OAuthTransactionPayload {
  provider: string;
  state: string;
  codeVerifier: string;
  nonce: string;
  inviteToken?: string;
  returnTo?: string;
  exp?: number;
}

export const OAUTH_TX_TTL_MS = 10 * 60 * 1000;
const OAUTH_TX_SALT = "credify-oauth-tx";
const OAUTH_TX_INFO = "aes-256-gcm";
const OAUTH_TX_KEY_LEN = 32;
const AES_GCM_IV_LEN = 12;
const AES_GCM_TAG_LEN = 16;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function hashOpaqueToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function generatePkceVerifier(): string {
  return randomBytes(32).toString("base64url");
}

export function computePkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

export function sanitizeReturnTo(returnTo?: string): string {
  if (!returnTo || typeof returnTo !== "string") {
    return "/";
  }
  const trimmed = returnTo.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return "/";
  }
  return trimmed;
}

function deriveOAuthTxKey(jwtSecret: string): Buffer {
  if (!jwtSecret || jwtSecret.trim().length === 0) {
    throw new Error("JWT_SECRET must be configured before using OAuth transaction cookies.");
  }
  const derived = hkdfSync("sha256", jwtSecret, OAUTH_TX_SALT, OAUTH_TX_INFO, OAUTH_TX_KEY_LEN);
  return Buffer.from(derived);
}

export function encryptOAuthTx(payload: OAuthTransactionPayload, jwtSecret: string): string {
  const key = deriveOAuthTxKey(jwtSecret);
  const iv = randomBytes(AES_GCM_IV_LEN);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const payloadWithExp: OAuthTransactionPayload = {
    ...payload,
    exp: payload.exp ?? Date.now() + OAUTH_TX_TTL_MS,
  };
  const plaintext = Buffer.from(JSON.stringify(payloadWithExp), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]).toString("base64url");
}

export function decryptOAuthTx(ciphertext: string, jwtSecret: string): OAuthTransactionPayload {
  const key = deriveOAuthTxKey(jwtSecret);
  const raw = Buffer.from(ciphertext, "base64url");
  if (raw.length < AES_GCM_IV_LEN + AES_GCM_TAG_LEN + 2) {
    throw new Error("Invalid OAuth transaction payload.");
  }

  const iv = raw.subarray(0, AES_GCM_IV_LEN);
  const authTag = raw.subarray(AES_GCM_IV_LEN, AES_GCM_IV_LEN + AES_GCM_TAG_LEN);
  const encrypted = raw.subarray(AES_GCM_IV_LEN + AES_GCM_TAG_LEN);

  const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: AES_GCM_TAG_LEN });
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  const parsed: unknown = JSON.parse(plaintext);

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as Record<string, unknown>).provider !== "string" ||
    typeof (parsed as Record<string, unknown>).state !== "string" ||
    typeof (parsed as Record<string, unknown>).codeVerifier !== "string" ||
    typeof (parsed as Record<string, unknown>).nonce !== "string" ||
    typeof (parsed as Record<string, unknown>).exp !== "number"
  ) {
    throw new Error("Malformed OAuth transaction payload.");
  }

  const tx = parsed as OAuthTransactionPayload & { exp: number };
  if (tx.exp <= Date.now()) {
    throw new Error("OAuth transaction payload has expired.");
  }

  return tx;
}
