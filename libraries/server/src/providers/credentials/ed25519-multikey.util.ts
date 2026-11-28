import { createHash, createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import type { Ed25519PublicJwk } from "@credify/helpers";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, number>(Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, idx]));

const ED25519_MULTICODEC_PREFIX = Uint8Array.from([0xed, 0x01]);
const ED25519_RAW_PUBLIC_KEY_BYTES = 32;

export function encodeBase58Btc(input: Uint8Array): string {
  if (input.length === 0) {
    return "";
  }

  let zeros = 0;
  while (zeros < input.length && input[zeros] === 0) {
    zeros += 1;
  }
  if (zeros === input.length) {
    return "1".repeat(zeros);
  }

  const digits: number[] = [0];
  for (let i = zeros; i < input.length; i += 1) {
    let carry = input[i];
    for (let j = 0; j < digits.length; j += 1) {
      const value = digits[j] * 256 + carry;
      digits[j] = value % 58;
      carry = Math.floor(value / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }

  let output = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    output += BASE58_ALPHABET[digits[i]];
  }

  return output;
}

export function decodeBase58Btc(encoded: string): Buffer {
  if (typeof encoded !== "string" || encoded.length === 0) {
    throw new Error("Base58btc input must be a non-empty string.");
  }

  let zeros = 0;
  while (zeros < encoded.length && encoded[zeros] === "1") {
    zeros += 1;
  }

  const bytes: number[] = [];
  for (let i = zeros; i < encoded.length; i += 1) {
    const ch = encoded[i];
    const value = BASE58_MAP.get(ch);
    if (value === undefined) {
      throw new Error(`Invalid base58btc character "${ch}".`);
    }

    let carry = value;
    for (let j = 0; j < bytes.length; j += 1) {
      const acc = bytes[j] * 58 + carry;
      bytes[j] = acc & 0xff;
      carry = acc >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  const result = Buffer.alloc(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    result[zeros + i] = bytes[bytes.length - 1 - i];
  }

  return result;
}

export function encodeEd25519PublicKeyMultibase(rawPublicKey32: Uint8Array): string {
  if (rawPublicKey32.length !== ED25519_RAW_PUBLIC_KEY_BYTES) {
    throw new Error(
      `Ed25519 raw public key must be ${ED25519_RAW_PUBLIC_KEY_BYTES} bytes, got ${rawPublicKey32.length}.`,
    );
  }
  const prefixed = new Uint8Array(2 + ED25519_RAW_PUBLIC_KEY_BYTES);
  prefixed.set(ED25519_MULTICODEC_PREFIX, 0);
  prefixed.set(rawPublicKey32, 2);
  return `z${encodeBase58Btc(prefixed)}`;
}

export function decodeEd25519PublicKeyMultibase(publicKeyMultibase: string): Buffer {
  if (!publicKeyMultibase.startsWith("z")) {
    throw new Error("Ed25519 multibase public key must start with multibase prefix 'z'.");
  }
  const decoded = decodeBase58Btc(publicKeyMultibase.slice(1));
  if (
    decoded.length !== 2 + ED25519_RAW_PUBLIC_KEY_BYTES ||
    decoded[0] !== ED25519_MULTICODEC_PREFIX[0] ||
    decoded[1] !== ED25519_MULTICODEC_PREFIX[1]
  ) {
    throw new Error("Invalid Ed25519 Multikey multicodec header or byte length.");
  }
  return Buffer.from(decoded.subarray(2));
}

export function extractEd25519PublicMaterial(publicKey: KeyObject): {
  rawPublicKey: Buffer;
  publicKeyMultibase: string;
  publicKeyJwk: Ed25519PublicJwk;
  fingerprint: string;
} {
  if (publicKey.asymmetricKeyType !== "ed25519") {
    throw new Error(`Expected Ed25519 key, got "${publicKey.asymmetricKeyType ?? "unknown"}".`);
  }

  const exported = publicKey.export({ format: "jwk" }) as {
    kty?: string;
    crv?: string;
    x?: string;
  };
  if (exported.kty !== "OKP" || exported.crv !== "Ed25519" || typeof exported.x !== "string") {
    throw new Error("Unable to export Ed25519 public key as OKP JWK.");
  }

  const rawPublicKey = Buffer.from(exported.x, "base64url");
  if (rawPublicKey.length !== ED25519_RAW_PUBLIC_KEY_BYTES) {
    throw new Error("Derived Ed25519 public key must be 32 bytes.");
  }

  const publicKeyMultibase = encodeEd25519PublicKeyMultibase(rawPublicKey);
  const publicKeyJwk: Ed25519PublicJwk = {
    kty: "OKP",
    crv: "Ed25519",
    x: exported.x,
  };
  const fingerprint = createHash("sha256").update(rawPublicKey).digest("hex");

  return { rawPublicKey, publicKeyMultibase, publicKeyJwk, fingerprint };
}

export function publicKeyObjectFromMultibase(publicKeyMultibase: string): KeyObject {
  const raw = decodeEd25519PublicKeyMultibase(publicKeyMultibase);
  return createPublicKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: raw.toString("base64url"),
    },
    format: "jwk",
  });
}

export function publicKeyObjectFromJwk(jwk: Record<string, unknown>): KeyObject {
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") {
    throw new Error("Public key JWK must be an OKP Ed25519 key with 'x' coordinate.");
  }
  const raw = Buffer.from(jwk.x, "base64url");
  if (raw.length !== ED25519_RAW_PUBLIC_KEY_BYTES) {
    throw new Error("Public key JWK 'x' coordinate must decode to 32 bytes.");
  }
  return createPublicKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: jwk.x,
    },
    format: "jwk",
  });
}

export function parseEd25519PrivateKeyFromPem(pem: string): {
  privateKey: KeyObject;
  publicKey: KeyObject;
  pkcs8Pem: string;
} {
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey({ key: pem, format: "pem" });
  } catch {
    throw new Error("Invalid PKCS#8 PEM private key.");
  }

  if (privateKey.type !== "private" || privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("Private key must be an Ed25519 private key.");
  }

  const publicKey = createPublicKey(privateKey);
  const pkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  return { privateKey, publicKey, pkcs8Pem };
}

const ED25519_PKCS8_DER_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export function parseEd25519PrivateKeyFromJwk(jwk: Record<string, unknown>): {
  privateKey: KeyObject;
  publicKey: KeyObject;
  pkcs8Pem: string;
} {
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.d !== "string") {
    throw new Error('BYOK JWK must have kty: "OKP", crv: "Ed25519", and private scalar "d".');
  }

  const dBytes = Buffer.from(jwk.d, "base64url");
  if (dBytes.length !== ED25519_RAW_PUBLIC_KEY_BYTES) {
    dBytes.fill(0);
    throw new Error('BYOK JWK private scalar "d" must decode to 32 bytes.');
  }

  const pkcs8Der = Buffer.concat([ED25519_PKCS8_DER_PREFIX, dBytes]);
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey({
      key: pkcs8Der,
      format: "der",
      type: "pkcs8",
    });
  } catch {
    throw new Error("Invalid Ed25519 JWK private key.");
  } finally {
    dBytes.fill(0);
    pkcs8Der.fill(0);
  }

  if (privateKey.type !== "private" || privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("Private key must be an Ed25519 private key.");
  }

  const publicKey = createPublicKey(privateKey);
  const derivedJwk = publicKey.export({ format: "jwk" }) as { x?: string };
  if (typeof jwk.x === "string" && derivedJwk.x !== jwk.x) {
    throw new Error('BYOK JWK public coordinate "x" does not match private scalar "d".');
  }

  const pkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  return { privateKey, publicKey, pkcs8Pem };
}

/**
 * RFC 8785 JSON Canonicalization Scheme (JCS) serializer for eddsa-jcs-2022 verification.
 */
export function canonicalizeJsonJcs(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("Non-finite numbers cannot be canonicalized in JCS.");
    }
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJsonJcs(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJsonJcs(record[key])}`).join(",")}}`;
  }
  throw new Error(`Unsupported value type in JCS canonicalization: ${typeof value}`);
}
