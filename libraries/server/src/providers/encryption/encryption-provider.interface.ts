export type EncryptionProviderId = "local" | "aws-kms" | "gcp-kms";

export interface EncryptionProvider {
  readonly id: EncryptionProviderId;
  encrypt(plaintext: string, aad?: string): Promise<string>;
  decrypt(ciphertext: string, aad?: string): Promise<string>;
  verifyHealth(): Promise<void>;
}

export const ENVELOPE_PREFIX = "enc:v1:";
export const ENCRYPTION_KEY_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
export const ENCRYPTION_ENVELOPE_REGEX = /^enc:v1:([a-zA-Z0-9_-]{1,64}):([A-Za-z0-9+/=]+)$/;
export const AES_256_KEY_BYTES = 32;
export const AES_GCM_IV_BYTES = 12;
export const AES_GCM_AUTH_TAG_BYTES = 16;
export const ENVELOPE_BINARY_VERSION = 0x01;

export interface ParsedEncryptionEnvelope {
  keyId: string;
  payload: Buffer;
}

export function isValidEncryptionEnvelope(value: string): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const match = ENCRYPTION_ENVELOPE_REGEX.exec(value);
  if (!match) {
    return false;
  }
  const base64Part = match[2];
  if (!base64Part || base64Part.length % 4 !== 0) {
    return false;
  }
  const decoded = Buffer.from(base64Part, "base64");
  return decoded.length > 0 && decoded.toString("base64") === base64Part;
}

export function parseEncryptionEnvelope(envelope: string): ParsedEncryptionEnvelope {
  if (!isValidEncryptionEnvelope(envelope)) {
    throw new Error("Invalid encrypted envelope format.");
  }
  const match = ENCRYPTION_ENVELOPE_REGEX.exec(envelope)!;
  const keyId = match[1];
  const payload = Buffer.from(match[2], "base64");
  return { keyId, payload };
}

export function formatEncryptionEnvelope(keyId: string, payload: Buffer): string {
  if (!ENCRYPTION_KEY_ID_REGEX.test(keyId)) {
    throw new Error(`Invalid encryption keyId "${keyId}".`);
  }
  return `${ENVELOPE_PREFIX}${keyId}:${payload.toString("base64")}`;
}

export function buildEnvelopeAad(keyId: string, aad?: string): Buffer {
  return Buffer.from(`${ENVELOPE_PREFIX}${keyId}:${aad ?? ""}`, "utf8");
}
