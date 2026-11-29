import { CredifySignatureVerificationError } from "./errors.js";

export const WEBHOOK_SIGNATURE_HEADER = "x-credify-signature" as const;

export interface VerifyWebhookSignatureInput {
  payload: string | Uint8Array;
  signatureHeader?: string;
  headers?: Headers | Record<string, string | string[] | undefined>;
  secret: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}

export interface VerifiedWebhookHeader {
  timestamp: number;
  signature: string;
}

function extractHeaderValue(input: VerifyWebhookSignatureInput): string | null {
  if (typeof input.signatureHeader === "string" && input.signatureHeader.trim().length > 0) {
    return input.signatureHeader.trim();
  }
  const headers = input.headers;
  if (!headers) {
    return null;
  }
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    const val = headers.get(WEBHOOK_SIGNATURE_HEADER) ?? headers.get("X-Credify-Signature");
    return val ? val.trim() : null;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === WEBHOOK_SIGNATURE_HEADER) {
      if (Array.isArray(value)) {
        return value[0]?.trim() ?? null;
      }
      return typeof value === "string" ? value.trim() : null;
    }
  }
  return null;
}

function parseSignatureHeader(rawHeader: string): { timestamp: number; signatures: string[] } {
  const parts = rawHeader
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === "t" && /^\d+$/.test(val)) {
      timestamp = Number(val);
    } else if (key === "v1" && /^[0-9a-fA-F]{64}$/.test(val)) {
      signatures.push(val.toLowerCase());
    }
  }

  if (timestamp === null || !Number.isSafeInteger(timestamp) || signatures.length === 0) {
    throw new CredifySignatureVerificationError(
      "Malformed X-Credify-Signature header; expected t=<unixSeconds>,v1=<hexHmacSha256>.",
    );
  }

  return { timestamp, signatures };
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

export async function verifyWebhookSignature(
  input: VerifyWebhookSignatureInput,
): Promise<VerifiedWebhookHeader> {
  if (!input.secret || input.secret.trim().length === 0) {
    throw new CredifySignatureVerificationError("Webhook signing secret is required.");
  }

  const rawHeader = extractHeaderValue(input);
  if (!rawHeader) {
    throw new CredifySignatureVerificationError(`Missing ${WEBHOOK_SIGNATURE_HEADER} header.`);
  }

  const { timestamp, signatures } = parseSignatureHeader(rawHeader);
  const tolerance = input.toleranceSeconds ?? 300;
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (tolerance > 0 && Math.abs(nowSeconds - timestamp) > tolerance) {
    throw new CredifySignatureVerificationError(
      `Webhook signature timestamp ${timestamp} is outside the ${tolerance}s replay tolerance window.`,
    );
  }

  const encoder = new TextEncoder();
  const payloadBytes =
    typeof input.payload === "string" ? encoder.encode(input.payload) : input.payload;
  const prefixBytes = encoder.encode(`${timestamp}.`);
  const signedBytes = new Uint8Array(prefixBytes.length + payloadBytes.length);
  signedBytes.set(prefixBytes, 0);
  signedBytes.set(payloadBytes, prefixBytes.length);

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new CredifySignatureVerificationError(
      "WebCrypto subtle API is unavailable in this runtime.",
    );
  }

  const key = await subtle.importKey(
    "raw",
    encoder.encode(input.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const macBuffer = await subtle.sign("HMAC", key, signedBytes);
  const expectedBytes = new Uint8Array(macBuffer);

  for (const sig of signatures) {
    const candidateBytes = hexToBytes(sig);
    if (constantTimeEqual(expectedBytes, candidateBytes)) {
      return { timestamp, signature: sig };
    }
  }

  throw new CredifySignatureVerificationError("Webhook HMAC-SHA256 signature mismatch.");
}
