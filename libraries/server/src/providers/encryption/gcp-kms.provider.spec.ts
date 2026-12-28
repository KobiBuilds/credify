import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceUnavailableException } from "@nestjs/common";
import { computeCrc32c } from "./crc32c.util.js";
import { AwsKmsProvider } from "./aws-kms.provider.js";
import { EncryptionProviderManager } from "./encryption-provider.manager.js";
import { EncryptionService } from "./encryption.service.js";
import { GcpKmsProvider, type GcpKmsClientLike } from "./gcp-kms.provider.js";
import { LocalAesGcmProvider } from "./local-aes-gcm.provider.js";

const VALID_KEY_NAME =
  "projects/example-project-123/locations/us-central1/keyRings/example-ring/cryptoKeys/envelope-key";

describe("GcpKmsProvider (F020 Cloud KMS Envelope Encryption)", () => {
  const originalEnv = { ...process.env };
  let gcpProvider: GcpKmsProvider;
  let service: EncryptionService;
  let masterKey: Buffer;
  let decryptPlaintextRefs: Uint8Array[];

  function createMockClient(options?: {
    tamperEncryptCiphertextCrc?: boolean;
    omitEncryptCiphertextCrc?: boolean;
    rejectVerifiedPlaintext?: boolean;
    tamperDecryptPlaintextCrc?: boolean;
    omitDecryptPlaintextCrc?: boolean;
    cryptoKeyPurpose?: string;
    primaryState?: string;
  }): GcpKmsClientLike {
    return {
      encrypt: vi.fn<GcpKmsClientLike["encrypt"]>(async (req) => {
        expect(computeCrc32c(req.plaintext)).toBe(req.plaintextCrc32c.value);
        expect(computeCrc32c(req.additionalAuthenticatedData)).toBe(
          req.additionalAuthenticatedDataCrc32c.value,
        );

        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", masterKey, iv);
        cipher.setAAD(Buffer.from(req.additionalAuthenticatedData));
        const ct = Buffer.concat([cipher.update(req.plaintext), cipher.final()]);
        const tag = cipher.getAuthTag();
        const wrapped = Buffer.concat([iv, tag, ct]);
        const crc = computeCrc32c(wrapped);

        return [
          {
            name: `${req.name}/cryptoKeyVersions/1`,
            ciphertext: wrapped,
            ciphertextCrc32c: options?.omitEncryptCiphertextCrc
              ? null
              : { value: options?.tamperEncryptCiphertextCrc ? (crc ^ 1) >>> 0 : crc },
            verifiedPlaintextCrc32c: options?.rejectVerifiedPlaintext ? false : true,
            verifiedAdditionalAuthenticatedDataCrc32c: true,
          },
        ];
      }),
      decrypt: vi.fn<GcpKmsClientLike["decrypt"]>(async (req) => {
        expect(computeCrc32c(req.ciphertext)).toBe(req.ciphertextCrc32c.value);
        expect(computeCrc32c(req.additionalAuthenticatedData)).toBe(
          req.additionalAuthenticatedDataCrc32c.value,
        );

        const buf = Buffer.from(req.ciphertext);
        const iv = buf.subarray(0, 12);
        const tag = buf.subarray(12, 28);
        const ct = buf.subarray(28);
        const decipher = createDecipheriv("aes-256-gcm", masterKey, iv, { authTagLength: 16 });
        decipher.setAAD(Buffer.from(req.additionalAuthenticatedData));
        decipher.setAuthTag(tag);
        const rawPlaintext = new Uint8Array(Buffer.concat([decipher.update(ct), decipher.final()]));
        decryptPlaintextRefs.push(rawPlaintext);
        const crc = computeCrc32c(rawPlaintext);

        return [
          {
            plaintext: rawPlaintext,
            plaintextCrc32c: options?.omitDecryptPlaintextCrc
              ? null
              : { value: options?.tamperDecryptPlaintextCrc ? (crc ^ 1) >>> 0 : crc },
          },
        ];
      }),
      getCryptoKey: vi.fn<GcpKmsClientLike["getCryptoKey"]>(async () => [
        {
          purpose: options?.cryptoKeyPurpose ?? "ENCRYPT_DECRYPT",
          primary: { state: options?.primaryState ?? "ENABLED" },
        },
      ]),
    };
  }

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.ENCRYPTION_PROVIDER = "gcp-kms";
    process.env.GCP_KMS_KEY_NAME = VALID_KEY_NAME;
    process.env.GCP_KMS_KEY_ALIAS = "gcp-main";
    delete process.env.ENCRYPTION_READ_ONLY;

    masterKey = randomBytes(32);
    decryptPlaintextRefs = [];
    gcpProvider = new GcpKmsProvider();
    gcpProvider.setClientForTesting(createMockClient());

    service = new EncryptionService(
      new EncryptionProviderManager(new LocalAesGcmProvider(), new AwsKmsProvider(), gcpProvider),
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    gcpProvider.setClientForTesting(null);
  });

  it("computes standard Castagnoli CRC32C vector accurately", () => {
    // Official RFC 3720 / iSCSI check value for ASCII "123456789" is 0xe3069283
    expect(computeCrc32c(Buffer.from("123456789", "ascii"))).toBe(0xe3069283);
  });

  it("round-trips envelope encryption via EncryptionService, enforces AAD, zeroes plaintext DEK & raw Uint8Array, and respects ENCRYPTION_READ_ONLY (AC-1, AC-2)", async () => {
    await expect(service.verifyHealth()).resolves.toBeUndefined();

    const envelope = await service.encrypt("ed25519-privkey-secret", "org:org-1:signing-key:k1");
    expect(envelope.startsWith("enc:v2:gcp-kms:gcp-main:")).toBe(true);

    const decrypted = await service.decrypt(envelope, "org:org-1:signing-key:k1");
    expect(decrypted).toBe("ed25519-privkey-secret");

    // Verify raw Uint8Array returned by KMS client was zeroed in finally block
    expect(decryptPlaintextRefs.length).toBe(1);
    expect(decryptPlaintextRefs[0]!.every((b) => b === 0)).toBe(true);

    // Mismatched AAD fails closed
    await expect(service.decrypt(envelope, "org:org-2:signing-key:k1")).rejects.toThrow();

    // ENCRYPTION_READ_ONLY blocks encrypt (503) while permitting decrypt & verifyHealth
    process.env.ENCRYPTION_READ_ONLY = "true";
    gcpProvider.setClientForTesting(createMockClient({ primaryState: "DISABLED" }));
    await expect(service.verifyHealth()).resolves.toBeUndefined();
    await expect(service.encrypt("blocked", "aad")).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(service.decrypt(envelope, "org:org-1:signing-key:k1")).resolves.toBe(
      "ed25519-privkey-secret",
    );
  });

  it("fails closed on missing or corrupted CRC32C checksums on both encrypt and decrypt (AC-2)", async () => {
    gcpProvider.setClientForTesting(createMockClient({ omitEncryptCiphertextCrc: true }));
    await expect(service.encrypt("secret", "aad")).rejects.toThrow(/ciphertextCrc32c/i);

    gcpProvider.setClientForTesting(createMockClient({ tamperEncryptCiphertextCrc: true }));
    await expect(service.encrypt("secret", "aad")).rejects.toThrow(/CRC32C/i);

    gcpProvider.setClientForTesting(createMockClient({ rejectVerifiedPlaintext: true }));
    await expect(service.encrypt("secret", "aad")).rejects.toThrow(/plaintext CRC32C/i);

    // Valid encrypt first, then fail-closed decrypt checks
    gcpProvider.setClientForTesting(createMockClient());
    const validEnvelope = await service.encrypt("secret", "aad");

    gcpProvider.setClientForTesting(createMockClient({ omitDecryptPlaintextCrc: true }));
    await expect(service.decrypt(validEnvelope, "aad")).rejects.toThrow(/plaintextCrc32c/i);

    gcpProvider.setClientForTesting(createMockClient({ tamperDecryptPlaintextCrc: true }));
    await expect(service.decrypt(validEnvelope, "aad")).rejects.toThrow(/CRC32C/i);
    // Ensure raw plaintext was STILL zeroed even on checksum failure
    expect(decryptPlaintextRefs.every((ref) => ref.every((b) => b === 0))).toBe(true);
  });

  it("validates CryptoKey purpose and primary state in verifyHealth() (AC-3)", async () => {
    gcpProvider.setClientForTesting(createMockClient({ cryptoKeyPurpose: "ASYMMETRIC_SIGN" }));
    await expect(service.verifyHealth()).rejects.toThrow(/ENCRYPT_DECRYPT/);

    gcpProvider.setClientForTesting(createMockClient({ primaryState: "DESTROY_SCHEDULED" }));
    await expect(service.verifyHealth()).rejects.toThrow(/ENABLED/);
  });
});
