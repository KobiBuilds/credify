import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { DecryptCommand, GenerateDataKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { Injectable } from "@nestjs/common";
import {
  AES_256_KEY_BYTES,
  AES_GCM_AUTH_TAG_BYTES,
  AES_GCM_IV_BYTES,
  ENVELOPE_BINARY_VERSION,
  ENCRYPTION_KEY_ID_REGEX,
  buildEnvelopeAad,
  formatEncryptionEnvelope,
  parseEncryptionEnvelope,
  type EncryptionProvider,
} from "./encryption-provider.interface.js";

export interface KmsClientLike {
  send(command: GenerateDataKeyCommand | DecryptCommand): Promise<{
    Plaintext?: Uint8Array;
    CiphertextBlob?: Uint8Array;
  }>;
}

@Injectable()
export class AwsKmsProvider implements EncryptionProvider {
  readonly id = "aws-kms" as const;
  private customClient: KmsClientLike | null = null;
  private cachedRegion: string | null = null;
  private cachedClient: KMSClient | null = null;

  setClientForTesting(client: KmsClientLike | null): void {
    this.customClient = client;
  }

  async encrypt(plaintext: string, aad?: string): Promise<string> {
    const { keyId, kmsKeyId, client } = this.resolveConfig();
    const encryptionContext = this.buildEncryptionContext(keyId, aad);

    const dataKeyResult = await client.send(
      new GenerateDataKeyCommand({
        KeyId: kmsKeyId,
        KeySpec: "AES_256",
        EncryptionContext: encryptionContext,
      }),
    );

    if (!dataKeyResult.Plaintext || !dataKeyResult.CiphertextBlob) {
      throw new Error("AWS KMS GenerateDataKey did not return Plaintext and CiphertextBlob.");
    }

    const rawPlaintext = dataKeyResult.Plaintext;
    const plaintextKey = Buffer.from(
      rawPlaintext.buffer,
      rawPlaintext.byteOffset,
      rawPlaintext.byteLength,
    );
    const encryptedDataKey = Buffer.from(dataKeyResult.CiphertextBlob);

    try {
      if (plaintextKey.byteLength !== AES_256_KEY_BYTES) {
        throw new Error("AWS KMS returned an unexpected data key length.");
      }

      const iv = randomBytes(AES_GCM_IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", plaintextKey, iv);
      cipher.setAAD(buildEnvelopeAad(keyId, aad, this.id));

      const ciphertextBuf = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const authTag = cipher.getAuthTag();

      const header = Buffer.allocUnsafe(3);
      header.writeUInt8(ENVELOPE_BINARY_VERSION, 0);
      header.writeUInt16BE(encryptedDataKey.byteLength, 1);

      const payload = Buffer.concat([header, encryptedDataKey, iv, authTag, ciphertextBuf]);
      return formatEncryptionEnvelope(keyId, payload, this.id);
    } finally {
      plaintextKey.fill(0);
      rawPlaintext.fill(0);
    }
  }

  async decrypt(ciphertext: string, aad?: string): Promise<string> {
    const { kmsKeyId, client } = this.resolveConfig(false);
    const parsed = parseEncryptionEnvelope(ciphertext);
    if (parsed.version === 2 && parsed.provider !== this.id) {
      throw new Error(
        `Encrypted envelope provider "${parsed.provider}" does not match "${this.id}".`,
      );
    }
    const { keyId, payload } = parsed;

    if (payload.length < 3) {
      throw new Error("Encrypted KMS envelope payload is truncated.");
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
      throw new Error("Encrypted KMS envelope payload has invalid lengths.");
    }

    const encryptedDataKey = payload.subarray(edkStart, ivStart);
    const iv = payload.subarray(ivStart, tagStart);
    const authTag = payload.subarray(tagStart, cipherStart);
    const encrypted = payload.subarray(cipherStart);

    const decryptResult = await client.send(
      new DecryptCommand({
        CiphertextBlob: encryptedDataKey,
        KeyId: kmsKeyId,
        EncryptionContext: this.buildEncryptionContext(keyId, aad),
      }),
    );

    if (!decryptResult.Plaintext) {
      throw new Error("AWS KMS Decrypt did not return a Plaintext data key.");
    }

    const rawPlaintext = decryptResult.Plaintext;
    const plaintextKey = Buffer.from(
      rawPlaintext.buffer,
      rawPlaintext.byteOffset,
      rawPlaintext.byteLength,
    );
    try {
      if (plaintextKey.byteLength !== AES_256_KEY_BYTES) {
        throw new Error("AWS KMS decrypted data key has invalid length.");
      }

      const decipher = createDecipheriv("aes-256-gcm", plaintextKey, iv, { authTagLength: 16 });
      decipher.setAAD(buildEnvelopeAad(keyId, aad, parsed.provider));
      decipher.setAuthTag(authTag);

      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
    } finally {
      plaintextKey.fill(0);
      rawPlaintext.fill(0);
    }
  }

  async verifyHealth(): Promise<void> {
    this.resolveConfig();
  }

  private buildEncryptionContext(keyId: string, aad?: string): Record<string, string> {
    return {
      scope: aad ?? "default",
      keyId,
    };
  }

  private resolveConfig(requireAliasValid = true): {
    keyId: string;
    kmsKeyId: string;
    client: KmsClientLike;
  } {
    const kmsKeyId = process.env.AWS_KMS_KEY_ID?.trim();
    if (!kmsKeyId) {
      throw new Error("AWS_KMS_KEY_ID is required when ENCRYPTION_PROVIDER=aws-kms.");
    }

    const region = process.env.AWS_REGION?.trim();
    if (!region) {
      throw new Error("AWS_REGION is required when ENCRYPTION_PROVIDER=aws-kms.");
    }

    const rawAlias = process.env.AWS_KMS_KEY_ALIAS?.trim();
    const keyId = rawAlias || "kms";
    if (requireAliasValid && !ENCRYPTION_KEY_ID_REGEX.test(keyId)) {
      throw new Error("AWS_KMS_KEY_ALIAS must match /^[a-zA-Z0-9_-]{1,64}$/.");
    }

    const client = this.getClient(region);
    return { keyId, kmsKeyId, client };
  }

  private getClient(region: string): KmsClientLike {
    if (this.customClient) {
      return this.customClient;
    }
    if (!this.cachedClient || this.cachedRegion !== region) {
      this.cachedClient = new KMSClient({ region });
      this.cachedRegion = region;
    }
    return this.cachedClient;
  }
}
