import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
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

const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/;
const ALL_ZEROS_64_REGEX = /^0{64}$/;

interface LocalKeyring {
  activeKeyId: string;
  keys: Map<string, Buffer>;
}

@Injectable()
export class LocalAesGcmProvider implements EncryptionProvider {
  readonly id = "local" as const;

  async encrypt(plaintext: string, aad?: string): Promise<string> {
    const keyring = this.loadKeyring();
    const key = keyring.keys.get(keyring.activeKeyId);
    if (!key) {
      throw new Error(`Active encryption key "${keyring.activeKeyId}" is not loaded.`);
    }
    return this.encryptWithKey(keyring.activeKeyId, key, plaintext, aad);
  }

  async decrypt(ciphertext: string, aad?: string): Promise<string> {
    const keyring = this.loadKeyring();
    const parsed = parseEncryptionEnvelope(ciphertext);
    if (parsed.version === 2 && parsed.provider !== this.id) {
      throw new Error(
        `Encrypted envelope provider "${parsed.provider}" does not match "${this.id}".`,
      );
    }
    const key = keyring.keys.get(parsed.keyId);
    if (!key) {
      throw new Error(`Unknown encryption keyId "${parsed.keyId}".`);
    }
    return this.decryptWithKey(parsed.keyId, key, parsed.payload, aad, parsed.provider);
  }

  async verifyHealth(): Promise<void> {
    const keyring = this.loadKeyring();
    const activeKey = keyring.keys.get(keyring.activeKeyId);
    if (!activeKey) {
      throw new Error(`Active encryption key "${keyring.activeKeyId}" is missing from keyring.`);
    }

    const probe = "credify-encryption-self-test";
    const probeAad = "health:verify";
    const encrypted = this.encryptWithKey(keyring.activeKeyId, activeKey, probe, probeAad);
    const decrypted = await this.decrypt(encrypted, probeAad);
    if (decrypted !== probe) {
      throw new Error("LocalAesGcmProvider round-trip self-test failed.");
    }

    const parsed = parseEncryptionEnvelope(encrypted);
    const tamperedPayload = Buffer.from(parsed.payload);
    tamperedPayload[tamperedPayload.length - 1] ^= 0xff;
    const tampered = formatEncryptionEnvelope(
      parsed.keyId,
      tamperedPayload,
      parsed.provider ?? undefined,
    );

    let tamperRejected = false;
    try {
      await this.decrypt(tampered, probeAad);
    } catch {
      tamperRejected = true;
    }

    if (!tamperRejected) {
      throw new Error("LocalAesGcmProvider tamper-rejection self-test failed.");
    }
  }

  private encryptWithKey(keyId: string, key: Buffer, plaintext: string, aad?: string): string {
    const iv = randomBytes(AES_GCM_IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(buildEnvelopeAad(keyId, aad, this.id));

    const ciphertextBuf = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const payload = Buffer.concat([
      Buffer.from([ENVELOPE_BINARY_VERSION]),
      iv,
      authTag,
      ciphertextBuf,
    ]);

    return formatEncryptionEnvelope(keyId, payload, this.id);
  }

  private decryptWithKey(
    keyId: string,
    key: Buffer,
    payload: Buffer,
    aad?: string,
    provider?: "local" | "aws-kms" | "gcp-kms" | null,
  ): string {
    const minBytes = 1 + AES_GCM_IV_BYTES + AES_GCM_AUTH_TAG_BYTES;
    if (payload.length < minBytes) {
      throw new Error("Encrypted payload is truncated.");
    }

    const version = payload.readUInt8(0);
    if (version !== ENVELOPE_BINARY_VERSION) {
      throw new Error(`Unsupported encryption envelope binary version ${version}.`);
    }

    const ivStart = 1;
    const tagStart = ivStart + AES_GCM_IV_BYTES;
    const cipherStart = tagStart + AES_GCM_AUTH_TAG_BYTES;

    const iv = payload.subarray(ivStart, tagStart);
    const authTag = payload.subarray(tagStart, cipherStart);
    const encrypted = payload.subarray(cipherStart);

    const decipher = createDecipheriv("aes-256-gcm", key, iv, {
      authTagLength: AES_GCM_AUTH_TAG_BYTES,
    });
    decipher.setAAD(buildEnvelopeAad(keyId, aad, provider));
    decipher.setAuthTag(authTag);

    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  }

  private loadKeyring(): LocalKeyring {
    const activeKeyId = process.env.ENCRYPTION_LOCAL_KEY_ID?.trim() || "default";
    if (!ENCRYPTION_KEY_ID_REGEX.test(activeKeyId)) {
      throw new Error("ENCRYPTION_LOCAL_KEY_ID must match /^[a-zA-Z0-9_-]{1,64}$/.");
    }

    const primaryHex = process.env.ENCRYPTION_LOCAL_KEY?.trim() ?? "";
    const keys = new Map<string, Buffer>();
    keys.set(activeKeyId, this.parseHexKey("ENCRYPTION_LOCAL_KEY", primaryHex));

    const extraKeysRaw = process.env.ENCRYPTION_LOCAL_KEYS?.trim();
    if (extraKeysRaw) {
      for (const rawEntry of extraKeysRaw.split(",")) {
        const entry = rawEntry.trim();
        if (!entry) {
          throw new Error("ENCRYPTION_LOCAL_KEYS must not contain empty entries.");
        }
        const colonIndex = entry.indexOf(":");
        if (colonIndex <= 0) {
          throw new Error("ENCRYPTION_LOCAL_KEYS entries must follow <keyId>:<64hex>.");
        }
        const entryKeyId = entry.slice(0, colonIndex).trim();
        const entryHex = entry.slice(colonIndex + 1).trim();

        if (!ENCRYPTION_KEY_ID_REGEX.test(entryKeyId)) {
          throw new Error(`Invalid keyId "${entryKeyId}" in ENCRYPTION_LOCAL_KEYS.`);
        }
        if (keys.has(entryKeyId)) {
          throw new Error(`Duplicate keyId "${entryKeyId}" in local encryption keyring.`);
        }

        keys.set(entryKeyId, this.parseHexKey(`ENCRYPTION_LOCAL_KEYS[${entryKeyId}]`, entryHex));
      }
    }

    return { activeKeyId, keys };
  }

  private parseHexKey(label: string, hex: string): Buffer {
    if (!HEX_64_REGEX.test(hex) || ALL_ZEROS_64_REGEX.test(hex)) {
      throw new Error(`${label} must be a non-zero 64-character hex string (32 bytes).`);
    }
    const buf = Buffer.from(hex, "hex");
    if (buf.byteLength !== AES_256_KEY_BYTES) {
      throw new Error(`${label} must decode to exactly 32 bytes.`);
    }
    return buf;
  }
}
