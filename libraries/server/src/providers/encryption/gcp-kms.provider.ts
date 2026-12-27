import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { KeyManagementServiceClient } from "@google-cloud/kms";
import { Injectable } from "@nestjs/common";
import { computeCrc32c } from "./crc32c.util.js";
import {
  AES_256_KEY_BYTES,
  AES_GCM_AUTH_TAG_BYTES,
  AES_GCM_IV_BYTES,
  ENCRYPTION_KEY_ID_REGEX,
  ENVELOPE_BINARY_VERSION,
  buildEnvelopeAad,
  formatEncryptionEnvelope,
  parseEncryptionEnvelope,
  type EncryptionProvider,
} from "./encryption-provider.interface.js";

export const GCP_KMS_KEY_NAME_REGEX =
  /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/locations\/[a-z0-9-]+\/keyRings\/[a-zA-Z0-9_-]{1,63}\/cryptoKeys\/[a-zA-Z0-9_-]{1,63}$/;

const HEALTH_CACHE_TTL_MS = 30_000;

export interface GcpKmsCrc32cValue {
  value?: number | string | null;
}

export interface GcpKmsEncryptResponse {
  name?: string | null;
  ciphertext?: Uint8Array | string | null;
  ciphertextCrc32c?: GcpKmsCrc32cValue | null;
  verifiedPlaintextCrc32c?: boolean | null;
  verifiedAdditionalAuthenticatedDataCrc32c?: boolean | null;
}

export interface GcpKmsDecryptResponse {
  plaintext?: Uint8Array | string | null;
  plaintextCrc32c?: GcpKmsCrc32cValue | null;
}

export interface GcpKmsCryptoKeyResponse {
  purpose?: string | number | null;
  primary?: {
    state?: string | number | null;
  } | null;
}

export interface GcpKmsClientLike {
  encrypt(request: {
    name: string;
    plaintext: Uint8Array;
    additionalAuthenticatedData: Uint8Array;
    plaintextCrc32c: { value: number };
    additionalAuthenticatedDataCrc32c: { value: number };
  }): Promise<[GcpKmsEncryptResponse, ...unknown[]]>;
  decrypt(request: {
    name: string;
    ciphertext: Uint8Array;
    additionalAuthenticatedData: Uint8Array;
    ciphertextCrc32c: { value: number };
    additionalAuthenticatedDataCrc32c: { value: number };
  }): Promise<[GcpKmsDecryptResponse, ...unknown[]]>;
  getCryptoKey(request: { name: string }): Promise<[GcpKmsCryptoKeyResponse, ...unknown[]]>;
}

function toUint8Array(value: Uint8Array | string | null | undefined): Uint8Array | null {
  if (!value) {
    return null;
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  if (typeof value === "string") {
    return Buffer.from(value, "base64");
  }
  return null;
}

function parseCrc32cResponseValue(value: GcpKmsCrc32cValue | null | undefined): number | null {
  if (!value || value.value === undefined || value.value === null) {
    return null;
  }
  const num = Number(value.value);
  if (!Number.isSafeInteger(num) || num < 0 || num > 0xffffffff) {
    return null;
  }
  return num >>> 0;
}

@Injectable()
export class GcpKmsProvider implements EncryptionProvider {
  readonly id = "gcp-kms" as const;
  private customClient: GcpKmsClientLike | null = null;
  private cachedClient: KeyManagementServiceClient | null = null;
  private lastHealthyKey: string | null = null;
  private lastHealthyAtMs = 0;

  setClientForTesting(client: GcpKmsClientLike | null): void {
    this.customClient = client;
    this.lastHealthyKey = null;
    this.lastHealthyAtMs = 0;
  }

  async encrypt(plaintext: string, aad?: string): Promise<string> {
    const { keyId, kmsKeyName, client } = this.resolveConfig(true);
    const dek = randomBytes(AES_256_KEY_BYTES);

    try {
      const additionalAuthenticatedData = buildEnvelopeAad(keyId, aad, this.id);
      const plaintextCrc32c = computeCrc32c(dek);
      const aadCrc32c = computeCrc32c(additionalAuthenticatedData);

      const [response] = await client.encrypt({
        name: kmsKeyName,
        plaintext: dek,
        additionalAuthenticatedData,
        plaintextCrc32c: { value: plaintextCrc32c },
        additionalAuthenticatedDataCrc32c: { value: aadCrc32c },
      });

      if (!response?.name) {
        throw new Error("Google Cloud KMS encrypt response omitted resource name.");
      }
      if (response.verifiedPlaintextCrc32c !== true) {
        throw new Error("Google Cloud KMS failed to verify plaintext CRC32C checksum.");
      }
      if (response.verifiedAdditionalAuthenticatedDataCrc32c !== true) {
        throw new Error("Google Cloud KMS failed to verify AAD CRC32C checksum.");
      }

      const rawCiphertext = toUint8Array(response.ciphertext);
      if (!rawCiphertext || rawCiphertext.byteLength === 0) {
        throw new Error("Google Cloud KMS encrypt did not return ciphertext.");
      }

      const expectedCiphertextCrc = parseCrc32cResponseValue(response.ciphertextCrc32c);
      if (expectedCiphertextCrc === null) {
        throw new Error("Google Cloud KMS encrypt omitted ciphertextCrc32c checksum.");
      }
      if (computeCrc32c(rawCiphertext) !== expectedCiphertextCrc) {
        throw new Error("Google Cloud KMS encrypt ciphertext CRC32C integrity mismatch.");
      }

      const encryptedDataKey = Buffer.from(
        rawCiphertext.buffer,
        rawCiphertext.byteOffset,
        rawCiphertext.byteLength,
      );

      const iv = randomBytes(AES_GCM_IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", dek, iv);
      cipher.setAAD(additionalAuthenticatedData);

      const ciphertextBuf = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const authTag = cipher.getAuthTag();

      const header = Buffer.allocUnsafe(3);
      header.writeUInt8(ENVELOPE_BINARY_VERSION, 0);
      header.writeUInt16BE(encryptedDataKey.byteLength, 1);

      const payload = Buffer.concat([header, encryptedDataKey, iv, authTag, ciphertextBuf]);
      return formatEncryptionEnvelope(keyId, payload, this.id);
    } finally {
      dek.fill(0);
    }
  }

  async decrypt(ciphertext: string, aad?: string): Promise<string> {
    const { kmsKeyName, client } = this.resolveConfig(false);
    const parsed = parseEncryptionEnvelope(ciphertext);
    if (parsed.version === 2 && parsed.provider !== this.id) {
      throw new Error(
        `Encrypted envelope provider "${parsed.provider}" does not match "${this.id}".`,
      );
    }
    const { keyId, payload } = parsed;

    if (payload.length < 3) {
      throw new Error("Encrypted GCP KMS envelope payload is truncated.");
    }

    const version = payload.readUInt8(0);
    if (version !== ENVELOPE_BINARY_VERSION) {
      throw new Error(`Unsupported encryption envelope binary version ${version}.`);
    }

    const edkLength = payload.readUInt16BE(1);
    const edkStart = 3;
    const ivStart = edkStart + edkLength;
    const tagStart = ivStart + AES_GCM_IV_BYTES;
    const cipherStart = tagStart + AES_GCM_AUTH_TAG_BYTES;

    if (edkLength === 0 || payload.length < cipherStart) {
      throw new Error("Encrypted GCP KMS envelope payload has invalid lengths.");
    }

    const encryptedDataKey = payload.subarray(edkStart, ivStart);
    const iv = payload.subarray(ivStart, tagStart);
    const authTag = payload.subarray(tagStart, cipherStart);
    const encrypted = payload.subarray(cipherStart);

    const additionalAuthenticatedData = buildEnvelopeAad(keyId, aad, parsed.provider);
    const ciphertextCrc32c = computeCrc32c(encryptedDataKey);
    const aadCrc32c = computeCrc32c(additionalAuthenticatedData);

    const [response] = await client.decrypt({
      name: kmsKeyName,
      ciphertext: encryptedDataKey,
      additionalAuthenticatedData,
      ciphertextCrc32c: { value: ciphertextCrc32c },
      additionalAuthenticatedDataCrc32c: { value: aadCrc32c },
    });

    const rawPlaintext = toUint8Array(response?.plaintext);
    if (!rawPlaintext || rawPlaintext.byteLength === 0) {
      throw new Error("Google Cloud KMS decrypt did not return a plaintext data key.");
    }

    const dek = Buffer.from(rawPlaintext.buffer, rawPlaintext.byteOffset, rawPlaintext.byteLength);

    try {
      const expectedPlaintextCrc = parseCrc32cResponseValue(response?.plaintextCrc32c);
      if (expectedPlaintextCrc === null) {
        throw new Error("Google Cloud KMS decrypt omitted plaintextCrc32c checksum.");
      }
      if (computeCrc32c(rawPlaintext) !== expectedPlaintextCrc) {
        throw new Error("Google Cloud KMS decrypt plaintext CRC32C integrity mismatch.");
      }
      if (dek.byteLength !== AES_256_KEY_BYTES) {
        throw new Error("Google Cloud KMS decrypted data key has invalid length.");
      }

      const decipher = createDecipheriv("aes-256-gcm", dek, iv, { authTagLength: 16 });
      decipher.setAAD(additionalAuthenticatedData);
      decipher.setAuthTag(authTag);

      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
    } finally {
      dek.fill(0);
      rawPlaintext.fill(0);
    }
  }

  async verifyHealth(): Promise<void> {
    const { kmsKeyName, client } = this.resolveConfig(true);
    const readOnly = process.env.ENCRYPTION_READ_ONLY?.trim() === "true";
    const cacheKey = `${kmsKeyName}|${readOnly}`;

    if (
      !this.customClient &&
      this.lastHealthyKey === cacheKey &&
      Date.now() - this.lastHealthyAtMs < HEALTH_CACHE_TTL_MS
    ) {
      return;
    }

    const [cryptoKey] = await client.getCryptoKey({ name: kmsKeyName });
    if (!cryptoKey || cryptoKey.purpose !== "ENCRYPT_DECRYPT") {
      throw new Error("Configured GCP Cloud KMS CryptoKey must have purpose ENCRYPT_DECRYPT.");
    }

    if (!readOnly && cryptoKey.primary?.state !== "ENABLED") {
      throw new Error("Configured GCP Cloud KMS CryptoKey primary version must be ENABLED.");
    }

    if (!this.customClient) {
      this.lastHealthyKey = cacheKey;
      this.lastHealthyAtMs = Date.now();
    }
  }

  private resolveConfig(requireAliasValid: boolean): {
    keyId: string;
    kmsKeyName: string;
    client: GcpKmsClientLike;
  } {
    const kmsKeyName = process.env.GCP_KMS_KEY_NAME?.trim();
    if (!kmsKeyName || !GCP_KMS_KEY_NAME_REGEX.test(kmsKeyName)) {
      throw new Error(
        "GCP_KMS_KEY_NAME must be a valid Cloud KMS CryptoKey resource path when ENCRYPTION_PROVIDER=gcp-kms.",
      );
    }

    const rawAlias = process.env.GCP_KMS_KEY_ALIAS?.trim();
    const keyId = rawAlias || "gcpkms";
    if (requireAliasValid && !ENCRYPTION_KEY_ID_REGEX.test(keyId)) {
      throw new Error("GCP_KMS_KEY_ALIAS must match /^[a-zA-Z0-9_-]{1,64}$/.");
    }

    return {
      keyId,
      kmsKeyName,
      client: this.getClient(),
    };
  }

  private getClient(): GcpKmsClientLike {
    if (this.customClient) {
      return this.customClient;
    }
    if (!this.cachedClient) {
      this.cachedClient = new KeyManagementServiceClient();
    }
    return this.cachedClient as unknown as GcpKmsClientLike;
  }
}
