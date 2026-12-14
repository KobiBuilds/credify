import { createHash, createPrivateKey, createPublicKey, ECDH, type KeyObject } from "node:crypto";
import type { P256PublicJwk } from "@credify/helpers";
import { decodeBase58Btc, encodeBase58Btc } from "./ed25519-multikey.util.js";

/**
 * Multicodec varint prefix for compressed P-256 public key (0x1200 -> 0x80 0x24).
 */
export const P256_MULTICODEC_PREFIX = Uint8Array.from([0x80, 0x24]);
export const P256_COMPRESSED_PUBLIC_KEY_BYTES = 33;
export const P256_MULTIKEY_HEADER_AND_KEY_BYTES = 35;

function padCoordinate32(buf: Buffer, label: string): Buffer {
  if (buf.length > 32) {
    throw new Error(`P-256 coordinate "${label}" exceeds 32 bytes.`);
  }
  if (buf.length === 32) {
    return buf;
  }
  return Buffer.concat([Buffer.alloc(32 - buf.length, 0), buf]);
}

export function compressP256PublicKey(publicKey: KeyObject): Buffer {
  if (
    publicKey.asymmetricKeyType !== "ec" ||
    publicKey.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new Error(
      `Expected P-256 (prime256v1) EC key, got "${publicKey.asymmetricKeyType ?? "unknown"}" (${publicKey.asymmetricKeyDetails?.namedCurve ?? "unknown"}).`,
    );
  }
  const jwk = publicKey.export({ format: "jwk" }) as {
    kty?: string;
    crv?: string;
    x?: string;
    y?: string;
  };
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
    throw new Error("Unable to export P-256 public key as EC JWK.");
  }
  const x = padCoordinate32(Buffer.from(jwk.x, "base64url"), "x");
  const y = padCoordinate32(Buffer.from(jwk.y, "base64url"), "y");
  const uncompressed = Buffer.concat([Buffer.from([0x04]), x, y]);
  return Buffer.from(
    ECDH.convertKey(uncompressed, "prime256v1", undefined, undefined, "compressed") as Buffer,
  );
}

export function encodeP256PublicKeyMulticodecBytes(publicKey: KeyObject): Uint8Array {
  const compressed = compressP256PublicKey(publicKey);
  if (compressed.length !== P256_COMPRESSED_PUBLIC_KEY_BYTES) {
    throw new Error(`Compressed P-256 public key must be 33 bytes, got ${compressed.length}.`);
  }
  const prefixed = new Uint8Array(P256_MULTIKEY_HEADER_AND_KEY_BYTES);
  prefixed.set(P256_MULTICODEC_PREFIX, 0);
  prefixed.set(compressed, 2);
  return prefixed;
}

export function encodeP256PublicKeyMultibase(compressedPublicKey33: Uint8Array): string {
  if (compressedPublicKey33.length !== P256_COMPRESSED_PUBLIC_KEY_BYTES) {
    throw new Error(
      `Compressed P-256 public key must be ${P256_COMPRESSED_PUBLIC_KEY_BYTES} bytes, got ${compressedPublicKey33.length}.`,
    );
  }
  const prefixed = new Uint8Array(P256_MULTIKEY_HEADER_AND_KEY_BYTES);
  prefixed.set(P256_MULTICODEC_PREFIX, 0);
  prefixed.set(compressedPublicKey33, 2);
  return `z${encodeBase58Btc(prefixed)}`;
}

export function decodeP256PublicKeyMulticodecBytes(bytes35: Uint8Array): KeyObject {
  if (
    bytes35.length !== P256_MULTIKEY_HEADER_AND_KEY_BYTES ||
    bytes35[0] !== P256_MULTICODEC_PREFIX[0] ||
    bytes35[1] !== P256_MULTICODEC_PREFIX[1]
  ) {
    throw new Error("Invalid P-256 Multikey multicodec header or byte length (expected 35 bytes).");
  }
  const compressed = Buffer.from(bytes35.subarray(2));
  if (compressed[0] !== 0x02 && compressed[0] !== 0x03) {
    throw new Error("Invalid compressed P-256 SEC1 point prefix.");
  }
  let uncompressed: Buffer;
  try {
    uncompressed = Buffer.from(
      ECDH.convertKey(compressed, "prime256v1", undefined, undefined, "uncompressed") as Buffer,
    );
  } catch {
    throw new Error("Invalid P-256 curve point in Multikey.");
  }
  if (uncompressed.length !== 65 || uncompressed[0] !== 0x04) {
    throw new Error("Decompressed P-256 public key must be 65 bytes.");
  }
  const x = uncompressed.subarray(1, 33).toString("base64url");
  const y = uncompressed.subarray(33, 65).toString("base64url");
  return createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x,
      y,
    },
    format: "jwk",
  });
}

export function decodeP256PublicKeyMultibase(publicKeyMultibase: string): Buffer {
  if (!publicKeyMultibase.startsWith("z")) {
    throw new Error("P-256 multibase public key must start with multibase prefix 'z'.");
  }
  const decoded = decodeBase58Btc(publicKeyMultibase.slice(1));
  if (
    decoded.length !== P256_MULTIKEY_HEADER_AND_KEY_BYTES ||
    decoded[0] !== P256_MULTICODEC_PREFIX[0] ||
    decoded[1] !== P256_MULTICODEC_PREFIX[1]
  ) {
    throw new Error("Invalid P-256 Multikey multicodec header or byte length.");
  }
  return Buffer.from(decoded.subarray(2));
}

export function p256PublicKeyObjectFromMultibase(publicKeyMultibase: string): KeyObject {
  if (!publicKeyMultibase.startsWith("z")) {
    throw new Error("P-256 multibase public key must start with multibase prefix 'z'.");
  }
  const decoded = decodeBase58Btc(publicKeyMultibase.slice(1));
  return decodeP256PublicKeyMulticodecBytes(decoded);
}

export function p256PublicKeyObjectFromJwk(
  jwk: Record<string, unknown> | P256PublicJwk,
): KeyObject {
  if (
    jwk.kty !== "EC" ||
    jwk.crv !== "P-256" ||
    typeof jwk.x !== "string" ||
    typeof jwk.y !== "string"
  ) {
    throw new Error("Public key JWK must be an EC P-256 key with 'x' and 'y' coordinates.");
  }
  const xBytes = Buffer.from(jwk.x, "base64url");
  const yBytes = Buffer.from(jwk.y, "base64url");
  if (xBytes.length !== 32 || yBytes.length !== 32) {
    throw new Error("P-256 JWK 'x' and 'y' coordinates must each decode to 32 bytes.");
  }
  return createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: jwk.x,
      y: jwk.y,
    },
    format: "jwk",
  });
}

export function extractP256PublicMaterial(publicKey: KeyObject): {
  compressedPublicKey: Buffer;
  publicKeyMultibase: string;
  publicKeyJwk: P256PublicJwk;
  fingerprint: string;
} {
  const compressedPublicKey = compressP256PublicKey(publicKey);
  const exported = publicKey.export({ format: "jwk" }) as {
    kty?: string;
    crv?: string;
    x?: string;
    y?: string;
  };
  if (
    exported.kty !== "EC" ||
    exported.crv !== "P-256" ||
    typeof exported.x !== "string" ||
    typeof exported.y !== "string"
  ) {
    throw new Error("Unable to export P-256 public key as EC JWK.");
  }

  const publicKeyMultibase = encodeP256PublicKeyMultibase(compressedPublicKey);
  const publicKeyJwk: P256PublicJwk = {
    kty: "EC",
    crv: "P-256",
    x: exported.x,
    y: exported.y,
  };
  const fingerprint = createHash("sha256").update(compressedPublicKey).digest("hex");

  return { compressedPublicKey, publicKeyMultibase, publicKeyJwk, fingerprint };
}

export function parseP256PrivateKeyFromPem(pem: string): {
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

  if (
    privateKey.type !== "private" ||
    privateKey.asymmetricKeyType !== "ec" ||
    privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new Error("Private key must be an EC P-256 (prime256v1) private key.");
  }

  const publicKey = createPublicKey(privateKey);
  const pkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  return { privateKey, publicKey, pkcs8Pem };
}

export function parseP256PrivateKeyFromJwk(jwk: Record<string, unknown>): {
  privateKey: KeyObject;
  publicKey: KeyObject;
  pkcs8Pem: string;
} {
  if (
    jwk.kty !== "EC" ||
    jwk.crv !== "P-256" ||
    typeof jwk.d !== "string" ||
    typeof jwk.x !== "string" ||
    typeof jwk.y !== "string"
  ) {
    throw new Error(
      'BYOK P-256 JWK must have kty: "EC", crv: "P-256", public coordinates "x", "y", and private scalar "d".',
    );
  }

  const dBytes = Buffer.from(jwk.d, "base64url");
  const xBytes = Buffer.from(jwk.x, "base64url");
  const yBytes = Buffer.from(jwk.y, "base64url");
  if (dBytes.length !== 32 || xBytes.length !== 32 || yBytes.length !== 32) {
    dBytes.fill(0);
    throw new Error('BYOK P-256 JWK coordinates "x", "y", and scalar "d" must decode to 32 bytes.');
  }

  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: jwk.x,
        y: jwk.y,
        d: jwk.d,
      },
      format: "jwk",
    });
  } catch {
    throw new Error("Invalid EC P-256 JWK private key or off-curve point.");
  } finally {
    dBytes.fill(0);
  }

  if (
    privateKey.type !== "private" ||
    privateKey.asymmetricKeyType !== "ec" ||
    privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new Error("Private key must be an EC P-256 (prime256v1) private key.");
  }

  const publicKey = createPublicKey(privateKey);
  const derivedJwk = publicKey.export({ format: "jwk" }) as { x?: string; y?: string };
  if (derivedJwk.x !== jwk.x || derivedJwk.y !== jwk.y) {
    throw new Error('BYOK P-256 JWK public coordinates "x"/"y" do not match private scalar "d".');
  }

  const pkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  return { privateKey, publicKey, pkcs8Pem };
}
