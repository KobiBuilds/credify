import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { DecryptCommand, GenerateDataKeyCommand } from "@aws-sdk/client-kms";
import { LocalAesGcmProvider } from "./local-aes-gcm.provider.js";
import { AwsKmsProvider, type KmsClientLike } from "./aws-kms.provider.js";
import { EncryptionProviderManager } from "./encryption-provider.manager.js";
import { EncryptionService } from "./encryption.service.js";

const KEY_1 = Buffer.alloc(32, 0x11).toString("hex");
const KEY_2 = Buffer.alloc(32, 0x22).toString("hex");

describe("EncryptionService", () => {
  const originalEnv = { ...process.env };
  let localProvider: LocalAesGcmProvider;
  let kmsProvider: AwsKmsProvider;
  let service: EncryptionService;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.ENCRYPTION_PROVIDER = "local";
    process.env.ENCRYPTION_LOCAL_KEY = KEY_1;
    delete process.env.ENCRYPTION_LOCAL_KEY_ID;
    delete process.env.ENCRYPTION_LOCAL_KEYS;
    delete process.env.ENCRYPTION_READ_ONLY;

    localProvider = new LocalAesGcmProvider();
    kmsProvider = new AwsKmsProvider();
    service = new EncryptionService(new EncryptionProviderManager(localProvider, kmsProvider));
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    kmsProvider.setClientForTesting(null);
  });

  it("round-trips secrets with LocalAesGcmProvider and binds AAD (AC-1)", async () => {
    await expect(service.onModuleInit()).resolves.toBeUndefined();

    const ciphertext = await service.encrypt("ed25519-private-key-hex", "org:org-1:signing-key");
    expect(ciphertext.startsWith("enc:v2:local:default:")).toBe(true);
    expect(service.isEncrypted(ciphertext)).toBe(true);

    await expect(service.decrypt(ciphertext, "org:org-1:signing-key")).resolves.toBe(
      "ed25519-private-key-hex",
    );

    // Cross-tenant AAD mismatch fails closed
    await expect(service.decrypt(ciphertext, "org:org-2:signing-key")).rejects.toThrow();

    // Tampered keyId fails AAD verification
    const swappedKey = ciphertext.replace("enc:v2:local:default:", "enc:v2:local:other:");
    await expect(service.decrypt(swappedKey, "org:org-1:signing-key")).rejects.toThrow();

    // Mismatched provider inside envelope fails closed directly on LocalAesGcmProvider
    const swappedProvider = ciphertext.replace("enc:v2:local:default:", "enc:v2:aws-kms:default:");
    await expect(localProvider.decrypt(swappedProvider, "org:org-1:signing-key")).rejects.toThrow(
      /provider "aws-kms" does not match "local"/i,
    );

    // Bit-flipped payload fails GCM auth tag
    const parts = ciphertext.split(":");
    const raw = Buffer.from(parts[4]!, "base64");
    raw[raw.length - 1] ^= 0x01;
    const tampered = `enc:v2:${parts[2]}:${parts[3]}:${raw.toString("base64")}`;
    await expect(service.decrypt(tampered, "org:org-1:signing-key")).rejects.toThrow();
  });

  it("supports multi-key rotation via ENCRYPTION_LOCAL_KEY_ID and ENCRYPTION_LOCAL_KEYS (AC-1)", async () => {
    process.env.ENCRYPTION_LOCAL_KEY_ID = "k1";
    process.env.ENCRYPTION_LOCAL_KEY = KEY_1;
    const legacyCipher = await service.encrypt("rotate-me", "org:1");
    expect(legacyCipher.startsWith("enc:v2:local:k1:")).toBe(true);

    // Rotate active key to k2 while retaining k1 in ENCRYPTION_LOCAL_KEYS
    process.env.ENCRYPTION_LOCAL_KEY_ID = "k2";
    process.env.ENCRYPTION_LOCAL_KEY = KEY_2;
    process.env.ENCRYPTION_LOCAL_KEYS = `k1:${KEY_1}`;

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    await expect(service.decrypt(legacyCipher, "org:1")).resolves.toBe("rotate-me");

    const rotatedCipher = await service.encrypt("new-secret", "org:1");
    expect(rotatedCipher.startsWith("enc:v2:local:k2:")).toBe(true);
    await expect(service.decrypt(rotatedCipher, "org:1")).resolves.toBe("new-secret");
  });

  it("decrypts legacy enc:v1: envelopes and routes enc:v2: envelopes across providers (F039 AC-2)", async () => {
    // 1. Construct a legacy enc:v1:default:<base64> envelope with binary version 0x01 and v1 AAD binding
    const aad = "org:legacy:signing-key";
    const iv = randomBytes(12);
    const keyBuf = Buffer.from(KEY_1, "hex");
    const cipher = createCipheriv("aes-256-gcm", keyBuf, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(`enc:v1:default:${aad}`, "utf8"));
    const ct = Buffer.concat([cipher.update("legacy-v1-secret", "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    const legacyV1 = `enc:v1:default:${Buffer.concat([Buffer.from([0x01]), iv, tag, ct]).toString("base64")}`;

    expect(service.isEncrypted(legacyV1)).toBe(true);
    await expect(service.decrypt(legacyV1, aad)).resolves.toBe("legacy-v1-secret");
    // Double-encrypt guard blocks legacy enc:v1: as well as enc:v2:
    await expect(service.encrypt(legacyV1, aad)).rejects.toBeInstanceOf(BadRequestException);

    // 2. Encrypt under local provider, then switch active provider to aws-kms and decrypt local enc:v2:
    const localV2 = await service.encrypt("migrated-secret", "org:mig:key");
    expect(localV2.startsWith("enc:v2:local:default:")).toBe(true);
    process.env.ENCRYPTION_PROVIDER = "aws-kms";
    process.env.AWS_KMS_KEY_ID = "arn:aws:kms:us-east-1:123456789012:key/test-key";
    process.env.AWS_REGION = "us-east-1";
    await expect(service.decrypt(localV2, "org:mig:key")).resolves.toBe("migrated-secret");
  });

  it("fails fast onModuleInit when key is missing, all-zero, or malformed (AC-1)", async () => {
    process.env.ENCRYPTION_LOCAL_KEY = "";
    await expect(service.onModuleInit()).rejects.toThrow();

    process.env.ENCRYPTION_LOCAL_KEY = "0".repeat(64);
    await expect(service.onModuleInit()).rejects.toThrow();

    process.env.ENCRYPTION_LOCAL_KEY = "not-hex";
    await expect(service.onModuleInit()).rejects.toThrow();
  });

  it("rejects double-encryption with 400 and read-only encrypt with 503 while decrypt remains active (AC-1)", async () => {
    const cipher = await service.encrypt("secret-value", "aad");

    await expect(service.encrypt(cipher, "aad")).rejects.toBeInstanceOf(BadRequestException);

    process.env.ENCRYPTION_READ_ONLY = "true";
    await expect(service.onModuleInit()).resolves.toBeUndefined();
    await expect(service.encrypt("another-secret", "aad")).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(service.decrypt(cipher, "aad")).resolves.toBe("secret-value");
  });

  it("supports envelope encryption with mocked AwsKmsProvider, binds EncryptionContext, and zeroes data keys (AC-1)", async () => {
    process.env.ENCRYPTION_PROVIDER = "aws-kms";
    process.env.AWS_KMS_KEY_ID = "arn:aws:kms:us-east-1:123456789012:key/test-key";
    process.env.AWS_REGION = "us-east-1";
    process.env.AWS_KMS_KEY_ALIAS = "kms-main";

    const masterWrappingKey = randomBytes(32);
    const issuedPlaintextKeys: Uint8Array[] = [];

    const mockKmsClient: KmsClientLike = {
      send: vi.fn(async (command) => {
        if (command instanceof GenerateDataKeyCommand) {
          const dataKey = randomBytes(32);
          issuedPlaintextKeys.push(dataKey);
          const iv = randomBytes(12);
          const cipher = createCipheriv("aes-256-gcm", masterWrappingKey, iv);
          cipher.setAAD(Buffer.from(JSON.stringify(command.input.EncryptionContext ?? {})));
          const wrapped = Buffer.concat([cipher.update(dataKey), cipher.final()]);
          const tag = cipher.getAuthTag();
          return {
            Plaintext: dataKey,
            CiphertextBlob: Buffer.concat([iv, tag, wrapped]),
          };
        }

        if (command instanceof DecryptCommand) {
          const blob = Buffer.from(command.input.CiphertextBlob!);
          const iv = blob.subarray(0, 12);
          const tag = blob.subarray(12, 28);
          const wrapped = blob.subarray(28);
          const decipher = createDecipheriv("aes-256-gcm", masterWrappingKey, iv, {
            authTagLength: 16,
          });
          decipher.setAAD(Buffer.from(JSON.stringify(command.input.EncryptionContext ?? {})));
          decipher.setAuthTag(tag);
          const unwrapped = Buffer.concat([decipher.update(wrapped), decipher.final()]);
          issuedPlaintextKeys.push(unwrapped);
          return { Plaintext: unwrapped };
        }

        throw new Error("Unexpected KMS command");
      }),
    };

    kmsProvider.setClientForTesting(mockKmsClient);
    await expect(service.onModuleInit()).resolves.toBeUndefined();

    const largePayload = "k".repeat(8192);
    const encrypted = await service.encrypt(largePayload, "org:acme:webhook");
    expect(encrypted.startsWith("enc:v2:aws-kms:kms-main:")).toBe(true);

    await expect(service.decrypt(encrypted, "org:acme:webhook")).resolves.toBe(largePayload);
    await expect(service.decrypt(encrypted, "org:other:webhook")).rejects.toThrow();

    // Verify all issued plaintext data keys were zeroed after use
    expect(issuedPlaintextKeys.length).toBeGreaterThanOrEqual(2);
    for (const buf of issuedPlaintextKeys) {
      expect(Buffer.from(buf).every((b) => b === 0)).toBe(true);
    }
  });
});
