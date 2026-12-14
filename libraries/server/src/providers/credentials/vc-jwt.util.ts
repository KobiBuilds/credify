import { createPublicKey, type JsonWebKey, type KeyObject } from "node:crypto";
import { compactVerify } from "jose";
import type {
  CredentialVerificationCheck,
  ResolvedVerificationMethod,
  VerificationKeyReference,
} from "./credential-standard-provider.interface.js";
import { extractIssuerDid } from "./data-integrity-eddsa.util.js";
import { publicKeyObjectFromMultibase } from "./ed25519-multikey.util.js";
import { W3C_VC_V1_CONTEXT_URL, W3C_VC_V2_CONTEXT_URL } from "./offline-context-loader.js";

export const MAX_VC_JWT_BYTES = 131_072; // 128 KB

export const ALLOWED_VC_JWT_ALGS = ["RS256", "ES256", "EdDSA"] as const;
export type AllowedVcJwtAlg = (typeof ALLOWED_VC_JWT_ALGS)[number];

const ALLOWED_VC_JWT_ALG_SET = new Set<string>(ALLOWED_VC_JWT_ALGS);
const ALLOWED_VC_JWT_TYP_SET = new Set<string>(["jwt", "vc+jwt", "application/vc+jwt"]);
const COMPACT_JWS_REGEX = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asTrimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function isCompactJws(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || Buffer.byteLength(trimmed, "utf8") > MAX_VC_JWT_BYTES) {
    return false;
  }
  return COMPACT_JWS_REGEX.test(trimmed);
}

export interface ParsedVcJwt {
  compactJws: string;
  alg: AllowedVcJwtAlg;
  typ: string | null;
  kid: string | null;
  inlineJwk: Record<string, unknown> | null;
  rawClaims: Record<string, unknown>;
  normalizedPayload: Record<string, unknown>;
  issuerId: string | null;
}

export type ParseVcJwtResult =
  | { ok: true; parsed: ParsedVcJwt; checks: CredentialVerificationCheck[] }
  | { ok: false; reason: string; checks: CredentialVerificationCheck[] };

function isVcV1Credential(vc: Record<string, unknown>): boolean {
  const rawCtx = vc["@context"];
  const contexts = Array.isArray(rawCtx)
    ? rawCtx.map((c) => String(c))
    : typeof rawCtx === "string"
      ? [rawCtx]
      : [];
  if (contexts.includes(W3C_VC_V2_CONTEXT_URL)) {
    return false;
  }
  if (contexts.includes(W3C_VC_V1_CONTEXT_URL)) {
    return true;
  }
  return typeof vc.issuanceDate === "string" && typeof vc.validFrom !== "string";
}

function unixSecondsToIso(seconds: number): string | null {
  if (!Number.isFinite(seconds)) {
    return null;
  }
  const d = new Date(seconds * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Unwraps an OB 3.0 Compact JWS (`VC-JWT`) and enforces `OB-30 §8.2.3`, `§8.2.4`, `§8.2.4.1`,
 * and `§8.2.6.1` header allowlists, outer/inner claim consistency (`iss`, `jti`, `sub`), and
 * outer claim projection (`jti`, `iss`, `sub`, `nbf`, `exp`) prior to Step 1 schema validation.
 */
export function parseVcJwtUnverified(rawJws: string): ParseVcJwtResult {
  const checks: CredentialVerificationCheck[] = [];
  const compactJws = rawJws.trim();

  if (Buffer.byteLength(compactJws, "utf8") > MAX_VC_JWT_BYTES) {
    const reason = `VC-JWT exceeds maximum allowed size (${MAX_VC_JWT_BYTES} bytes).`;
    checks.push({ name: "jwt_structure", passed: false, detail: reason });
    return { ok: false, reason, checks };
  }

  if (!COMPACT_JWS_REGEX.test(compactJws)) {
    const reason = "Malformed Compact JWS string (expected 3 base64url segments).";
    checks.push({ name: "jwt_structure", passed: false, detail: reason });
    return { ok: false, reason, checks };
  }

  const [headerB64, payloadB64] = compactJws.split(".");
  let headerObj: Record<string, unknown> | null;
  let claimsObj: Record<string, unknown> | null;

  try {
    headerObj = asRecord(JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")));
    claimsObj = asRecord(JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")));
  } catch {
    const reason = "Failed to decode Compact JWS header or payload JSON.";
    checks.push({ name: "jwt_structure", passed: false, detail: reason });
    return { ok: false, reason, checks };
  }

  if (!headerObj || !claimsObj) {
    const reason = "Compact JWS header and payload must both be JSON objects.";
    checks.push({ name: "jwt_structure", passed: false, detail: reason });
    return { ok: false, reason, checks };
  }

  const rawAlg = asTrimmedString(headerObj.alg);
  if (!rawAlg || !ALLOWED_VC_JWT_ALG_SET.has(rawAlg)) {
    const reason = `Unsupported or disallowed JWS alg "${rawAlg ?? "(missing)"}"; allowed algorithms: RS256, ES256, EdDSA.`;
    checks.push({ name: "jwt_header", passed: false, detail: reason });
    return { ok: false, reason, checks };
  }
  const alg = rawAlg as AllowedVcJwtAlg;

  const rawTyp = headerObj.typ;
  let typ: string | null = null;
  if (rawTyp !== undefined) {
    if (typeof rawTyp !== "string" || !ALLOWED_VC_JWT_TYP_SET.has(rawTyp.trim().toLowerCase())) {
      const reason = `Unsupported JWS typ "${String(rawTyp)}"; expected JWT, vc+jwt, or application/vc+jwt.`;
      checks.push({ name: "jwt_header", passed: false, detail: reason });
      return { ok: false, reason, checks };
    }
    typ = rawTyp.trim();
  }

  const kid = asTrimmedString(headerObj.kid);
  const inlineJwk = asRecord(headerObj.jwk);
  if (headerObj.jwk !== undefined && !inlineJwk) {
    const reason = "Malformed JWS header jwk field (must be a JSON object).";
    checks.push({ name: "jwt_header", passed: false, detail: reason });
    return { ok: false, reason, checks };
  }

  // Unwrap legacy `{ vc: { ... } }` envelope vs direct VC 2.0 claims
  let innerVc: Record<string, unknown>;
  if ("vc" in claimsObj && claimsObj.vc !== undefined) {
    const vcRec = asRecord(claimsObj.vc);
    if (!vcRec) {
      const reason = 'VC-JWT "vc" claim must be a JSON object.';
      checks.push({ name: "jwt_claims", passed: false, detail: reason });
      return { ok: false, reason, checks };
    }
    innerVc = structuredClone(vcRec);
  } else {
    innerVc = structuredClone(claimsObj);
  }

  const outerIss = asTrimmedString(claimsObj.iss);
  const outerJti = asTrimmedString(claimsObj.jti);
  const outerSub = asTrimmedString(claimsObj.sub);
  const outerNbf = typeof claimsObj.nbf === "number" ? claimsObj.nbf : null;
  const outerExp = typeof claimsObj.exp === "number" ? claimsObj.exp : null;

  // Enforce outer vs inner claim equality when both are present (OB-30 §8.2.4 / §8.2.4.1 / §8.2.6.1)
  const innerIssuerId = extractIssuerDid(innerVc);
  if (outerIss && innerIssuerId && outerIss !== innerIssuerId) {
    const reason = `VC-JWT outer "iss" ("${outerIss}") does not match credential issuer ("${innerIssuerId}").`;
    checks.push({ name: "jwt_claim_consistency", passed: false, detail: reason });
    return { ok: false, reason, checks };
  }

  const innerId = asTrimmedString(innerVc.id);
  if (outerJti && innerId && outerJti !== innerId) {
    const reason = `VC-JWT outer "jti" ("${outerJti}") does not match credential id ("${innerId}").`;
    checks.push({ name: "jwt_claim_consistency", passed: false, detail: reason });
    return { ok: false, reason, checks };
  }

  const innerSubject = asRecord(innerVc.credentialSubject);
  const innerSubjectId = asTrimmedString(innerSubject?.id);
  if (outerSub && innerSubjectId && outerSub !== innerSubjectId) {
    const reason = `VC-JWT outer "sub" ("${outerSub}") does not match credentialSubject.id ("${innerSubjectId}").`;
    checks.push({ name: "jwt_claim_consistency", passed: false, detail: reason });
    return { ok: false, reason, checks };
  }

  // Project missing outer JWT claims onto normalizedPayload prior to Step 1 schema validation
  if (!innerId && outerJti) {
    innerVc.id = outerJti;
  }
  if (!innerIssuerId && outerIss) {
    const issuerObj = asRecord(innerVc.issuer);
    if (issuerObj) {
      issuerObj.id = outerIss;
    } else if (innerVc.issuer === undefined) {
      innerVc.issuer = outerIss;
    }
  }
  if (!innerSubjectId && outerSub && innerSubject) {
    innerSubject.id = outerSub;
  }

  const isV1 = isVcV1Credential(innerVc);
  if (outerNbf !== null) {
    const nbfIso = unixSecondsToIso(outerNbf);
    if (nbfIso) {
      if (isV1 && !asTrimmedString(innerVc.issuanceDate)) {
        innerVc.issuanceDate = nbfIso;
      } else if (!isV1 && !asTrimmedString(innerVc.validFrom)) {
        innerVc.validFrom = nbfIso;
      }
    }
  }
  if (outerExp !== null) {
    const expIso = unixSecondsToIso(outerExp);
    if (expIso) {
      if (isV1 && !asTrimmedString(innerVc.expirationDate)) {
        innerVc.expirationDate = expIso;
      } else if (!isV1 && !asTrimmedString(innerVc.validUntil)) {
        innerVc.validUntil = expIso;
      }
    }
  }

  checks.push({
    name: "jwt_structure",
    passed: true,
    detail: `Parsed VC-JWT Compact JWS (alg=${alg}${typ ? `, typ=${typ}` : ""}).`,
  });

  return {
    ok: true,
    parsed: {
      compactJws,
      alg,
      typ,
      kid,
      inlineJwk,
      rawClaims: claimsObj,
      normalizedPayload: innerVc,
      issuerId: extractIssuerDid(innerVc) ?? outerIss,
    },
    checks,
  };
}

function keyObjectFromResolvedMethod(vm: ResolvedVerificationMethod): KeyObject {
  if (vm.publicKeyJwk) {
    return createPublicKey({
      key: vm.publicKeyJwk as JsonWebKey,
      format: "jwk",
    });
  }
  if (vm.publicKeyMultibase) {
    return publicKeyObjectFromMultibase(vm.publicKeyMultibase);
  }
  throw new Error("Verification method does not expose publicKeyJwk or publicKeyMultibase.");
}

export interface VerifyVcJwtOutput {
  signatureValid: boolean;
  cryptosuite: string | null;
  issuerDid: string | null;
  verificationMethodId: string | null;
  normalizedPayload: Record<string, unknown> | null;
  keyResolutionFailed: boolean;
  checks: CredentialVerificationCheck[];
}

export async function verifyVcJwt(input: {
  compactJws: string;
  resolvePublicKey: (
    keyRef: VerificationKeyReference,
  ) => Promise<ResolvedVerificationMethod | null>;
}): Promise<VerifyVcJwtOutput> {
  const parsedRes = parseVcJwtUnverified(input.compactJws);
  if (!parsedRes.ok) {
    return {
      signatureValid: false,
      cryptosuite: null,
      issuerDid: null,
      verificationMethodId: null,
      normalizedPayload: null,
      keyResolutionFailed: false,
      checks: parsedRes.checks,
    };
  }

  const { parsed, checks } = parsedRes;
  if (!parsed.kid && !parsed.inlineJwk) {
    checks.push({
      name: "jwt_key_reference",
      passed: false,
      detail: "VC-JWT header must provide either kid or an issuer-bound inline public jwk.",
    });
    return {
      signatureValid: false,
      cryptosuite: parsed.alg,
      issuerDid: parsed.issuerId,
      verificationMethodId: null,
      normalizedPayload: parsed.normalizedPayload,
      keyResolutionFailed: true,
      checks,
    };
  }

  const vm = await input.resolvePublicKey({
    ...(parsed.kid ? { verificationMethodId: parsed.kid } : {}),
    issuerId: parsed.issuerId,
    ...(parsed.inlineJwk ? { inlineJwk: parsed.inlineJwk } : {}),
    expectedAlg: parsed.alg,
  });

  if (!vm) {
    checks.push({
      name: "verification_method",
      passed: false,
      detail: `Unable to resolve an issuer-authorized ${parsed.alg} public key for "${parsed.kid ?? parsed.issuerId ?? "(missing)"}".`,
    });
    return {
      signatureValid: false,
      cryptosuite: parsed.alg,
      issuerDid: parsed.issuerId,
      verificationMethodId: parsed.kid,
      normalizedPayload: parsed.normalizedPayload,
      keyResolutionFailed: true,
      checks,
    };
  }

  if (parsed.issuerId && vm.controller !== parsed.issuerId) {
    checks.push({
      name: "verification_method_controller",
      passed: false,
      detail: `Verification key controller "${vm.controller}" does not match issuer "${parsed.issuerId}".`,
    });
    return {
      signatureValid: false,
      cryptosuite: parsed.alg,
      issuerDid: parsed.issuerId,
      verificationMethodId: vm.id,
      normalizedPayload: parsed.normalizedPayload,
      keyResolutionFailed: true,
      checks,
    };
  }

  if (vm.revoked) {
    checks.push({
      name: "verification_method_status",
      passed: false,
      detail: `Signing key "${vm.id}" has been revoked.`,
    });
    return {
      signatureValid: false,
      cryptosuite: parsed.alg,
      issuerDid: parsed.issuerId,
      verificationMethodId: vm.id,
      normalizedPayload: parsed.normalizedPayload,
      keyResolutionFailed: true,
      checks,
    };
  }

  checks.push({
    name: "verification_method",
    passed: true,
    detail: `Resolved issuer-authorized ${parsed.alg} verification key "${vm.id}".`,
  });

  let publicKey: KeyObject;
  try {
    publicKey = keyObjectFromResolvedMethod(vm);
  } catch (err) {
    checks.push({
      name: "public_key_decode",
      passed: false,
      detail: err instanceof Error ? err.message : "Failed to decode verification key.",
    });
    return {
      signatureValid: false,
      cryptosuite: parsed.alg,
      issuerDid: parsed.issuerId,
      verificationMethodId: vm.id,
      normalizedPayload: parsed.normalizedPayload,
      keyResolutionFailed: true,
      checks,
    };
  }

  try {
    await compactVerify(parsed.compactJws, publicKey, {
      algorithms: [parsed.alg],
    });
    checks.push({
      name: "proof_signature",
      passed: true,
      detail: `VC-JWT cryptographic signature verified (${parsed.alg}).`,
    });
    return {
      signatureValid: true,
      cryptosuite: parsed.alg,
      issuerDid: parsed.issuerId,
      verificationMethodId: vm.id,
      normalizedPayload: parsed.normalizedPayload,
      keyResolutionFailed: false,
      checks,
    };
  } catch {
    checks.push({
      name: "proof_signature",
      passed: false,
      detail: `VC-JWT cryptographic signature verification failed (${parsed.alg}).`,
    });
    return {
      signatureValid: false,
      cryptosuite: parsed.alg,
      issuerDid: parsed.issuerId,
      verificationMethodId: vm.id,
      normalizedPayload: parsed.normalizedPayload,
      keyResolutionFailed: false,
      checks,
    };
  }
}
