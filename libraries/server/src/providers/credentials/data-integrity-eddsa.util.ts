import { createHash, createPrivateKey, sign, verify, type KeyObject } from "node:crypto";
import jsonld from "jsonld";
import * as rdfCanonize from "rdf-canonize";
import {
  canonicalizeJsonJcs,
  decodeBase58Btc,
  encodeBase58Btc,
  publicKeyObjectFromJwk,
  publicKeyObjectFromMultibase,
} from "./ed25519-multikey.util.js";
import { offlineDocumentLoader } from "./offline-context-loader.js";
import type { ResolvedVerificationMethod } from "./credential-standard-provider.interface.js";

export interface DataIntegrityProofObject {
  type: "DataIntegrityProof";
  cryptosuite: "eddsa-rdfc-2022" | "eddsa-jcs-2022";
  created: string;
  verificationMethod: string;
  proofPurpose: "assertionMethod";
  proofValue: string;
  [key: string]: unknown;
}

interface JsonLdModuleShape {
  toRDF: (
    doc: Record<string, unknown>,
    options: {
      documentLoader: typeof offlineDocumentLoader;
      format?: string;
      safe?: boolean;
    },
  ) => Promise<unknown>;
}

interface RdfCanonizeModuleShape {
  canonize: (
    dataset: unknown,
    options: {
      algorithm: "RDFC-1.0" | "URDNA2015";
      inputFormat?: string;
      format?: string;
    },
  ) => Promise<string>;
}

const jsonldRuntime = jsonld as unknown as JsonLdModuleShape;
const rdfCanonizeRuntime = ("default" in rdfCanonize && rdfCanonize.default
  ? rdfCanonize.default
  : rdfCanonize) as unknown as RdfCanonizeModuleShape;

async function canonizeRdfc10(document: Record<string, unknown>): Promise<string> {
  const nquads = (await jsonldRuntime.toRDF(document, {
    documentLoader: offlineDocumentLoader,
    format: "application/n-quads",
    safe: true,
  })) as string;

  return rdfCanonizeRuntime.canonize(nquads, {
    algorithm: "RDFC-1.0",
    inputFormat: "application/n-quads",
    format: "application/n-quads",
  });
}

function sha256(input: string | Uint8Array): Buffer {
  return createHash("sha256").update(input).digest();
}

function formatCreatedTimestamp(created?: Date | string): string {
  if (typeof created === "string") {
    return created;
  }
  return (created ?? new Date()).toISOString();
}

export async function signDocumentEddsaRdfc2022(input: {
  document: Record<string, unknown>;
  verificationMethodId: string;
  privateKeyPkcs8Pem: string;
  created?: Date | string;
}): Promise<{
  signedDocument: Record<string, unknown>;
  proof: DataIntegrityProofObject;
}> {
  const createdIso = formatCreatedTimestamp(input.created);
  const unsecuredDocument: Record<string, unknown> = { ...input.document };
  delete unsecuredDocument.proof;

  const proofOptions: Record<string, unknown> = {
    "@context": unsecuredDocument["@context"],
    type: "DataIntegrityProof",
    cryptosuite: "eddsa-rdfc-2022",
    created: createdIso,
    verificationMethod: input.verificationMethodId,
    proofPurpose: "assertionMethod",
  };

  const [canonicalProofOptions, canonicalDocument] = await Promise.all([
    canonizeRdfc10(proofOptions),
    canonizeRdfc10(unsecuredDocument),
  ]);

  const hashPayload = Buffer.concat([sha256(canonicalProofOptions), sha256(canonicalDocument)]);

  const privateKeyBuf = Buffer.from(input.privateKeyPkcs8Pem, "utf8");
  let signatureBytes: Buffer;
  try {
    const privateKey: KeyObject = createPrivateKey({
      key: privateKeyBuf,
      format: "pem",
    });
    signatureBytes = sign(null, hashPayload, privateKey);
  } finally {
    privateKeyBuf.fill(0);
  }

  const proof: DataIntegrityProofObject = {
    type: "DataIntegrityProof",
    cryptosuite: "eddsa-rdfc-2022",
    created: createdIso,
    verificationMethod: input.verificationMethodId,
    proofPurpose: "assertionMethod",
    proofValue: `z${encodeBase58Btc(signatureBytes)}`,
  };

  return {
    signedDocument: {
      ...unsecuredDocument,
      proof,
    },
    proof,
  };
}

export async function signDocumentEddsaJcs2022(input: {
  document: Record<string, unknown>;
  verificationMethodId: string;
  privateKeyPkcs8Pem: string;
  created?: Date | string;
}): Promise<{
  signedDocument: Record<string, unknown>;
  proof: DataIntegrityProofObject;
}> {
  const createdIso = formatCreatedTimestamp(input.created);
  const unsecuredDocument: Record<string, unknown> = { ...input.document };
  delete unsecuredDocument.proof;

  const proofOptions: Record<string, unknown> = {
    "@context": unsecuredDocument["@context"],
    type: "DataIntegrityProof",
    cryptosuite: "eddsa-jcs-2022",
    created: createdIso,
    verificationMethod: input.verificationMethodId,
    proofPurpose: "assertionMethod",
  };

  const canonicalProofOptions = canonicalizeJsonJcs(proofOptions);
  const canonicalDocument = canonicalizeJsonJcs(unsecuredDocument);
  const hashPayload = Buffer.concat([sha256(canonicalProofOptions), sha256(canonicalDocument)]);

  const privateKeyBuf = Buffer.from(input.privateKeyPkcs8Pem, "utf8");
  let signatureBytes: Buffer;
  try {
    const privateKey: KeyObject = createPrivateKey({
      key: privateKeyBuf,
      format: "pem",
    });
    signatureBytes = sign(null, hashPayload, privateKey);
  } finally {
    privateKeyBuf.fill(0);
  }

  const proof: DataIntegrityProofObject = {
    type: "DataIntegrityProof",
    cryptosuite: "eddsa-jcs-2022",
    created: createdIso,
    verificationMethod: input.verificationMethodId,
    proofPurpose: "assertionMethod",
    proofValue: `z${encodeBase58Btc(signatureBytes)}`,
  };

  return {
    signedDocument: {
      ...unsecuredDocument,
      proof,
    },
    proof,
  };
}

export function extractIssuerDid(payload: Record<string, unknown>): string | null {
  const issuer = payload.issuer;
  if (typeof issuer === "string" && issuer.trim().length > 0) {
    return issuer.trim();
  }
  if (typeof issuer === "object" && issuer !== null && !Array.isArray(issuer)) {
    const id = (issuer as Record<string, unknown>).id;
    if (typeof id === "string" && id.trim().length > 0) {
      return id.trim();
    }
  }
  return null;
}

function extractSupportedProof(payload: Record<string, unknown>): Record<string, unknown> | null {
  const rawProof = payload.proof;
  const candidates = Array.isArray(rawProof) ? rawProof : rawProof ? [rawProof] : [];
  for (const item of candidates) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      continue;
    }
    const candidate = item as Record<string, unknown>;
    if (
      candidate.type === "DataIntegrityProof" &&
      (candidate.cryptosuite === "eddsa-rdfc-2022" || candidate.cryptosuite === "eddsa-jcs-2022")
    ) {
      return candidate;
    }
  }
  return null;
}

export async function verifyDocumentDataIntegrityEddsa(input: {
  payload: Record<string, unknown>;
  resolveVerificationMethod: (
    verificationMethodId: string,
  ) => Promise<ResolvedVerificationMethod | null>;
}): Promise<{
  signatureValid: boolean;
  cryptosuite: string | null;
  issuerDid: string | null;
  verificationMethodId: string | null;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}> {
  const checks: Array<{ name: string; passed: boolean; detail: string }> = [];
  const issuerDid = extractIssuerDid(input.payload);

  if (!issuerDid) {
    checks.push({
      name: "issuer_did",
      passed: false,
      detail: "Credential payload is missing an issuer DID.",
    });
    return {
      signatureValid: false,
      cryptosuite: null,
      issuerDid: null,
      verificationMethodId: null,
      checks,
    };
  }

  const proof = extractSupportedProof(input.payload);
  if (!proof) {
    checks.push({
      name: "proof_presence",
      passed: false,
      detail:
        'Credential payload is missing a supported DataIntegrityProof ("eddsa-rdfc-2022" or "eddsa-jcs-2022").',
    });
    return {
      signatureValid: false,
      cryptosuite: null,
      issuerDid,
      verificationMethodId: null,
      checks,
    };
  }

  const cryptosuite = String(proof.cryptosuite);
  const verificationMethodId =
    typeof proof.verificationMethod === "string" ? proof.verificationMethod.trim() : null;
  const proofValue = typeof proof.proofValue === "string" ? proof.proofValue.trim() : null;
  const proofPurpose = typeof proof.proofPurpose === "string" ? proof.proofPurpose : null;

  if (!verificationMethodId || !proofValue || !proofValue.startsWith("z")) {
    checks.push({
      name: "proof_structure",
      passed: false,
      detail: "DataIntegrityProof requires verificationMethod and base58btc multibase proofValue.",
    });
    return {
      signatureValid: false,
      cryptosuite,
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  if (proofPurpose !== "assertionMethod") {
    checks.push({
      name: "proof_purpose",
      passed: false,
      detail: `Unsupported proofPurpose "${proofPurpose ?? "(missing)"}"; expected "assertionMethod".`,
    });
    return {
      signatureValid: false,
      cryptosuite,
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  checks.push({
    name: "proof_structure",
    passed: true,
    detail: `Found DataIntegrityProof (${cryptosuite}) with proofPurpose="assertionMethod".`,
  });

  const vm = await input.resolveVerificationMethod(verificationMethodId);
  if (!vm) {
    checks.push({
      name: "verification_method",
      passed: false,
      detail: `Verification method "${verificationMethodId}" could not be resolved from issuer DID document.`,
    });
    return {
      signatureValid: false,
      cryptosuite,
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  if (vm.controller !== issuerDid) {
    checks.push({
      name: "verification_method_controller",
      passed: false,
      detail: `Verification method controller "${vm.controller}" does not match issuer DID "${issuerDid}".`,
    });
    return {
      signatureValid: false,
      cryptosuite,
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  if (vm.revoked) {
    checks.push({
      name: "verification_method_status",
      passed: false,
      detail: `Signing key "${verificationMethodId}" has been revoked.`,
    });
    return {
      signatureValid: false,
      cryptosuite,
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  checks.push({
    name: "verification_method",
    passed: true,
    detail: `Resolved active/historical verification method "${verificationMethodId}" controlled by "${issuerDid}".`,
  });

  let publicKey: KeyObject;
  try {
    if (vm.publicKeyMultibase) {
      publicKey = publicKeyObjectFromMultibase(vm.publicKeyMultibase);
    } else if (vm.publicKeyJwk) {
      publicKey = publicKeyObjectFromJwk(vm.publicKeyJwk);
    } else {
      throw new Error("Verification method does not expose publicKeyMultibase or publicKeyJwk.");
    }
  } catch (err) {
    checks.push({
      name: "public_key_decode",
      passed: false,
      detail: err instanceof Error ? err.message : "Failed to decode verification method key.",
    });
    return {
      signatureValid: false,
      cryptosuite,
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  let signatureBytes: Buffer;
  try {
    signatureBytes = decodeBase58Btc(proofValue.slice(1));
  } catch (err) {
    checks.push({
      name: "proof_signature",
      passed: false,
      detail: err instanceof Error ? err.message : "Invalid base58btc proofValue.",
    });
    return {
      signatureValid: false,
      cryptosuite,
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  const unsecuredDocument: Record<string, unknown> = { ...input.payload };
  delete unsecuredDocument.proof;

  const proofOptions: Record<string, unknown> = { ...proof };
  delete proofOptions.proofValue;
  if (!("@context" in proofOptions) && unsecuredDocument["@context"] !== undefined) {
    proofOptions["@context"] = unsecuredDocument["@context"];
  }

  let hashPayload: Buffer;
  try {
    if (cryptosuite === "eddsa-rdfc-2022") {
      const [canonicalProofOptions, canonicalDocument] = await Promise.all([
        canonizeRdfc10(proofOptions),
        canonizeRdfc10(unsecuredDocument),
      ]);
      hashPayload = Buffer.concat([sha256(canonicalProofOptions), sha256(canonicalDocument)]);
    } else {
      const canonicalProofOptions = canonicalizeJsonJcs(proofOptions);
      const canonicalDocument = canonicalizeJsonJcs(unsecuredDocument);
      hashPayload = Buffer.concat([sha256(canonicalProofOptions), sha256(canonicalDocument)]);
    }
  } catch (err) {
    checks.push({
      name: "canonicalization",
      passed: false,
      detail: err instanceof Error ? err.message : "Failed to canonicalize credential.",
    });
    return {
      signatureValid: false,
      cryptosuite,
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  const valid = verify(null, hashPayload, publicKey, signatureBytes);
  checks.push({
    name: "proof_signature",
    passed: valid,
    detail: valid
      ? `Cryptographic signature verified (${cryptosuite}).`
      : `Cryptographic signature verification failed (${cryptosuite}).`,
  });

  return {
    signatureValid: valid,
    cryptosuite,
    issuerDid,
    verificationMethodId,
    checks,
  };
}
