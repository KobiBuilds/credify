import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import type { SigningKeyAlgorithm } from "@credify/helpers";
import type {
  CredentialSignatureEncoding,
  CredentialSigner,
  SigningKeyMaterial,
} from "./credential-standard-provider.interface.js";

export interface LocalPemCredentialSignerInput {
  keyId: string;
  verificationMethodId: string;
  issuerDid: string;
  algorithm: SigningKeyAlgorithm;
  publicKeyMultibase: string;
  privateKeyPkcs8Pem: string;
}

/**
 * Local in-process CredentialSigner backed by a decrypted PKCS#8 private key.
 * Keeps key material encapsulated inside the signer closure so callers and
 * CredentialStandardProvider implementations never handle raw PEM strings.
 */
export function createLocalPemCredentialSigner(
  input: LocalPemCredentialSignerInput,
): CredentialSigner {
  const privateKeyBuf = Buffer.from(input.privateKeyPkcs8Pem, "utf8");
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey({ key: privateKeyBuf, format: "pem" });
  } finally {
    privateKeyBuf.fill(0);
  }

  if (input.algorithm === "P-256") {
    if (
      privateKey.asymmetricKeyType !== "ec" ||
      privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1"
    ) {
      throw new Error("P-256 CredentialSigner requires an EC P-256 (prime256v1) private key.");
    }
  } else if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("Ed25519 CredentialSigner requires an Ed25519 private key.");
  }

  return {
    keyId: input.keyId,
    verificationMethodId: input.verificationMethodId,
    issuerDid: input.issuerDid,
    algorithm: input.algorithm,
    publicKeyMultibase: input.publicKeyMultibase,
    async sign(
      payload: Uint8Array,
      options?: {
        hashAlgorithm?: "sha256";
        signatureEncoding?: CredentialSignatureEncoding;
      },
    ): Promise<Uint8Array> {
      if (input.algorithm === "Ed25519") {
        return new Uint8Array(sign(null, payload, privateKey));
      }

      const hashAlgorithm = options?.hashAlgorithm ?? "sha256";
      const dsaEncoding = options?.signatureEncoding ?? "ieee-p1363";
      return new Uint8Array(
        sign(hashAlgorithm, payload, {
          key: privateKey,
          dsaEncoding,
        }),
      );
    },
  };
}

export function createLocalPemSigningMaterial(
  input: LocalPemCredentialSignerInput,
): SigningKeyMaterial {
  const signer = createLocalPemCredentialSigner(input);
  return {
    keyId: input.keyId,
    verificationMethodId: input.verificationMethodId,
    issuerDid: input.issuerDid,
    publicKeyMultibase: input.publicKeyMultibase,
    algorithm: input.algorithm,
    signer,
  };
}
