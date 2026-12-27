export type EncryptionProviderId = "local" | "aws-kms" | "gcp-kms";

export interface EncryptionProvider {
  readonly id: EncryptionProviderId;
  encrypt(plaintext: string, aad?: string): Promise<string>;
  decrypt(ciphertext: string, aad?: string): Promise<string>;
  verifyHealth(): Promise<void>;
}

export const ENVELOPE_PREFIX = "enc:v1:";
export const ENVELOPE_V1_PREFIX = "enc:v1:";
export const ENVELOPE_V2_PREFIX = "enc:v2:";
export const ENCRYPTION_KEY_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
export const ENCRYPTION_ENVELOPE_REGEX = /^enc:v1:([a-zA-Z0-9_-]{1,64}):([A-Za-z0-9+/=]+)$/;
export const ENCRYPTION_ENVELOPE_V2_REGEX =
  /^enc:v2:(local|aws-kms|gcp-kms):([a-zA-Z0-9_-]{1,64}):([A-Za-z0-9+/=]+)$/;
export const AES_256_KEY_BYTES = 32;
export const AES_GCM_IV_BYTES = 12;
export const AES_GCM_AUTH_TAG_BYTES = 16;
export const ENVELOPE_BINARY_VERSION = 0x01;

export interface ParsedEncryptionEnvelope {
  version: 1 | 2;
  provider: EncryptionProviderId | null;
  keyId: string;
  payload: Buffer;
}

export function hasEncryptionEnvelopePrefix(value: string): boolean {
  return (
    typeof value === "string" &&
    (value.startsWith(ENVELOPE_V1_PREFIX) || value.startsWith(ENVELOPE_V2_PREFIX))
  );
}

function isStrictBase64(value: string): boolean {
  if (!value || value.length % 4 !== 0) {
    return false;
  }
  const decoded = Buffer.from(value, "base64");
  return decoded.length > 0 && decoded.toString("base64") === value;
}

export function isValidEncryptionEnvelope(value: string): boolean {
  if (typeof value !== "string") {
    return false;
  }
  const v2Match = ENCRYPTION_ENVELOPE_V2_REGEX.exec(value);
  if (v2Match) {
    return isStrictBase64(v2Match[3] ?? "");
  }
  const v1Match = ENCRYPTION_ENVELOPE_REGEX.exec(value);
  if (v1Match) {
    return isStrictBase64(v1Match[2] ?? "");
  }
  return false;
}

export function parseEncryptionEnvelope(envelope: string): ParsedEncryptionEnvelope {
  if (!isValidEncryptionEnvelope(envelope)) {
    throw new Error("Invalid encrypted envelope format.");
  }
  const v2Match = ENCRYPTION_ENVELOPE_V2_REGEX.exec(envelope);
  if (v2Match) {
    return {
      version: 2,
      provider: v2Match[1] as EncryptionProviderId,
      keyId: v2Match[2],
      payload: Buffer.from(v2Match[3], "base64"),
    };
  }
  const v1Match = ENCRYPTION_ENVELOPE_REGEX.exec(envelope)!;
  return {
    version: 1,
    provider: null,
    keyId: v1Match[1],
    payload: Buffer.from(v1Match[2], "base64"),
  };
}

export function formatEncryptionEnvelope(
  keyId: string,
  payload: Buffer,
  provider?: EncryptionProviderId,
): string {
  if (!ENCRYPTION_KEY_ID_REGEX.test(keyId)) {
    throw new Error(`Invalid encryption keyId "${keyId}".`);
  }
  if (provider) {
    return `${ENVELOPE_V2_PREFIX}${provider}:${keyId}:${payload.toString("base64")}`;
  }
  return `${ENVELOPE_V1_PREFIX}${keyId}:${payload.toString("base64")}`;
}

export function buildEnvelopeAad(
  keyId: string,
  aad?: string,
  provider?: EncryptionProviderId | null,
): Buffer {
  if (provider) {
    return Buffer.from(`${ENVELOPE_V2_PREFIX}${provider}:${keyId}:${aad ?? ""}`, "utf8");
  }
  return Buffer.from(`${ENVELOPE_V1_PREFIX}${keyId}:${aad ?? ""}`, "utf8");
}
