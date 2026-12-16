import { createPublicKey, ECDH, timingSafeEqual, type JsonWebKey } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { calculateJwkThumbprint, type JWK } from "jose";
import type {
  ResolvedVerificationMethod,
  VerificationKeyReference,
} from "../../providers/credentials/credential-standard-provider.interface.js";
import {
  decodeBase58Btc,
  publicKeyObjectFromMultibase,
} from "../../providers/credentials/ed25519-multikey.util.js";
import { DidService, type DidDocument } from "../keys/did.service.js";
import { SsrfSafeHttpClient } from "./ssrf-safe-http.client.js";

const PRIVATE_JWK_FIELDS = ["d", "p", "q", "dp", "dq", "qi", "oth"] as const;
const MIN_RSA_MODULUS_BITS = 2048;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asTrimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function stripFragment(url: string): string {
  const idx = url.indexOf("#");
  return idx >= 0 ? url.slice(0, idx) : url;
}

function extractFragment(url: string): string | null {
  const idx = url.indexOf("#");
  return idx >= 0 && idx + 1 < url.length ? url.slice(idx + 1) : null;
}

const DID_WEB_FORBIDDEN_AUTHORITY_ENCODED_REGEX = /%(?:2f|3f|23|40|5c)/i;
const DID_WEB_HOSTNAME_REGEX =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

function hasForbiddenDidWebChars(value: string, rejectSpace: boolean): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code < 0x20 ||
      code === 0x7f ||
      (rejectSpace && code === 0x20) ||
      code === 0x23 || // '#'
      code === 0x2f || // '/'
      code === 0x3f || // '?'
      code === 0x5c // '\\'
    ) {
      return true;
    }
  }
  return false;
}

function parseValidatedDidWebAuthority(rawSegment: string): {
  authority: string;
  hostOnly: string;
} {
  if (DID_WEB_FORBIDDEN_AUTHORITY_ENCODED_REGEX.test(rawSegment)) {
    throw new Error(`Malformed did:web authority segment "${rawSegment}".`);
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    throw new Error(`Malformed percent-encoding in did:web authority "${rawSegment}".`);
  }

  if (
    decoded.length === 0 ||
    decoded.length > 260 ||
    hasForbiddenDidWebChars(decoded, true) ||
    decoded.includes("@")
  ) {
    throw new Error(`Invalid did:web authority "${decoded}".`);
  }

  let hostOnly = decoded;
  let portPart: string | null = null;

  if (decoded.startsWith("[")) {
    const closeBracket = decoded.indexOf("]");
    if (closeBracket === -1) {
      throw new Error(`Malformed IPv6 did:web authority "${decoded}".`);
    }
    hostOnly = decoded.slice(0, closeBracket + 1);
    const rest = decoded.slice(closeBracket + 1);
    if (rest.length > 0) {
      if (!rest.startsWith(":")) {
        throw new Error(`Malformed IPv6 did:web authority "${decoded}".`);
      }
      portPart = rest.slice(1);
    }
    if (hostOnly.toLowerCase() !== "[::1]") {
      throw new Error(`Unsupported IPv6 literal in did:web authority "${decoded}".`);
    }
  } else {
    const firstColon = decoded.indexOf(":");
    if (firstColon !== -1) {
      if (decoded.indexOf(":", firstColon + 1) !== -1) {
        throw new Error(`Malformed did:web authority "${decoded}".`);
      }
      hostOnly = decoded.slice(0, firstColon);
      portPart = decoded.slice(firstColon + 1);
    }
    if (hostOnly.length === 0 || hostOnly.length > 253 || !DID_WEB_HOSTNAME_REGEX.test(hostOnly)) {
      throw new Error(`Invalid hostname in did:web authority "${decoded}".`);
    }
  }

  if (portPart !== null) {
    if (!/^[1-9][0-9]{0,4}$/.test(portPart)) {
      throw new Error(`Invalid port in did:web authority "${decoded}".`);
    }
    const portNum = Number.parseInt(portPart, 10);
    if (portNum < 1 || portNum > 65_535) {
      throw new Error(`Out-of-range port in did:web authority "${decoded}".`);
    }
  }

  const normalizedHost = hostOnly.toLowerCase();
  const authority = portPart !== null ? `${normalizedHost}:${portPart}` : normalizedHost;
  return { authority, hostOnly: normalizedHost };
}

export function didWebToDocumentUrl(didUri: string, allowHttp = false): string {
  if (!didUri.startsWith("did:web:") || hasForbiddenDidWebChars(didUri, true)) {
    throw new Error(`Unsupported or malformed did:web identifier "${didUri}".`);
  }
  const remainder = didUri.slice("did:web:".length);
  const parts = remainder.split(":");
  if (parts.length === 0 || parts.some((segment) => segment.length === 0)) {
    throw new Error(`Malformed did:web identifier "${didUri}".`);
  }

  const { authority, hostOnly } = parseValidatedDidWebAuthority(parts[0]);
  const isLoopback = hostOnly === "localhost" || hostOnly === "127.0.0.1" || hostOnly === "[::1]";
  const scheme = allowHttp && isLoopback ? "http" : "https";

  let expectedPathname: string;
  if (parts.length === 1) {
    expectedPathname = "/.well-known/did.json";
  } else {
    const encodedSegments: string[] = [];
    for (const rawSeg of parts.slice(1)) {
      let decodedSeg: string;
      try {
        decodedSeg = decodeURIComponent(rawSeg);
      } catch {
        throw new Error(`Malformed percent-encoding in did:web path segment "${rawSeg}".`);
      }
      if (
        decodedSeg.length === 0 ||
        decodedSeg === "." ||
        decodedSeg === ".." ||
        hasForbiddenDidWebChars(decodedSeg, false)
      ) {
        throw new Error(`Invalid did:web path segment "${rawSeg}".`);
      }
      encodedSegments.push(encodeURIComponent(decodedSeg));
    }
    expectedPathname = `/${encodedSegments.join("/")}/did.json`;
  }

  const urlStr = `${scheme}://${authority}${expectedPathname}`;
  const parsed = new URL(urlStr);
  if (
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    parsed.pathname !== expectedPathname
  ) {
    throw new Error(`Normalized did:web URL mismatch for "${didUri}".`);
  }
  return urlStr;
}

function getRsaModulusBitLength(nBase64Url: string): number {
  const buf = Buffer.from(nBase64Url, "base64url");
  let offset = 0;
  while (offset < buf.length && buf[offset] === 0) {
    offset += 1;
  }
  if (offset >= buf.length) {
    return 0;
  }
  const significantBytes = buf.length - offset;
  const firstByte = buf[offset];
  const leadingBits = 8 - Math.clz32(firstByte) + 24;
  return (significantBytes - 1) * 8 + leadingBits;
}

/**
 * Validates that a JWK is strictly a public verification key matching optional `expectedAlg`,
 * rejecting private key parameters, encryption keys (`use === "enc"`), and undersized RSA keys.
 */
export function isSafePublicVerificationJwk(
  jwk: Record<string, unknown>,
  expectedAlg?: "RS256" | "ES256" | "EdDSA",
): boolean {
  for (const field of PRIVATE_JWK_FIELDS) {
    if (field in jwk && jwk[field] !== undefined) {
      return false;
    }
  }

  if (jwk.use !== undefined && jwk.use !== "sig") {
    return false;
  }

  if (expectedAlg && jwk.alg !== undefined && jwk.alg !== expectedAlg) {
    return false;
  }

  if (jwk.key_ops !== undefined) {
    if (!Array.isArray(jwk.key_ops) || !jwk.key_ops.includes("verify")) {
      return false;
    }
  }

  const kty = asTrimmedString(jwk.kty);
  if (kty === "OKP") {
    if (jwk.crv !== "Ed25519" || !asTrimmedString(jwk.x)) {
      return false;
    }
    if (expectedAlg && expectedAlg !== "EdDSA") {
      return false;
    }
  } else if (kty === "EC") {
    if (jwk.crv !== "P-256" || !asTrimmedString(jwk.x) || !asTrimmedString(jwk.y)) {
      return false;
    }
    if (expectedAlg && expectedAlg !== "ES256") {
      return false;
    }
  } else if (kty === "RSA") {
    const n = asTrimmedString(jwk.n);
    const e = asTrimmedString(jwk.e);
    if (!n || !e || getRsaModulusBitLength(n) < MIN_RSA_MODULUS_BITS) {
      return false;
    }
    if (expectedAlg && expectedAlg !== "RS256") {
      return false;
    }
  } else {
    return false;
  }

  try {
    createPublicKey({
      key: jwk as JsonWebKey,
      format: "jwk",
    });
    return true;
  } catch {
    return false;
  }
}

function multibaseToPublicJwk(
  multibase: string,
  expectedAlg?: "RS256" | "ES256" | "EdDSA",
): Record<string, unknown> | null {
  if (!multibase.startsWith("z") || multibase.length < 3) {
    return null;
  }
  try {
    const raw = decodeBase58Btc(multibase.slice(1));
    // Ed25519 multicodec [0xed, 0x01] + 32-byte raw key
    if (raw.length === 34 && raw[0] === 0xed && raw[1] === 0x01) {
      const pubObj = publicKeyObjectFromMultibase(multibase);
      const jwk = pubObj.export({ format: "jwk" }) as Record<string, unknown>;
      return isSafePublicVerificationJwk(jwk, expectedAlg) ? jwk : null;
    }
    // P-256 multicodec [0x80, 0x24] + 33-byte compressed SEC1 point
    if (raw.length === 35 && raw[0] === 0x80 && raw[1] === 0x24) {
      const compressed = raw.subarray(2);
      if (compressed[0] !== 0x02 && compressed[0] !== 0x03) {
        return null;
      }
      const uncompressed = ECDH.convertKey(
        compressed,
        "prime256v1",
        undefined,
        undefined,
        "uncompressed",
      ) as Buffer;
      if (
        !Buffer.isBuffer(uncompressed) ||
        uncompressed.length !== 65 ||
        uncompressed[0] !== 0x04
      ) {
        return null;
      }
      const jwk: Record<string, unknown> = {
        kty: "EC",
        crv: "P-256",
        x: uncompressed.subarray(1, 33).toString("base64url"),
        y: uncompressed.subarray(33, 65).toString("base64url"),
      };
      return isSafePublicVerificationJwk(jwk, expectedAlg) ? jwk : null;
    }
    return null;
  } catch {
    return null;
  }
}

function resolveOfflineDidKey(
  didKeyUri: string,
  verificationMethodId?: string,
  expectedAlg?: "RS256" | "ES256" | "EdDSA",
): ResolvedVerificationMethod | null {
  if (!didKeyUri.startsWith("did:key:z")) {
    return null;
  }
  const multibase = didKeyUri.slice("did:key:".length);
  if (!multibase || multibase.includes("#") || multibase.includes(":")) {
    return null;
  }
  const canonicalVmId = `${didKeyUri}#${multibase}`;
  if (
    verificationMethodId &&
    verificationMethodId !== didKeyUri &&
    verificationMethodId !== canonicalVmId
  ) {
    return null;
  }

  const publicKeyJwk = multibaseToPublicJwk(multibase, expectedAlg);
  if (!publicKeyJwk) {
    return null;
  }

  const isEd25519 = publicKeyJwk.kty === "OKP" && publicKeyJwk.crv === "Ed25519";
  return {
    id: verificationMethodId ?? canonicalVmId,
    controller: didKeyUri,
    ...(isEd25519 ? { publicKeyMultibase: multibase } : {}),
    publicKeyJwk,
    revoked: false,
  };
}

function resolveOfflineDidJwk(
  didJwkUri: string,
  verificationMethodId?: string,
  expectedAlg?: "RS256" | "ES256" | "EdDSA",
): ResolvedVerificationMethod | null {
  if (!didJwkUri.startsWith("did:jwk:")) {
    return null;
  }
  const encoded = didJwkUri.slice("did:jwk:".length);
  if (!encoded || encoded.includes("#") || encoded.includes(":")) {
    return null;
  }
  const canonicalVmId = `${didJwkUri}#0`;
  if (
    verificationMethodId &&
    verificationMethodId !== didJwkUri &&
    verificationMethodId !== canonicalVmId
  ) {
    return null;
  }

  let parsed: Record<string, unknown> | null;
  try {
    parsed = asRecord(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")));
  } catch {
    return null;
  }
  if (!parsed || !isSafePublicVerificationJwk(parsed, expectedAlg)) {
    return null;
  }

  return {
    id: verificationMethodId ?? canonicalVmId,
    controller: didJwkUri,
    publicKeyJwk: parsed,
    revoked: false,
  };
}

function methodToPublicJwk(
  vm: ResolvedVerificationMethod,
  expectedAlg?: "RS256" | "ES256" | "EdDSA",
): Record<string, unknown> | null {
  if (vm.publicKeyJwk) {
    return isSafePublicVerificationJwk(vm.publicKeyJwk, expectedAlg) ? vm.publicKeyJwk : null;
  }
  if (vm.publicKeyMultibase) {
    return multibaseToPublicJwk(vm.publicKeyMultibase, expectedAlg);
  }
  return null;
}

function extractMethodFromObject(
  rec: Record<string, unknown>,
  controller: string,
  fallbackId: string,
  expectedAlg?: "RS256" | "ES256" | "EdDSA",
): ResolvedVerificationMethod | null {
  if (rec.revoked) {
    return {
      id: asTrimmedString(rec.id) ?? fallbackId,
      controller: asTrimmedString(rec.controller) ?? controller,
      revoked: true,
    };
  }

  const multibase = asTrimmedString(rec.publicKeyMultibase);
  if (multibase) {
    const jwk = multibaseToPublicJwk(multibase, expectedAlg);
    if (!jwk) {
      return null;
    }
    const isEd25519 = jwk.kty === "OKP" && jwk.crv === "Ed25519";
    return {
      id: asTrimmedString(rec.id) ?? fallbackId,
      controller,
      ...(isEd25519 ? { publicKeyMultibase: multibase } : {}),
      publicKeyJwk: jwk,
      revoked: false,
    };
  }

  const embeddedJwk = asRecord(rec.publicKeyJwk);
  if (embeddedJwk) {
    if (!isSafePublicVerificationJwk(embeddedJwk, expectedAlg)) {
      return null;
    }
    return {
      id: asTrimmedString(rec.id) ?? fallbackId,
      controller,
      publicKeyJwk: embeddedJwk,
      revoked: false,
    };
  }

  // Bare JWK object itself
  if (typeof rec.kty === "string") {
    if (!isSafePublicVerificationJwk(rec, expectedAlg)) {
      return null;
    }
    const kid = asTrimmedString(rec.kid);
    return {
      id: kid ? `${stripFragment(fallbackId)}#${kid}` : fallbackId,
      controller,
      publicKeyJwk: rec,
      revoked: false,
    };
  }

  return null;
}

function matchesVmIdentifier(
  candidateId: string | null,
  candidateKid: string | null,
  targetVmId: string | undefined,
  baseDocUrl: string,
): boolean {
  if (!targetVmId) {
    return true;
  }
  const targetFrag = extractFragment(targetVmId);
  if (candidateId) {
    if (candidateId === targetVmId) return true;
    if (targetFrag && candidateId === `#${targetFrag}`) return true;
    if (candidateId.startsWith("#") && `${baseDocUrl}${candidateId}` === targetVmId) return true;
  }
  if (candidateKid) {
    if (candidateKid === targetVmId) return true;
    if (targetFrag && candidateKid === targetFrag) return true;
    if (`${baseDocUrl}#${candidateKid}` === targetVmId) return true;
  }
  return false;
}

function collectKeysFromHttpsDocument(
  doc: Record<string, unknown>,
  docUrl: string,
  issuerId: string,
  targetVmId?: string,
  expectedAlg?: "RS256" | "ES256" | "EdDSA",
): { methods: ResolvedVerificationMethod[]; externalUrls: string[] } {
  const methods: ResolvedVerificationMethod[] = [];
  const externalUrls: string[] = [];
  const baseDocUrl = stripFragment(docUrl);

  // 1. Bare JWK
  if (typeof doc.kty === "string") {
    const kid = asTrimmedString(doc.kid);
    if (
      !targetVmId ||
      stripFragment(targetVmId) === baseDocUrl ||
      matchesVmIdentifier(null, kid, targetVmId, baseDocUrl)
    ) {
      const m = extractMethodFromObject(doc, issuerId, targetVmId ?? docUrl, expectedAlg);
      if (m) methods.push(m);
    }
  }

  // 2. JWKS { keys: [...] }
  if (Array.isArray(doc.keys)) {
    const jwkEntries = doc.keys
      .map((k) => asRecord(k))
      .filter((k): k is Record<string, unknown> => Boolean(k));
    for (const entry of jwkEntries) {
      const kid = asTrimmedString(entry.kid);
      const soleKeyFallback =
        jwkEntries.length === 1 &&
        targetVmId &&
        stripFragment(targetVmId) === baseDocUrl &&
        !extractFragment(targetVmId);
      if (
        !targetVmId ||
        soleKeyFallback ||
        matchesVmIdentifier(asTrimmedString(entry.id), kid, targetVmId, baseDocUrl)
      ) {
        const m = extractMethodFromObject(entry, issuerId, targetVmId ?? docUrl, expectedAlg);
        if (m) methods.push(m);
      }
    }
  }

  // 3. Direct Multikey / VerificationMethod object
  if (doc.publicKeyMultibase || doc.publicKeyJwk) {
    const id = asTrimmedString(doc.id);
    if (
      !targetVmId ||
      stripFragment(targetVmId) === baseDocUrl ||
      matchesVmIdentifier(id, null, targetVmId, baseDocUrl)
    ) {
      const m = extractMethodFromObject(doc, issuerId, targetVmId ?? id ?? docUrl, expectedAlg);
      if (m) methods.push(m);
    }
  }

  // 4. Profile / DID-like arrays: verificationMethod, assertionMethod, publicKey
  const containers = [doc.verificationMethod, doc.assertionMethod, doc.publicKey];
  for (const container of containers) {
    const list = Array.isArray(container) ? container : container ? [container] : [];
    for (const item of list) {
      if (typeof item === "string" && item.trim().length > 0) {
        const trimmed = item.trim();
        if (trimmed.startsWith("https://")) {
          externalUrls.push(trimmed);
        }
        continue;
      }
      const rec = asRecord(item);
      if (!rec) continue;
      const id = asTrimmedString(rec.id);
      const kid = asTrimmedString(rec.kid);
      if (
        id &&
        id.startsWith("https://") &&
        !rec.publicKeyMultibase &&
        !rec.publicKeyJwk &&
        typeof rec.kty !== "string"
      ) {
        externalUrls.push(id);
        continue;
      }
      if (!targetVmId || matchesVmIdentifier(id, kid, targetVmId, baseDocUrl)) {
        const m = extractMethodFromObject(rec, issuerId, id ?? targetVmId ?? docUrl, expectedAlg);
        if (m) methods.push(m);
      }
    }
  }

  return { methods, externalUrls };
}

/**
 * Resolves verification keys across `did:web`, `did:key` (`Ed25519` + `P-256`), `did:jwk`, and
 * `https://` Profile / JWK / JWKS / Multikey documents (`OB-30 §8.2.3`, `§8.5`) while strictly
 * enforcing bidirectional issuer↔key trust binding.
 */
@Injectable()
export class VerificationKeyResolverService {
  constructor(
    private readonly didService: DidService,
    private readonly ssrfSafeHttpClient: SsrfSafeHttpClient,
  ) {}

  async resolvePublicKey(
    ref: VerificationKeyReference,
  ): Promise<ResolvedVerificationMethod | null> {
    const issuerId = ref.issuerId?.trim() || null;
    const vmId = ref.verificationMethodId?.trim() || undefined;
    const timeoutMs = ref.timeoutMs ?? 5_000;

    // Inline JWK without kid (OB-30 §8.2.3): strictly fail-closed via RFC 7638 thumbprint equality
    if (!vmId && ref.inlineJwk) {
      if (!issuerId) {
        return null;
      }
      if (!isSafePublicVerificationJwk(ref.inlineJwk, ref.expectedAlg)) {
        return null;
      }
      return this.resolveBoundInlineJwk(issuerId, ref.inlineJwk, ref.expectedAlg, timeoutMs);
    }

    const effectiveIssuer =
      issuerId ?? (vmId && vmId.startsWith("did:") ? stripFragment(vmId) : null);
    if (!effectiveIssuer) {
      return null;
    }

    if (effectiveIssuer.startsWith("did:key:")) {
      return resolveOfflineDidKey(effectiveIssuer, vmId, ref.expectedAlg);
    }

    if (effectiveIssuer.startsWith("did:jwk:")) {
      return resolveOfflineDidJwk(effectiveIssuer, vmId, ref.expectedAlg);
    }

    if (effectiveIssuer.startsWith("did:web:")) {
      if (!vmId) {
        return null;
      }
      return this.resolveDidWebMethod(effectiveIssuer, vmId, ref.expectedAlg, timeoutMs);
    }

    if (effectiveIssuer.startsWith("https://")) {
      return this.resolveHttpsIssuerMethod(effectiveIssuer, vmId, ref.expectedAlg, timeoutMs);
    }

    return null;
  }

  private async resolveBoundInlineJwk(
    issuerId: string,
    inlineJwk: Record<string, unknown>,
    expectedAlg?: "RS256" | "ES256" | "EdDSA",
    timeoutMs = 5_000,
  ): Promise<ResolvedVerificationMethod | null> {
    let inlineThumbprint: string;
    try {
      inlineThumbprint = await calculateJwkThumbprint(inlineJwk as JWK, "sha256");
    } catch {
      return null;
    }
    const inlineDigest = Buffer.from(inlineThumbprint, "utf8");

    const authorizedMethods = await this.listAuthorizedMethodsForIssuer(
      issuerId,
      expectedAlg,
      timeoutMs,
    );
    for (const method of authorizedMethods) {
      if (method.revoked) {
        continue;
      }
      const candidateJwk = methodToPublicJwk(method, expectedAlg);
      if (!candidateJwk) {
        continue;
      }
      try {
        const candidateThumbprint = await calculateJwkThumbprint(candidateJwk as JWK, "sha256");
        const candidateDigest = Buffer.from(candidateThumbprint, "utf8");
        if (
          candidateDigest.length === inlineDigest.length &&
          timingSafeEqual(candidateDigest, inlineDigest)
        ) {
          return {
            id: method.id || `${issuerId}#inline-jwk`,
            controller: issuerId,
            publicKeyJwk: inlineJwk,
            revoked: false,
          };
        }
      } catch {
        continue;
      }
    }

    return null;
  }

  private async listAuthorizedMethodsForIssuer(
    issuerId: string,
    expectedAlg?: "RS256" | "ES256" | "EdDSA",
    timeoutMs = 5_000,
  ): Promise<ResolvedVerificationMethod[]> {
    if (issuerId.startsWith("did:key:")) {
      const m = resolveOfflineDidKey(issuerId, undefined, expectedAlg);
      return m ? [m] : [];
    }
    if (issuerId.startsWith("did:jwk:")) {
      const m = resolveOfflineDidJwk(issuerId, undefined, expectedAlg);
      return m ? [m] : [];
    }
    if (issuerId.startsWith("did:web:")) {
      const doc = await this.fetchDidWebDocument(issuerId, timeoutMs);
      if (!doc) return [];
      const docId = asTrimmedString(doc.id);
      if (!docId || docId !== issuerId) return [];
      const vmList = Array.isArray(doc.verificationMethod) ? doc.verificationMethod : [];
      const assertionList = Array.isArray(doc.assertionMethod) ? doc.assertionMethod : [];
      const authorizedIds = new Set<string>();
      const out: ResolvedVerificationMethod[] = [];

      for (const entry of assertionList) {
        if (typeof entry === "string") {
          authorizedIds.add(entry);
          if (entry.startsWith("#")) {
            authorizedIds.add(`${docId}${entry}`);
          }
        } else {
          const rec = asRecord(entry);
          if (rec) {
            const id = asTrimmedString(rec.id);
            if (id) authorizedIds.add(id);
            const controller = asTrimmedString(rec.controller) ?? docId;
            if (controller === issuerId) {
              const m = extractMethodFromObject(rec, issuerId, id ?? issuerId, expectedAlg);
              if (m && !m.revoked) out.push(m);
            }
          }
        }
      }

      for (const item of vmList) {
        const rec = asRecord(item);
        if (!rec) continue;
        const id = asTrimmedString(rec.id);
        if (!id) continue;
        const fullId = id.startsWith("#") ? `${docId}${id}` : id;
        const fragId = extractFragment(fullId) ? `#${extractFragment(fullId)}` : null;
        const isAuthorized =
          authorizedIds.has(id) ||
          authorizedIds.has(fullId) ||
          (fragId !== null && authorizedIds.has(fragId));
        if (!isAuthorized) continue;
        const controller = asTrimmedString(rec.controller) ?? docId;
        if (controller !== issuerId) continue;
        const m = extractMethodFromObject(rec, issuerId, fullId, expectedAlg);
        if (m && !m.revoked) out.push(m);
      }

      return out;
    }

    if (issuerId.startsWith("https://")) {
      const doc = await this.fetchStrictHttpsJson(issuerId, timeoutMs);
      if (!doc) return [];
      const { methods, externalUrls } = collectKeysFromHttpsDocument(
        doc,
        issuerId,
        issuerId,
        undefined,
        expectedAlg,
      );
      const out = methods.filter((m) => !m.revoked);
      // Bounded lookup of at most 3 issuer-authorized external key URLs
      const uniqueBaseUrls = Array.from(new Set(externalUrls.map((u) => stripFragment(u)))).slice(
        0,
        3,
      );
      for (const url of uniqueBaseUrls) {
        if (url === stripFragment(issuerId)) continue;
        const extDoc = await this.fetchStrictHttpsJson(url, timeoutMs);
        if (!extDoc) continue;
        const ext = collectKeysFromHttpsDocument(extDoc, url, issuerId, undefined, expectedAlg);
        out.push(...ext.methods.filter((m) => !m.revoked));
      }
      return out;
    }

    return [];
  }

  private async resolveDidWebMethod(
    issuerDid: string,
    verificationMethodId: string,
    expectedAlg?: "RS256" | "ES256" | "EdDSA",
    timeoutMs = 5_000,
  ): Promise<ResolvedVerificationMethod | null> {
    const doc = await this.fetchDidWebDocument(issuerDid, timeoutMs);
    if (!doc) {
      return null;
    }

    const docId = asTrimmedString(doc.id);
    if (!docId || docId !== issuerDid) {
      return null;
    }
    const fullTarget = verificationMethodId.startsWith("#")
      ? `${docId}${verificationMethodId}`
      : verificationMethodId;

    const assertionList = Array.isArray(doc.assertionMethod) ? doc.assertionMethod : [];
    const vmList = Array.isArray(doc.verificationMethod) ? doc.verificationMethod : [];

    const matchesId = (candidate: string | null): boolean => {
      if (!candidate) return false;
      const expanded = candidate.startsWith("#") ? `${docId}${candidate}` : candidate;
      return candidate === verificationMethodId || expanded === fullTarget;
    };

    // Check assertionMethod authorization first (string reference or embedded method)
    let embeddedAssertionMethod: Record<string, unknown> | null = null;
    let listedInAssertion = false;
    let explicitlyListedExternalAssertion = false;
    for (const entry of assertionList) {
      if (typeof entry === "string") {
        if (matchesId(entry)) {
          listedInAssertion = true;
          if (entry.startsWith("https://") && entry === verificationMethodId) {
            explicitlyListedExternalAssertion = true;
          }
        }
      } else {
        const rec = asRecord(entry);
        if (rec && matchesId(asTrimmedString(rec.id))) {
          listedInAssertion = true;
          embeddedAssertionMethod = rec;
        }
      }
    }

    const matchedVm =
      embeddedAssertionMethod ??
      vmList
        .map((entry) => asRecord(entry))
        .find((rec) => rec !== null && matchesId(asTrimmedString(rec.id))) ??
      null;

    // External HTTPS key URI explicitly listed in issuer's DID Document assertionMethod
    if (!matchedVm) {
      if (explicitlyListedExternalAssertion && verificationMethodId.startsWith("https://")) {
        const keyDoc = await this.fetchStrictHttpsJson(
          stripFragment(verificationMethodId),
          timeoutMs,
        );
        if (!keyDoc) {
          return null;
        }
        const collected = collectKeysFromHttpsDocument(
          keyDoc,
          stripFragment(verificationMethodId),
          issuerDid,
          verificationMethodId,
          expectedAlg,
        );
        return collected.methods[0] ?? null;
      }
      return null;
    }

    const controller = asTrimmedString(matchedVm.controller) ?? docId;
    if (controller !== issuerDid) {
      return null;
    }

    const isRevoked = Boolean(matchedVm.revoked) || !listedInAssertion;
    if (isRevoked) {
      return {
        id: asTrimmedString(matchedVm.id) ?? fullTarget,
        controller: issuerDid,
        revoked: true,
      };
    }

    const extracted = extractMethodFromObject(matchedVm, issuerDid, fullTarget, expectedAlg);
    return extracted;
  }

  private async resolveHttpsIssuerMethod(
    issuerUrl: string,
    verificationMethodId?: string,
    expectedAlg?: "RS256" | "ES256" | "EdDSA",
    timeoutMs = 5_000,
  ): Promise<ResolvedVerificationMethod | null> {
    const issuerDoc = await this.fetchStrictHttpsJson(issuerUrl, timeoutMs);
    if (!issuerDoc) {
      return null;
    }

    const issuerBase = stripFragment(issuerUrl);
    const { methods, externalUrls } = collectKeysFromHttpsDocument(
      issuerDoc,
      issuerBase,
      issuerUrl,
      verificationMethodId,
      expectedAlg,
    );

    if (methods.length > 0) {
      return methods[0];
    }

    if (!verificationMethodId) {
      return null;
    }

    // Only follow an external HTTPS key URL if explicitly authorized by the issuer Profile document
    if (!verificationMethodId.startsWith("https://")) {
      return null;
    }

    const targetBase = stripFragment(verificationMethodId);
    const isAuthorizedExternal = externalUrls.some((allowed) => {
      if (allowed === verificationMethodId) {
        return true;
      }
      // Allow matching any key fragment inside a bare key-set / JWKS URL only when `allowed` specifies no fragment.
      return !allowed.includes("#") && stripFragment(allowed) === targetBase;
    });
    if (!isAuthorizedExternal) {
      return null;
    }

    const keyDoc = await this.fetchStrictHttpsJson(targetBase, timeoutMs);
    if (!keyDoc) {
      return null;
    }

    const ext = collectKeysFromHttpsDocument(
      keyDoc,
      targetBase,
      issuerUrl,
      verificationMethodId,
      expectedAlg,
    );
    return ext.methods[0] ?? null;
  }

  private async fetchDidWebDocument(
    didUri: string,
    timeoutMs = 5_000,
  ): Promise<DidDocument | Record<string, unknown> | null> {
    const localDoc = await this.didService.resolveLocalDidDocumentByDidUri(didUri);
    if (localDoc) {
      return asTrimmedString(localDoc.id) === didUri ? localDoc : null;
    }

    const allowHttp = this.didService.isHttpDidWebAllowed();
    let docUrl: string;
    try {
      docUrl = didWebToDocumentUrl(didUri, allowHttp);
    } catch {
      return null;
    }

    try {
      const remoteDoc = await this.ssrfSafeHttpClient.fetchJson(docUrl, {
        allowHttp: allowHttp && docUrl.startsWith("http://"),
        allowPrivateIp: false,
        timeoutMs,
      });
      if (!remoteDoc || asTrimmedString(remoteDoc.id) !== didUri) {
        return null;
      }
      return remoteDoc;
    } catch {
      return null;
    }
  }

  private async fetchStrictHttpsJson(
    url: string,
    timeoutMs = 5_000,
  ): Promise<Record<string, unknown> | null> {
    try {
      return await this.ssrfSafeHttpClient.fetchJson(url, {
        allowHttp: false,
        allowPrivateIp: false,
        timeoutMs,
      });
    } catch {
      return null;
    }
  }
}
