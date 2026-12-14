import {
  createHash,
  createHmac,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { decode as cborDecode, encode as cborEncode } from "cborg";
import jsonld from "jsonld";
import * as rdfCanonize from "rdf-canonize";
import type { ResolvedVerificationMethod } from "./credential-standard-provider.interface.js";
import { decodeBase58Btc } from "./ed25519-multikey.util.js";
import { extractIssuerDid } from "./data-integrity-eddsa.util.js";
import { offlineDocumentLoader, type RemoteJsonLdDocument } from "./offline-context-loader.js";
import {
  decodeP256PublicKeyMulticodecBytes,
  encodeP256PublicKeyMulticodecBytes,
  p256PublicKeyObjectFromJwk,
  p256PublicKeyObjectFromMultibase,
} from "./p256-multikey.util.js";

export type JsonLdDocumentLoader = (url: string) => Promise<RemoteJsonLdDocument>;

export const ECDSA_SD_BASE_PROOF_HEADER = Uint8Array.from([0xd9, 0x5d, 0x00]);
export const ECDSA_SD_DERIVED_PROOF_HEADER = Uint8Array.from([0xd9, 0x5d, 0x01]);
export const MAX_ECDSA_SD_PROOF_BYTES = 64 * 1024;
export const MAX_ECDSA_SD_SIGNATURES = 256;
export const MAX_ECDSA_SD_SELECTIVE_POINTERS = 50;

export const CORE_ECDSA_SD_MANDATORY_POINTERS: readonly string[] = [
  "/id",
  "/type",
  "/issuer",
  "/validFrom",
  "/credentialStatus",
  "/credentialSchema",
  "/credentialSubject/type",
  "/credentialSubject/achievement/id",
  "/credentialSubject/achievement/type",
  "/credentialSubject/achievement/name",
];

const FORBIDDEN_POINTER_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "proof",
  "@context",
]);

const RFC6901_POINTER_REGEX = /^(\/([^/~]|~0|~1)*)+$/;
const ARRAY_INDEX_REGEX = /^(0|[1-9][0-9]*)$/;
const SKOLEM_PREFIX = "urn:bnid:";

export class SelectiveDisclosurePointerError extends Error {
  readonly code = "PROOF_GENERATION_ERROR" as const;

  constructor(message: string) {
    super(message);
    this.name = "SelectiveDisclosurePointerError";
  }
}

export interface EcdsaDataIntegrityProofObject {
  type: "DataIntegrityProof";
  cryptosuite: "ecdsa-sd-2023" | "ecdsa-rdfc-2019";
  created?: string;
  verificationMethod: string;
  proofPurpose: "assertionMethod";
  proofValue: string;
  [key: string]: unknown;
}

export interface SelectiveDisclosureVerificationMeta {
  isBaseProof: boolean;
  isDerivedProof: boolean;
  mandatoryPointersCount?: number;
  revealedStatementCount?: number;
}

interface JsonLdModuleShape {
  expand: (
    doc: unknown,
    options: {
      documentLoader: JsonLdDocumentLoader;
      safe?: boolean;
    },
  ) => Promise<unknown[]>;
  compact: (
    doc: unknown,
    context: unknown,
    options: {
      documentLoader: JsonLdDocumentLoader;
      safe?: boolean;
    },
  ) => Promise<Record<string, unknown>>;
  toRDF: (
    doc: unknown,
    options: {
      documentLoader: JsonLdDocumentLoader;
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
      canonicalIdMap?: Map<string, string>;
    },
  ) => Promise<string>;
}

const jsonldRuntime = jsonld as unknown as JsonLdModuleShape;
const rdfCanonizeRuntime = ("default" in rdfCanonize && rdfCanonize.default
  ? rdfCanonize.default
  : rdfCanonize) as unknown as RdfCanonizeModuleShape;

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function sha256(input: string | Uint8Array): Buffer {
  return createHash("sha256").update(input).digest();
}

function compareCodePointOrder(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function splitNQuads(nquadsText: string): string[] {
  if (!nquadsText) {
    return [];
  }
  const lines = nquadsText.split("\n");
  const out: string[] = [];
  for (const line of lines) {
    if (line.length > 0) {
      out.push(`${line}\n`);
    }
  }
  return out;
}

function formatCreatedTimestamp(created?: Date | string): string {
  if (typeof created === "string") {
    return created;
  }
  return (created ?? new Date()).toISOString();
}

export function validateJsonPointerSyntax(pointer: string): string[] {
  if (typeof pointer !== "string" || !RFC6901_POINTER_REGEX.test(pointer)) {
    throw new SelectiveDisclosurePointerError(
      `Invalid RFC 6901 JSON Pointer "${String(pointer)}". Must start with "/" and use valid escape sequences.`,
    );
  }
  const rawSegments = pointer.slice(1).split("/");
  const segments = rawSegments.map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (
      FORBIDDEN_POINTER_SEGMENTS.has(seg) ||
      (i === 0 && (seg === "proof" || seg === "@context"))
    ) {
      throw new SelectiveDisclosurePointerError(
        `Forbidden JSON Pointer segment "${seg}" in pointer "${pointer}".`,
      );
    }
  }
  return segments;
}

export function escapeJsonPointerSegment(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

function resolvePointerTarget(
  document: Record<string, unknown>,
  segments: string[],
  allowCompactedSingletonArray = false,
): { exists: boolean; value: unknown } {
  let cursor: unknown = document;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (Array.isArray(cursor)) {
      if (!ARRAY_INDEX_REGEX.test(segment)) {
        return { exists: false, value: undefined };
      }
      const idx = Number(segment);
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= cursor.length) {
        return { exists: false, value: undefined };
      }
      cursor = cursor[idx];
      continue;
    }
    const obj = asPlainObject(cursor);
    if (obj && Object.hasOwn(obj, segment)) {
      cursor = obj[segment];
      continue;
    }
    // `jsonld.compact` collapses single-element arrays into a bare value unless `@container: "@set"`.
    // When traversing `skolemizedCompact` after strict validation against `unsecuredDocument`,
    // index "0" refers to that single collapsed element.
    if (allowCompactedSingletonArray && i > 0 && segment === "0" && cursor !== undefined) {
      continue;
    }
    return { exists: false, value: undefined };
  }
  return { exists: true, value: cursor };
}

function copyNodeIdentityAndType(
  source: Record<string, unknown>,
  target: Record<string, unknown>,
): void {
  if (
    Object.hasOwn(source, "id") &&
    typeof source.id === "string" &&
    !Object.hasOwn(target, "id")
  ) {
    target.id = source.id;
  }
  if (
    Object.hasOwn(source, "@id") &&
    typeof source["@id"] === "string" &&
    !Object.hasOwn(target, "@id")
  ) {
    target["@id"] = source["@id"];
  }
  if (Object.hasOwn(source, "type") && !Object.hasOwn(target, "type")) {
    target.type = structuredClone(source.type);
  }
  if (Object.hasOwn(source, "@type") && !Object.hasOwn(target, "@type")) {
    target["@type"] = structuredClone(source["@type"]);
  }
}

function compactSparseArrays(value: unknown): unknown {
  if (Array.isArray(value)) {
    const compacted: unknown[] = [];
    for (let i = 0; i < value.length; i += 1) {
      if (i in value && value[i] !== undefined) {
        compacted.push(compactSparseArrays(value[i]));
      }
    }
    return compacted;
  }
  const obj = asPlainObject(value);
  if (!obj) {
    return value;
  }
  for (const key of Object.keys(obj)) {
    obj[key] = compactSparseArrays(obj[key]);
  }
  return obj;
}

/**
 * W3C Data Integrity ECDSA v1.0 §3.4.12 (`selectPaths` / `selectJsonLd`)
 * with strict prototype-pollution & forbidden-segment guardrails.
 */
export function selectPaths(
  document: Record<string, unknown>,
  pointers: string[],
  options?: { ignoreMissing?: boolean; allowCompactedSingletonArray?: boolean },
): Record<string, unknown> | null {
  if (pointers.length === 0) {
    return null;
  }

  const allowSingleton = options?.allowCompactedSingletonArray === true;
  const selectionDocument: Record<string, unknown> = {};
  if (Object.hasOwn(document, "@context")) {
    selectionDocument["@context"] = structuredClone(document["@context"]);
  }

  let matchedAny = false;

  for (const pointer of pointers) {
    const segments = validateJsonPointerSyntax(pointer);
    const check = resolvePointerTarget(document, segments, allowSingleton);
    if (!check.exists) {
      if (options?.ignoreMissing) {
        continue;
      }
      throw new SelectiveDisclosurePointerError(
        `JSON Pointer "${pointer}" does not match any value in the credential document.`,
      );
    }

    matchedAny = true;
    copyNodeIdentityAndType(document, selectionDocument);

    let sourceCursor: unknown = document;
    let targetCursor: unknown = selectionDocument;

    for (let i = 0; i < segments.length; i += 1) {
      const segment = segments[i];

      if (Array.isArray(sourceCursor)) {
        const idx = Number(segment);
        const targetArr = targetCursor as unknown[];
        const nextSource = sourceCursor[idx];

        const nextSourceObj = asPlainObject(nextSource);
        if (
          allowSingleton &&
          !Array.isArray(nextSource) &&
          i + 1 < segments.length &&
          segments[i + 1] === "0" &&
          !(nextSourceObj && Object.hasOwn(nextSourceObj, "0"))
        ) {
          i += 1;
        }
        const isLast = i === segments.length - 1;

        if (isLast) {
          targetArr[idx] = structuredClone(nextSource);
        } else if (Array.isArray(nextSource)) {
          if (!Array.isArray(targetArr[idx])) {
            targetArr[idx] = [];
          }
          sourceCursor = nextSource;
          targetCursor = targetArr[idx];
        } else {
          if (!nextSourceObj) {
            throw new SelectiveDisclosurePointerError(
              `JSON Pointer "${pointer}" traverses a non-container value at segment "${segment}".`,
            );
          }
          if (!asPlainObject(targetArr[idx])) {
            targetArr[idx] = {};
          }
          copyNodeIdentityAndType(nextSourceObj, targetArr[idx] as Record<string, unknown>);
          sourceCursor = nextSourceObj;
          targetCursor = targetArr[idx];
        }
        continue;
      }

      const sourceObj = asPlainObject(sourceCursor);
      const targetObj = asPlainObject(targetCursor);
      if (!sourceObj || !targetObj) {
        throw new SelectiveDisclosurePointerError(
          `JSON Pointer "${pointer}" traverses a non-object value at segment "${segment}".`,
        );
      }

      const nextSource = sourceObj[segment];
      const nextSourceObj = asPlainObject(nextSource);
      if (
        allowSingleton &&
        !Array.isArray(nextSource) &&
        i + 1 < segments.length &&
        segments[i + 1] === "0" &&
        !(nextSourceObj && Object.hasOwn(nextSourceObj, "0"))
      ) {
        i += 1;
      }
      const isLast = i === segments.length - 1;

      if (isLast) {
        targetObj[segment] = structuredClone(nextSource);
      } else if (Array.isArray(nextSource)) {
        if (!Array.isArray(targetObj[segment])) {
          targetObj[segment] = [];
        }
        sourceCursor = nextSource;
        targetCursor = targetObj[segment];
      } else {
        if (!nextSourceObj) {
          throw new SelectiveDisclosurePointerError(
            `JSON Pointer "${pointer}" traverses a non-container value at segment "${segment}".`,
          );
        }
        if (!asPlainObject(targetObj[segment])) {
          targetObj[segment] = {};
        }
        copyNodeIdentityAndType(nextSourceObj, targetObj[segment] as Record<string, unknown>);
        sourceCursor = nextSourceObj;
        targetCursor = targetObj[segment];
      }
    }
  }

  if (!matchedAny) {
    return null;
  }

  return compactSparseArrays(selectionDocument) as Record<string, unknown>;
}

function skolemizeExpandedNode(
  value: unknown,
  urnPrefix: string,
  counter: { count: number },
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => skolemizeExpandedNode(item, urnPrefix, counter));
  }
  const obj = asPlainObject(value);
  if (!obj) {
    return value;
  }

  // Value objects (`@value`) are leaf literals, not blank nodes.
  if (Object.hasOwn(obj, "@value")) {
    return structuredClone(obj);
  }

  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (key === "@id") {
      const rawId = obj["@id"];
      if (typeof rawId === "string" && rawId.startsWith("_:")) {
        out["@id"] = `${SKOLEM_PREFIX}${rawId}`;
      } else {
        out["@id"] = rawId;
      }
    } else if (key === "@list") {
      out["@list"] = skolemizeExpandedNode(obj["@list"], urnPrefix, counter);
    } else {
      out[key] = skolemizeExpandedNode(obj[key], urnPrefix, counter);
    }
  }

  // Node objects without `@id` and without `@list` receive a unique skolem URN.
  if (!Object.hasOwn(out, "@id") && !Object.hasOwn(out, "@list")) {
    out["@id"] = `${urnPrefix}_${counter.count}`;
    counter.count += 1;
  }

  return out;
}

function deskolemizeCompactDocument(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => deskolemizeCompactDocument(item));
  }
  const obj = asPlainObject(value);
  if (!obj) {
    return value;
  }

  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (
      (key === "id" || key === "@id") &&
      typeof obj[key] === "string" &&
      (obj[key] as string).startsWith(SKOLEM_PREFIX)
    ) {
      continue;
    }
    out[key] = deskolemizeCompactDocument(obj[key]);
  }
  return out;
}

/**
 * Applies `transformNonLiteral` strictly to N-Quad regions outside quoted `"..."`
 * RDF string literals (respecting `\\` and `\"` escapes) so literal payloads
 * containing blank-node-like text (`_:c14n0`, `<urn:bnid:_:b0>`) are never mutated.
 */
function transformNQuadOutsideLiterals(
  nquad: string,
  transformNonLiteral: (segment: string) => string,
): string {
  let result = "";
  let i = 0;
  let segmentStart = 0;
  const len = nquad.length;

  while (i < len) {
    if (nquad.charCodeAt(i) === 0x22 /* '"' */) {
      if (i > segmentStart) {
        result += transformNonLiteral(nquad.slice(segmentStart, i));
      }
      const literalStart = i;
      i += 1;
      while (i < len) {
        const ch = nquad.charCodeAt(i);
        if (ch === 0x5c /* '\\' */) {
          i += 2;
          continue;
        }
        if (ch === 0x22 /* '"' */) {
          i += 1;
          break;
        }
        i += 1;
      }
      result += nquad.slice(literalStart, i);
      segmentStart = i;
      continue;
    }
    i += 1;
  }

  if (segmentStart < len) {
    result += transformNonLiteral(nquad.slice(segmentStart));
  }
  return result;
}

function deskolemizeNQuads(nquads: string[]): string[] {
  return nquads.map((nq) =>
    transformNQuadOutsideLiterals(nq, (segment) =>
      segment.replace(/(^|\s)<urn:bnid:(_:[^>]+)>(?=\s|\.|$)/g, "$1$2"),
    ),
  );
}

function relabelNQuads(nquads: string[], labelMap: Map<string, string>): string[] {
  return nquads.map((nq) =>
    transformNQuadOutsideLiterals(nq, (segment) =>
      segment.replace(/(^|\s)_:([^\s.]+)(?=\s|\.|$)/g, (match, prefix: string, label: string) => {
        const mapped = labelMap.get(label);
        return mapped ? `${prefix}_:${mapped}` : match;
      }),
    ),
  );
}

function computeHmacLabel(hmacKey: Buffer, canonicalId: string): string {
  const digest = createHmac("sha256", hmacKey).update(canonicalId, "utf8").digest();
  return `u${digest.toString("base64url")}`;
}

async function canonizeRdfc10WithMap(
  document: Record<string, unknown>,
  documentLoader: JsonLdDocumentLoader,
): Promise<{ canonicalNQuads: string; canonicalIdMap: Map<string, string> }> {
  const nquads = (await jsonldRuntime.toRDF(document, {
    documentLoader,
    format: "application/n-quads",
    safe: true,
  })) as string;
  const canonicalIdMap = new Map<string, string>();
  const canonicalNQuads = await rdfCanonizeRuntime.canonize(nquads, {
    algorithm: "RDFC-1.0",
    inputFormat: "application/n-quads",
    format: "application/n-quads",
    canonicalIdMap,
  });
  return { canonicalNQuads, canonicalIdMap };
}

interface CanonicalizedGroup {
  matching: Map<number, string>;
  nonMatching: Map<number, string>;
  selectedCompact: Record<string, unknown> | null;
}

async function canonicalizeAndGroup(input: {
  unsecuredDocument: Record<string, unknown>;
  hmacKey: Buffer;
  groups: Record<string, string[]>;
  documentLoader: JsonLdDocumentLoader;
}): Promise<{
  nquads: string[];
  groups: Record<string, CanonicalizedGroup>;
}> {
  const expanded = await jsonldRuntime.expand(input.unsecuredDocument, {
    documentLoader: input.documentLoader,
    safe: true,
  });

  const randomTag = randomBytes(16).toString("base64url");
  const urnPrefix = `${SKOLEM_PREFIX}_:b_${randomTag}`;
  const skolemizedExpanded = skolemizeExpandedNode(expanded, urnPrefix, { count: 0 });
  const skolemizedCompact = await jsonldRuntime.compact(
    skolemizedExpanded,
    input.unsecuredDocument["@context"],
    {
      documentLoader: input.documentLoader,
      safe: true,
    },
  );

  const rawSkolemizedNQuadsText = (await jsonldRuntime.toRDF(skolemizedExpanded, {
    documentLoader: input.documentLoader,
    format: "application/n-quads",
    safe: true,
  })) as string;
  const fullDeskolemizedNQuads = deskolemizeNQuads(splitNQuads(rawSkolemizedNQuadsText));

  const canonicalIdMap = new Map<string, string>();
  const canonicalText = await rdfCanonizeRuntime.canonize(fullDeskolemizedNQuads.join(""), {
    algorithm: "RDFC-1.0",
    inputFormat: "application/n-quads",
    format: "application/n-quads",
    canonicalIdMap,
  });

  const c14nToHmacMap = new Map<string, string>();
  const origToHmacMap = new Map<string, string>();
  for (const [origLabel, c14nLabel] of canonicalIdMap.entries()) {
    const hmacLabel = computeHmacLabel(input.hmacKey, c14nLabel);
    c14nToHmacMap.set(c14nLabel, hmacLabel);
    origToHmacMap.set(origLabel, hmacLabel);
  }

  const canonicalLines = splitNQuads(canonicalText);
  const hmacNQuads = relabelNQuads(canonicalLines, c14nToHmacMap).sort(compareCodePointOrder);

  const resultGroups: Record<string, CanonicalizedGroup> = {};
  for (const [groupName, pointers] of Object.entries(input.groups)) {
    const selectedSkolemized = selectPaths(skolemizedCompact, pointers, {
      allowCompactedSingletonArray: true,
    });
    let selectedSet = new Set<string>();
    if (selectedSkolemized) {
      const selectedRawNQuads = (await jsonldRuntime.toRDF(selectedSkolemized, {
        documentLoader: input.documentLoader,
        format: "application/n-quads",
        safe: true,
      })) as string;
      const selectedDeskolemized = deskolemizeNQuads(splitNQuads(selectedRawNQuads));
      const selectedRelabeled = relabelNQuads(selectedDeskolemized, origToHmacMap);
      selectedSet = new Set(selectedRelabeled);
    }

    const matching = new Map<number, string>();
    const nonMatching = new Map<number, string>();
    for (let i = 0; i < hmacNQuads.length; i += 1) {
      const nq = hmacNQuads[i];
      if (selectedSet.has(nq)) {
        matching.set(i, nq);
      } else {
        nonMatching.set(i, nq);
      }
    }

    resultGroups[groupName] = {
      matching,
      nonMatching,
      selectedCompact: selectedSkolemized,
    };
  }

  return {
    nquads: hmacNQuads,
    groups: resultGroups,
  };
}

function hashMandatoryNQuads(mandatoryNQuads: Iterable<string>): Buffer {
  let joined = "";
  for (const nq of mandatoryNQuads) {
    joined += nq;
  }
  return sha256(joined);
}

function serializeBaseSignData(
  proofHash: Buffer,
  ephemeralPublicKey35: Uint8Array,
  mandatoryHash: Buffer,
): Buffer {
  return Buffer.concat([proofHash, Buffer.from(ephemeralPublicKey35), mandatoryHash]);
}

function decodeCborStrict(bytes: Uint8Array): unknown {
  // Pass `tags: []` so cborg rejects every CBOR tag (major type 6), and
  // enforce `useMaps: true` + `rejectDuplicateMapKeys: true` per F028 §5.
  return cborDecode(bytes, {
    useMaps: true,
    rejectDuplicateMapKeys: true,
    tags: [],
  });
}

function assertByteArrayOfLength(
  value: unknown,
  expectedLength: number,
  label: string,
): Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== expectedLength) {
    throw new Error(`Invalid ecdsa-sd-2023 ${label}: expected ${expectedLength}-byte Uint8Array.`);
  }
  return value;
}

export interface DecodedBaseProofValue {
  kind: "base";
  baseSignature: Uint8Array;
  publicKey35: Uint8Array;
  hmacKey: Buffer;
  signatures: Uint8Array[];
  mandatoryPointers: string[];
}

export interface DecodedDerivedProofValue {
  kind: "derived";
  baseSignature: Uint8Array;
  publicKey35: Uint8Array;
  signatures: Uint8Array[];
  labelMap: Map<string, string>;
  mandatoryIndexes: number[];
}

export function decodeEcdsaSdProofValue(
  proofValue: string,
): DecodedBaseProofValue | DecodedDerivedProofValue {
  if (typeof proofValue !== "string" || !proofValue.startsWith("u")) {
    throw new Error('ecdsa-sd-2023 proofValue must be multibase base64url ("u" prefix).');
  }
  const encodedBody = proofValue.slice(1);
  if (!/^[A-Za-z0-9_-]+$/.test(encodedBody)) {
    throw new Error("ecdsa-sd-2023 proofValue contains invalid base64url characters.");
  }
  const raw = Buffer.from(encodedBody, "base64url");
  if (raw.length > MAX_ECDSA_SD_PROOF_BYTES) {
    throw new Error(
      `ecdsa-sd-2023 proofValue exceeds maximum allowed size (${MAX_ECDSA_SD_PROOF_BYTES} bytes).`,
    );
  }
  if (raw.length < 4 || raw[0] !== 0xd9 || raw[1] !== 0x5d) {
    throw new Error("Invalid ecdsa-sd-2023 CBOR header prefix (expected 0xd9 0x5d 0x00|0x01).");
  }

  const modeByte = raw[2];
  if (modeByte !== 0x00 && modeByte !== 0x01) {
    throw new Error(`Unsupported ecdsa-sd-2023 proof mode byte 0x${modeByte.toString(16)}.`);
  }

  const decoded = decodeCborStrict(raw.subarray(3));
  if (!Array.isArray(decoded) || decoded.length !== 5) {
    throw new Error("Invalid ecdsa-sd-2023 CBOR payload: expected 5-element array.");
  }

  const baseSignature = assertByteArrayOfLength(decoded[0], 64, "baseSignature");
  const publicKey35 = assertByteArrayOfLength(decoded[1], 35, "publicKey");

  if (modeByte === 0x00) {
    const hmacKeyBytes = assertByteArrayOfLength(decoded[2], 32, "hmacKey");
    if (!Array.isArray(decoded[3]) || decoded[3].length > MAX_ECDSA_SD_SIGNATURES) {
      throw new Error(
        `Invalid ecdsa-sd-2023 base signatures array (max ${MAX_ECDSA_SD_SIGNATURES}).`,
      );
    }
    const signatures = decoded[3].map((sig, idx) =>
      assertByteArrayOfLength(sig, 64, `signatures[${idx}]`),
    );
    if (!Array.isArray(decoded[4])) {
      throw new Error("Invalid ecdsa-sd-2023 mandatoryPointers array.");
    }
    const mandatoryPointers: string[] = [];
    for (const ptr of decoded[4]) {
      if (typeof ptr !== "string") {
        throw new Error("Invalid ecdsa-sd-2023 mandatoryPointer entry (expected string).");
      }
      validateJsonPointerSyntax(ptr);
      mandatoryPointers.push(ptr);
    }

    return {
      kind: "base",
      baseSignature,
      publicKey35,
      hmacKey: Buffer.from(hmacKeyBytes),
      signatures,
      mandatoryPointers,
    };
  }

  // Derived proof (0xd9 0x5d 0x01)
  if (!Array.isArray(decoded[2]) || decoded[2].length > MAX_ECDSA_SD_SIGNATURES) {
    throw new Error(
      `Invalid ecdsa-sd-2023 derived signatures array (max ${MAX_ECDSA_SD_SIGNATURES}).`,
    );
  }
  const signatures = decoded[2].map((sig, idx) =>
    assertByteArrayOfLength(sig, 64, `signatures[${idx}]`),
  );

  if (!(decoded[3] instanceof Map)) {
    throw new Error("Invalid ecdsa-sd-2023 compressedLabelMap (expected CBOR Map).");
  }
  const labelMap = new Map<string, string>();
  for (const [k, v] of decoded[3].entries()) {
    if (typeof k !== "number" || !Number.isInteger(k) || k < 0) {
      throw new Error("Invalid ecdsa-sd-2023 compressedLabelMap key (expected non-negative int).");
    }
    const digest = assertByteArrayOfLength(v, 32, `compressedLabelMap[${k}]`);
    labelMap.set(`c14n${k}`, `u${Buffer.from(digest).toString("base64url")}`);
  }

  if (!Array.isArray(decoded[4])) {
    throw new Error("Invalid ecdsa-sd-2023 mandatoryIndexes array.");
  }
  const mandatoryIndexes: number[] = [];
  for (const idx of decoded[4]) {
    if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 0) {
      throw new Error("Invalid ecdsa-sd-2023 mandatoryIndexes entry (expected non-negative int).");
    }
    mandatoryIndexes.push(idx);
  }

  return {
    kind: "derived",
    baseSignature,
    publicKey35,
    signatures,
    labelMap,
    mandatoryIndexes,
  };
}

function findProofByCryptosuite(
  payload: Record<string, unknown>,
  cryptosuites: readonly string[],
): Record<string, unknown> | null {
  const rawProof = payload.proof;
  const candidates = Array.isArray(rawProof) ? rawProof : rawProof ? [rawProof] : [];
  for (const item of candidates) {
    const obj = asPlainObject(item);
    if (!obj) {
      continue;
    }
    if (
      obj.type === "DataIntegrityProof" &&
      typeof obj.cryptosuite === "string" &&
      cryptosuites.includes(obj.cryptosuite)
    ) {
      return obj;
    }
  }
  return null;
}

function inspectEcdsaSdProofKind(payload: Record<string, unknown>): "base" | "derived" | null {
  const proof = findProofByCryptosuite(payload, ["ecdsa-sd-2023"]);
  if (!proof || typeof proof.proofValue !== "string" || !proof.proofValue.startsWith("u")) {
    return null;
  }
  try {
    const raw = Buffer.from(proof.proofValue.slice(1), "base64url");
    if (raw.length < 4 || raw[0] !== 0xd9 || raw[1] !== 0x5d) {
      return null;
    }
    if (raw[2] === 0x00) {
      return "base";
    }
    if (raw[2] === 0x01) {
      return "derived";
    }
    return null;
  } catch {
    return null;
  }
}

export function isEcdsaSd2023BaseProof(payload: Record<string, unknown>): boolean {
  return inspectEcdsaSdProofKind(payload) === "base";
}

export function isEcdsaSd2023DerivedProof(payload: Record<string, unknown>): boolean {
  return inspectEcdsaSdProofKind(payload) === "derived";
}

function collectLeafPointers(
  node: unknown,
  prefix: string,
  mandatorySet: Set<string>,
  out: string[],
): void {
  const obj = asPlainObject(node);
  if (!obj) {
    return;
  }
  for (const key of Object.keys(obj)) {
    if (prefix === "" && (key === "@context" || key === "proof")) {
      continue;
    }
    if (FORBIDDEN_POINTER_SEGMENTS.has(key)) {
      continue;
    }
    const ptr = `${prefix}/${escapeJsonPointerSegment(key)}`;
    if (mandatorySet.has(ptr)) {
      continue;
    }
    // Check if any mandatory pointer lives strictly inside this container (e.g. /credentialSubject)
    const hasMandatoryDescendant = Array.from(mandatorySet).some((m) => m.startsWith(`${ptr}/`));
    const value = obj[key];
    if (hasMandatoryDescendant && asPlainObject(value)) {
      collectLeafPointers(value, ptr, mandatorySet, out);
    } else if (value !== undefined && value !== null) {
      out.push(ptr);
    }
  }
}

/**
 * Returns selectable (non-mandatory) RFC 6901 JSON Pointers for an `ecdsa-sd-2023` base-proof document
 * so the Learner Backpack "Share Redacted Copy" UI can render checkboxes safely.
 */
export function listDisclosablePointers(baseDocument: Record<string, unknown>): string[] {
  if (!isEcdsaSd2023BaseProof(baseDocument)) {
    return [];
  }
  const proof = findProofByCryptosuite(baseDocument, ["ecdsa-sd-2023"]);
  if (!proof || typeof proof.proofValue !== "string") {
    return [];
  }
  try {
    const decoded = decodeEcdsaSdProofValue(proof.proofValue);
    if (decoded.kind !== "base") {
      return [];
    }
    const mandatorySet = new Set(decoded.mandatoryPointers);
    const disclosable: string[] = [];
    collectLeafPointers(baseDocument, "", mandatorySet, disclosable);
    return disclosable;
  } catch {
    return [];
  }
}

/**
 * Resolves the effective mandatory pointers for an OB 3.0 credential document:
 * always includes `CORE_ECDSA_SD_MANDATORY_POINTERS` present in the document (plus `/validUntil` when present),
 * plus caller/template pointers.
 */
export function resolveEffectiveMandatoryPointers(input: {
  document: Record<string, unknown>;
  extraMandatoryPointers?: string[];
  ignoreMissingExtras?: boolean;
}): string[] {
  const resolved: string[] = [];
  const seen = new Set<string>();

  const addIfPresent = (ptr: string): void => {
    const segments = validateJsonPointerSyntax(ptr);
    if (resolvePointerTarget(input.document, segments).exists && !seen.has(ptr)) {
      seen.add(ptr);
      resolved.push(ptr);
    }
  };

  for (const corePtr of CORE_ECDSA_SD_MANDATORY_POINTERS) {
    addIfPresent(corePtr);
  }
  addIfPresent("/validUntil");

  for (const extra of input.extraMandatoryPointers ?? []) {
    const segments = validateJsonPointerSyntax(extra);
    if (!resolvePointerTarget(input.document, segments).exists) {
      if (input.ignoreMissingExtras) {
        continue;
      }
      throw new SelectiveDisclosurePointerError(
        `Mandatory JSON Pointer "${extra}" does not exist in the credential document.`,
      );
    }
    if (!seen.has(extra)) {
      seen.add(extra);
      resolved.push(extra);
    }
  }

  return resolved;
}

/**
 * Signs a JSON-LD document with a W3C `ecdsa-sd-2023` base proof (`0xd9 0x5d 0x00`).
 */
export async function signDocumentEcdsaSd2023Base(input: {
  document: Record<string, unknown>;
  verificationMethodId: string;
  privateKeyPkcs8Pem: string;
  mandatoryPointers: string[];
  created?: Date | string;
  documentLoader?: JsonLdDocumentLoader;
  /** Optional deterministic hooks for offline W3C Appendix A.7 test vectors only. */
  hmacKeyOverride?: Buffer;
  ephemeralKeyPairOverride?: { publicKey: KeyObject; privateKey: KeyObject };
}): Promise<{
  signedDocument: Record<string, unknown>;
  proof: EcdsaDataIntegrityProofObject;
  mandatoryPointers: string[];
}> {
  const documentLoader = input.documentLoader ?? offlineDocumentLoader;
  const createdIso = formatCreatedTimestamp(input.created);

  const unsecuredDocument: Record<string, unknown> = { ...input.document };
  delete unsecuredDocument.proof;

  // Validate all mandatory pointers exist in the document before canonicalizing.
  const deduplicatedMandatory: string[] = [];
  const seenPtr = new Set<string>();
  for (const ptr of input.mandatoryPointers) {
    const segments = validateJsonPointerSyntax(ptr);
    if (!resolvePointerTarget(unsecuredDocument, segments).exists) {
      throw new SelectiveDisclosurePointerError(
        `Mandatory JSON Pointer "${ptr}" does not exist in the document.`,
      );
    }
    if (!seenPtr.has(ptr)) {
      seenPtr.add(ptr);
      deduplicatedMandatory.push(ptr);
    }
  }

  const hmacKey = input.hmacKeyOverride ? Buffer.from(input.hmacKeyOverride) : randomBytes(32);
  if (hmacKey.length !== 32) {
    throw new Error("ecdsa-sd-2023 hmacKey must be 32 bytes.");
  }

  const ephemeral =
    input.ephemeralKeyPairOverride ?? generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const ephemeralPublicKey35 = encodeP256PublicKeyMulticodecBytes(ephemeral.publicKey);

  const proofOptions: Record<string, unknown> = {
    "@context": unsecuredDocument["@context"],
    type: "DataIntegrityProof",
    cryptosuite: "ecdsa-sd-2023",
    created: createdIso,
    verificationMethod: input.verificationMethodId,
    proofPurpose: "assertionMethod",
  };

  const [{ canonicalNQuads: canonicalProofOptions }, grouped] = await Promise.all([
    canonizeRdfc10WithMap(proofOptions, documentLoader),
    canonicalizeAndGroup({
      unsecuredDocument,
      hmacKey,
      groups: { mandatory: deduplicatedMandatory },
      documentLoader,
    }),
  ]);

  const mandatoryGroup = grouped.groups.mandatory;
  if (mandatoryGroup.nonMatching.size > MAX_ECDSA_SD_SIGNATURES) {
    throw new SelectiveDisclosurePointerError(
      `Credential produces ${mandatoryGroup.nonMatching.size} non-mandatory RDF statements, exceeding maximum ${MAX_ECDSA_SD_SIGNATURES}.`,
    );
  }

  const proofHash = sha256(canonicalProofOptions);
  const mandatoryHash = hashMandatoryNQuads(mandatoryGroup.matching.values());
  const baseSignData = serializeBaseSignData(proofHash, ephemeralPublicKey35, mandatoryHash);

  const privateKeyBuf = Buffer.from(input.privateKeyPkcs8Pem, "utf8");
  let baseSignature: Uint8Array;
  try {
    const issuerPrivateKey = createPrivateKey({ key: privateKeyBuf, format: "pem" });
    if (
      issuerPrivateKey.asymmetricKeyType !== "ec" ||
      issuerPrivateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1"
    ) {
      throw new Error("ecdsa-sd-2023 requires an EC P-256 (prime256v1) issuer signing key.");
    }
    baseSignature = new Uint8Array(
      sign("sha256", baseSignData, {
        key: issuerPrivateKey,
        dsaEncoding: "ieee-p1363",
      }),
    );
  } finally {
    privateKeyBuf.fill(0);
  }

  const signatures: Uint8Array[] = [];
  for (const nquad of mandatoryGroup.nonMatching.values()) {
    const sig = sign("sha256", Buffer.from(nquad, "utf8"), {
      key: ephemeral.privateKey,
      dsaEncoding: "ieee-p1363",
    });
    signatures.push(new Uint8Array(sig));
  }

  const cborBody = cborEncode([
    baseSignature,
    ephemeralPublicKey35,
    new Uint8Array(hmacKey),
    signatures,
    deduplicatedMandatory,
  ]);
  const proofBytes = Buffer.concat([
    Buffer.from(ECDSA_SD_BASE_PROOF_HEADER),
    Buffer.from(cborBody),
  ]);
  const proofValue = `u${proofBytes.toString("base64url")}`;

  const proof: EcdsaDataIntegrityProofObject = {
    type: "DataIntegrityProof",
    cryptosuite: "ecdsa-sd-2023",
    created: createdIso,
    verificationMethod: input.verificationMethodId,
    proofPurpose: "assertionMethod",
    proofValue,
  };

  return {
    signedDocument: {
      ...unsecuredDocument,
      proof,
    },
    proof,
    mandatoryPointers: deduplicatedMandatory,
  };
}

/**
 * Derives a selective-disclosure W3C `ecdsa-sd-2023` proof (`0xd9 0x5d 0x01`)
 * from a base proof (`0xd9 0x5d 0x00`), stripping `hmacKey` and unrevealed signatures.
 */
export async function deriveDocumentEcdsaSd2023(input: {
  baseDocument: Record<string, unknown>;
  selectivePointers: string[];
  documentLoader?: JsonLdDocumentLoader;
}): Promise<{
  derivedDocument: Record<string, unknown>;
  mandatoryPointers: string[];
  revealedPointers: string[];
}> {
  const documentLoader = input.documentLoader ?? offlineDocumentLoader;

  if (input.selectivePointers.length > MAX_ECDSA_SD_SELECTIVE_POINTERS) {
    throw new SelectiveDisclosurePointerError(
      `Too many selectivePointers (${input.selectivePointers.length}); maximum is ${MAX_ECDSA_SD_SELECTIVE_POINTERS}.`,
    );
  }

  const baseProof = findProofByCryptosuite(input.baseDocument, ["ecdsa-sd-2023"]);
  if (!baseProof || typeof baseProof.proofValue !== "string") {
    throw new SelectiveDisclosurePointerError(
      'Source document does not contain a valid "ecdsa-sd-2023" DataIntegrityProof.',
    );
  }

  const decoded = decodeEcdsaSdProofValue(baseProof.proofValue);
  if (decoded.kind !== "base") {
    throw new SelectiveDisclosurePointerError(
      "Cannot derive from a credential that already has a derived proof; an ecdsa-sd-2023 base proof is required.",
    );
  }

  const unsecuredDocument: Record<string, unknown> = { ...input.baseDocument };
  delete unsecuredDocument.proof;

  // Validate selective pointers syntax & existence before derivation.
  const deduplicatedSelective: string[] = [];
  const seenSelective = new Set<string>();
  for (const ptr of input.selectivePointers) {
    const segments = validateJsonPointerSyntax(ptr);
    if (!resolvePointerTarget(unsecuredDocument, segments).exists) {
      throw new SelectiveDisclosurePointerError(
        `Selective JSON Pointer "${ptr}" does not exist in the credential document.`,
      );
    }
    if (!seenSelective.has(ptr)) {
      seenSelective.add(ptr);
      deduplicatedSelective.push(ptr);
    }
  }

  const combinedPointers: string[] = [];
  const seenCombined = new Set<string>();
  for (const ptr of [...decoded.mandatoryPointers, ...deduplicatedSelective]) {
    if (!seenCombined.has(ptr)) {
      seenCombined.add(ptr);
      combinedPointers.push(ptr);
    }
  }

  const grouped = await canonicalizeAndGroup({
    unsecuredDocument,
    hmacKey: decoded.hmacKey,
    groups: {
      mandatory: decoded.mandatoryPointers,
      combined: combinedPointers,
    },
    documentLoader,
  });

  const mandatoryGroup = grouped.groups.mandatory;
  const combinedGroup = grouped.groups.combined;

  if (decoded.signatures.length !== mandatoryGroup.nonMatching.size) {
    throw new SelectiveDisclosurePointerError(
      "Base proof signature count does not match non-mandatory RDF statements.",
    );
  }

  if (!combinedGroup.selectedCompact) {
    throw new SelectiveDisclosurePointerError(
      "Combined mandatory and selective pointers produced an empty reveal document.",
    );
  }

  // Compute adjMandatoryIndexes relative to combinedGroup.matching order.
  const combinedIndices = Array.from(combinedGroup.matching.keys());
  const adjMandatoryIndexes: number[] = [];
  for (let i = 0; i < combinedIndices.length; i += 1) {
    if (mandatoryGroup.matching.has(combinedIndices[i])) {
      adjMandatoryIndexes.push(i);
    }
  }

  // Filter signatures strictly to revealed non-mandatory statements.
  const nonMandatoryIndices = Array.from(mandatoryGroup.nonMatching.keys());
  const filteredSignatures: Uint8Array[] = [];
  for (let j = 0; j < nonMandatoryIndices.length; j += 1) {
    if (combinedGroup.matching.has(nonMandatoryIndices[j])) {
      filteredSignatures.push(decoded.signatures[j]);
    }
  }

  // Canonicalize the combined HMAC-labeled N-Quads to obtain verifier canonical IDs (c14n<N>)
  // and build compressedLabelMap: Map<number, Uint8Array(32)> (W3C §3.5.4–§3.5.5).
  const combinedHmacNQuadsText = Array.from(combinedGroup.matching.values()).join("");
  const verifierCanonicalIdMap = new Map<string, string>();
  await rdfCanonizeRuntime.canonize(combinedHmacNQuadsText, {
    algorithm: "RDFC-1.0",
    inputFormat: "application/n-quads",
    format: "application/n-quads",
    canonicalIdMap: verifierCanonicalIdMap,
  });

  const labelEntries: Array<[number, Uint8Array]> = [];
  for (const [hmacLabel, verifierC14nId] of verifierCanonicalIdMap.entries()) {
    if (!verifierC14nId.startsWith("c14n")) {
      throw new Error(`Unexpected canonical blank node identifier "${verifierC14nId}".`);
    }
    const indexNum = Number(verifierC14nId.slice(4));
    if (!Number.isInteger(indexNum) || indexNum < 0) {
      throw new Error(`Invalid canonical blank node index in "${verifierC14nId}".`);
    }
    if (!hmacLabel.startsWith("u")) {
      throw new Error(`Unexpected HMAC blank node label "${hmacLabel}".`);
    }
    const digest = Buffer.from(hmacLabel.slice(1), "base64url");
    if (digest.length !== 32) {
      throw new Error(`Expected 32-byte HMAC blank node digest, got ${digest.length} bytes.`);
    }
    labelEntries.push([indexNum, new Uint8Array(digest)]);
  }
  labelEntries.sort((a, b) => a[0] - b[0]);
  const compressedLabelMap = new Map<number, Uint8Array>(labelEntries);

  const cborBody = cborEncode([
    decoded.baseSignature,
    decoded.publicKey35,
    filteredSignatures,
    compressedLabelMap,
    adjMandatoryIndexes,
  ]);
  const derivedProofBytes = Buffer.concat([
    Buffer.from(ECDSA_SD_DERIVED_PROOF_HEADER),
    Buffer.from(cborBody),
  ]);

  const revealDocument = deskolemizeCompactDocument(combinedGroup.selectedCompact) as Record<
    string,
    unknown
  >;

  const derivedProof: Record<string, unknown> = {
    ...baseProof,
    proofValue: `u${derivedProofBytes.toString("base64url")}`,
  };

  return {
    derivedDocument: {
      ...revealDocument,
      proof: derivedProof,
    },
    mandatoryPointers: decoded.mandatoryPointers,
    revealedPointers: combinedPointers,
  };
}

function resolveP256PublicKeyFromVm(vm: ResolvedVerificationMethod): KeyObject {
  if (vm.publicKeyMultibase) {
    return p256PublicKeyObjectFromMultibase(vm.publicKeyMultibase);
  }
  if (vm.publicKeyJwk) {
    return p256PublicKeyObjectFromJwk(vm.publicKeyJwk);
  }
  throw new Error("Verification method does not expose publicKeyMultibase or publicKeyJwk.");
}

/**
 * Verifies a W3C `ecdsa-sd-2023` proof (both derived `0xd9 0x5d 0x01` and base `0xd9 0x5d 0x00`).
 */
export async function verifyDocumentEcdsaSd2023(input: {
  payload: Record<string, unknown>;
  resolveVerificationMethod: (
    verificationMethodId: string,
  ) => Promise<ResolvedVerificationMethod | null>;
  documentLoader?: JsonLdDocumentLoader;
}): Promise<{
  signatureValid: boolean;
  cryptosuite: string | null;
  issuerDid: string | null;
  verificationMethodId: string | null;
  selectiveDisclosure: SelectiveDisclosureVerificationMeta | null;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}> {
  const documentLoader = input.documentLoader ?? offlineDocumentLoader;
  const checks: Array<{ name: string; passed: boolean; detail: string }> = [];
  const issuerDid = extractIssuerDid(input.payload);

  if (!issuerDid) {
    checks.push({
      name: "issuer_did",
      passed: false,
      detail: "Credential payload is missing an issuer identifier.",
    });
    return {
      signatureValid: false,
      cryptosuite: null,
      issuerDid: null,
      verificationMethodId: null,
      selectiveDisclosure: null,
      checks,
    };
  }

  const proof = findProofByCryptosuite(input.payload, ["ecdsa-sd-2023"]);
  if (!proof) {
    checks.push({
      name: "proof_presence",
      passed: false,
      detail: 'Credential payload is missing an "ecdsa-sd-2023" DataIntegrityProof.',
    });
    return {
      signatureValid: false,
      cryptosuite: null,
      issuerDid,
      verificationMethodId: null,
      selectiveDisclosure: null,
      checks,
    };
  }

  const verificationMethodId =
    typeof proof.verificationMethod === "string" ? proof.verificationMethod.trim() : null;
  const proofValue = typeof proof.proofValue === "string" ? proof.proofValue.trim() : null;
  const proofPurpose = typeof proof.proofPurpose === "string" ? proof.proofPurpose : null;

  if (!verificationMethodId || !proofValue || !proofValue.startsWith("u")) {
    checks.push({
      name: "proof_structure",
      passed: false,
      detail: 'ecdsa-sd-2023 proof requires verificationMethod and base64url ("u") proofValue.',
    });
    return {
      signatureValid: false,
      cryptosuite: "ecdsa-sd-2023",
      issuerDid,
      verificationMethodId,
      selectiveDisclosure: null,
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
      cryptosuite: "ecdsa-sd-2023",
      issuerDid,
      verificationMethodId,
      selectiveDisclosure: null,
      checks,
    };
  }

  let decoded: DecodedBaseProofValue | DecodedDerivedProofValue;
  try {
    decoded = decodeEcdsaSdProofValue(proofValue);
  } catch (err) {
    checks.push({
      name: "proof_structure",
      passed: false,
      detail: err instanceof Error ? err.message : "Malformed ecdsa-sd-2023 CBOR proofValue.",
    });
    return {
      signatureValid: false,
      cryptosuite: "ecdsa-sd-2023",
      issuerDid,
      verificationMethodId,
      selectiveDisclosure: null,
      checks,
    };
  }

  const baseMeta: SelectiveDisclosureVerificationMeta =
    decoded.kind === "base"
      ? {
          isBaseProof: true,
          isDerivedProof: false,
          mandatoryPointersCount: decoded.mandatoryPointers.length,
        }
      : {
          isBaseProof: false,
          isDerivedProof: true,
        };

  checks.push({
    name: "proof_structure",
    passed: true,
    detail: `Parsed ecdsa-sd-2023 ${decoded.kind} proof with proofPurpose="assertionMethod".`,
  });

  const vm = await input.resolveVerificationMethod(verificationMethodId);
  if (!vm) {
    checks.push({
      name: "verification_method",
      passed: false,
      detail: `Verification method "${verificationMethodId}" could not be resolved from issuer DID/Profile.`,
    });
    return {
      signatureValid: false,
      cryptosuite: "ecdsa-sd-2023",
      issuerDid,
      verificationMethodId,
      selectiveDisclosure: baseMeta,
      checks,
    };
  }

  if (vm.controller !== issuerDid) {
    checks.push({
      name: "verification_method_controller",
      passed: false,
      detail: `Verification method controller "${vm.controller}" does not match issuer "${issuerDid}".`,
    });
    return {
      signatureValid: false,
      cryptosuite: "ecdsa-sd-2023",
      issuerDid,
      verificationMethodId,
      selectiveDisclosure: baseMeta,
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
      cryptosuite: "ecdsa-sd-2023",
      issuerDid,
      verificationMethodId,
      selectiveDisclosure: baseMeta,
      checks,
    };
  }

  checks.push({
    name: "verification_method",
    passed: true,
    detail: `Resolved P-256 verification method "${verificationMethodId}" controlled by "${issuerDid}".`,
  });

  let issuerPublicKey: KeyObject;
  let ephemeralPublicKey: KeyObject;
  try {
    issuerPublicKey = resolveP256PublicKeyFromVm(vm);
    ephemeralPublicKey = decodeP256PublicKeyMulticodecBytes(decoded.publicKey35);
  } catch (err) {
    checks.push({
      name: "public_key_decode",
      passed: false,
      detail: err instanceof Error ? err.message : "Failed to decode P-256 public key material.",
    });
    return {
      signatureValid: false,
      cryptosuite: "ecdsa-sd-2023",
      issuerDid,
      verificationMethodId,
      selectiveDisclosure: baseMeta,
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

  try {
    const { canonicalNQuads: canonicalProofOptions } = await canonizeRdfc10WithMap(
      proofOptions,
      documentLoader,
    );
    const proofHash = sha256(canonicalProofOptions);

    let mandatoryNQuads: string[];
    let nonMandatoryNQuads: string[];
    let revealedStatementCount: number;

    if (decoded.kind === "derived") {
      const { canonicalNQuads: canonicalDocText } = await canonizeRdfc10WithMap(
        unsecuredDocument,
        documentLoader,
      );
      const canonicalDocLines = splitNQuads(canonicalDocText);
      const relabeledNQuads = relabelNQuads(canonicalDocLines, decoded.labelMap).sort(
        compareCodePointOrder,
      );
      revealedStatementCount = relabeledNQuads.length;

      const mandatoryIndexSet = new Set(decoded.mandatoryIndexes);
      for (const idx of decoded.mandatoryIndexes) {
        if (idx < 0 || idx >= relabeledNQuads.length) {
          checks.push({
            name: "proof_signature",
            passed: false,
            detail: `ecdsa-sd-2023 mandatoryIndex ${idx} is out of bounds for ${relabeledNQuads.length} revealed statements.`,
          });
          return {
            signatureValid: false,
            cryptosuite: "ecdsa-sd-2023",
            issuerDid,
            verificationMethodId,
            selectiveDisclosure: { ...baseMeta, revealedStatementCount },
            checks,
          };
        }
      }

      mandatoryNQuads = [];
      nonMandatoryNQuads = [];
      for (let i = 0; i < relabeledNQuads.length; i += 1) {
        if (mandatoryIndexSet.has(i)) {
          mandatoryNQuads.push(relabeledNQuads[i]);
        } else {
          nonMandatoryNQuads.push(relabeledNQuads[i]);
        }
      }
    } else {
      // Base proof (0xd9 0x5d 0x00)
      const grouped = await canonicalizeAndGroup({
        unsecuredDocument,
        hmacKey: decoded.hmacKey,
        groups: { mandatory: decoded.mandatoryPointers },
        documentLoader,
      });
      revealedStatementCount = grouped.nquads.length;
      mandatoryNQuads = Array.from(grouped.groups.mandatory.matching.values());
      nonMandatoryNQuads = Array.from(grouped.groups.mandatory.nonMatching.values());
    }

    const selectiveDisclosure: SelectiveDisclosureVerificationMeta = {
      ...baseMeta,
      revealedStatementCount,
    };

    if (decoded.signatures.length !== nonMandatoryNQuads.length) {
      checks.push({
        name: "proof_signature",
        passed: false,
        detail: `ecdsa-sd-2023 signature count (${decoded.signatures.length}) does not match non-mandatory statements (${nonMandatoryNQuads.length}).`,
      });
      return {
        signatureValid: false,
        cryptosuite: "ecdsa-sd-2023",
        issuerDid,
        verificationMethodId,
        selectiveDisclosure,
        checks,
      };
    }

    const mandatoryHash = hashMandatoryNQuads(mandatoryNQuads);
    const baseSignData = serializeBaseSignData(proofHash, decoded.publicKey35, mandatoryHash);

    const baseValid = verify(
      "sha256",
      baseSignData,
      { key: issuerPublicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(decoded.baseSignature),
    );
    if (!baseValid) {
      checks.push({
        name: "proof_signature",
        passed: false,
        detail: "ecdsa-sd-2023 base signature verification failed.",
      });
      return {
        signatureValid: false,
        cryptosuite: "ecdsa-sd-2023",
        issuerDid,
        verificationMethodId,
        selectiveDisclosure,
        checks,
      };
    }

    for (let i = 0; i < nonMandatoryNQuads.length; i += 1) {
      const statementValid = verify(
        "sha256",
        Buffer.from(nonMandatoryNQuads[i], "utf8"),
        { key: ephemeralPublicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(decoded.signatures[i]),
      );
      if (!statementValid) {
        checks.push({
          name: "proof_signature",
          passed: false,
          detail: `ecdsa-sd-2023 per-statement ephemeral signature verification failed at index ${i}.`,
        });
        return {
          signatureValid: false,
          cryptosuite: "ecdsa-sd-2023",
          issuerDid,
          verificationMethodId,
          selectiveDisclosure,
          checks,
        };
      }
    }

    checks.push({
      name: "proof_signature",
      passed: true,
      detail: `Cryptographic signature verified (ecdsa-sd-2023 ${decoded.kind} proof, ${revealedStatementCount} revealed statements).`,
    });

    return {
      signatureValid: true,
      cryptosuite: "ecdsa-sd-2023",
      issuerDid,
      verificationMethodId,
      selectiveDisclosure,
      checks,
    };
  } catch (err) {
    checks.push({
      name: "canonicalization",
      passed: false,
      detail:
        err instanceof Error
          ? err.message
          : "Failed to canonicalize or verify ecdsa-sd-2023 proof.",
    });
    return {
      signatureValid: false,
      cryptosuite: "ecdsa-sd-2023",
      issuerDid,
      verificationMethodId,
      selectiveDisclosure: baseMeta,
      checks,
    };
  }
}

/**
 * Verifies a W3C `ecdsa-rdfc-2019` (P-256 + SHA-256) DataIntegrityProof (§3.2).
 */
export async function verifyDocumentEcdsaRdfc2019(input: {
  payload: Record<string, unknown>;
  resolveVerificationMethod: (
    verificationMethodId: string,
  ) => Promise<ResolvedVerificationMethod | null>;
  documentLoader?: JsonLdDocumentLoader;
}): Promise<{
  signatureValid: boolean;
  cryptosuite: string | null;
  issuerDid: string | null;
  verificationMethodId: string | null;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}> {
  const documentLoader = input.documentLoader ?? offlineDocumentLoader;
  const checks: Array<{ name: string; passed: boolean; detail: string }> = [];
  const issuerDid = extractIssuerDid(input.payload);

  if (!issuerDid) {
    checks.push({
      name: "issuer_did",
      passed: false,
      detail: "Credential payload is missing an issuer identifier.",
    });
    return {
      signatureValid: false,
      cryptosuite: null,
      issuerDid: null,
      verificationMethodId: null,
      checks,
    };
  }

  const proof = findProofByCryptosuite(input.payload, ["ecdsa-rdfc-2019"]);
  if (!proof) {
    checks.push({
      name: "proof_presence",
      passed: false,
      detail: 'Credential payload is missing an "ecdsa-rdfc-2019" DataIntegrityProof.',
    });
    return {
      signatureValid: false,
      cryptosuite: null,
      issuerDid,
      verificationMethodId: null,
      checks,
    };
  }

  const verificationMethodId =
    typeof proof.verificationMethod === "string" ? proof.verificationMethod.trim() : null;
  const proofValue = typeof proof.proofValue === "string" ? proof.proofValue.trim() : null;
  const proofPurpose = typeof proof.proofPurpose === "string" ? proof.proofPurpose : null;

  if (!verificationMethodId || !proofValue || !proofValue.startsWith("z")) {
    checks.push({
      name: "proof_structure",
      passed: false,
      detail:
        'ecdsa-rdfc-2019 proof requires verificationMethod and base58btc ("z") multibase proofValue.',
    });
    return {
      signatureValid: false,
      cryptosuite: "ecdsa-rdfc-2019",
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
      cryptosuite: "ecdsa-rdfc-2019",
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  checks.push({
    name: "proof_structure",
    passed: true,
    detail: 'Found DataIntegrityProof (ecdsa-rdfc-2019) with proofPurpose="assertionMethod".',
  });

  const vm = await input.resolveVerificationMethod(verificationMethodId);
  if (!vm) {
    checks.push({
      name: "verification_method",
      passed: false,
      detail: `Verification method "${verificationMethodId}" could not be resolved from issuer DID/Profile.`,
    });
    return {
      signatureValid: false,
      cryptosuite: "ecdsa-rdfc-2019",
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  if (vm.controller !== issuerDid) {
    checks.push({
      name: "verification_method_controller",
      passed: false,
      detail: `Verification method controller "${vm.controller}" does not match issuer "${issuerDid}".`,
    });
    return {
      signatureValid: false,
      cryptosuite: "ecdsa-rdfc-2019",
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
      cryptosuite: "ecdsa-rdfc-2019",
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  checks.push({
    name: "verification_method",
    passed: true,
    detail: `Resolved P-256 verification method "${verificationMethodId}" controlled by "${issuerDid}".`,
  });

  let publicKey: KeyObject;
  let signatureBytes: Buffer;
  try {
    publicKey = resolveP256PublicKeyFromVm(vm);
    signatureBytes = decodeBase58Btc(proofValue.slice(1));
    if (signatureBytes.length !== 64) {
      throw new Error(
        `ecdsa-rdfc-2019 P-256 signature must be 64 bytes (IEEE P1363), got ${signatureBytes.length} bytes.`,
      );
    }
  } catch (err) {
    checks.push({
      name: "public_key_decode",
      passed: false,
      detail: err instanceof Error ? err.message : "Failed to decode P-256 key or signature.",
    });
    return {
      signatureValid: false,
      cryptosuite: "ecdsa-rdfc-2019",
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
    const [canonicalProofOptions, canonicalDocument] = await Promise.all([
      canonizeRdfc10WithMap(proofOptions, documentLoader),
      canonizeRdfc10WithMap(unsecuredDocument, documentLoader),
    ]);
    hashPayload = Buffer.concat([
      sha256(canonicalProofOptions.canonicalNQuads),
      sha256(canonicalDocument.canonicalNQuads),
    ]);
  } catch (err) {
    checks.push({
      name: "canonicalization",
      passed: false,
      detail: err instanceof Error ? err.message : "Failed to canonicalize credential.",
    });
    return {
      signatureValid: false,
      cryptosuite: "ecdsa-rdfc-2019",
      issuerDid,
      verificationMethodId,
      checks,
    };
  }

  const valid = verify(
    "sha256",
    hashPayload,
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    signatureBytes,
  );
  checks.push({
    name: "proof_signature",
    passed: valid,
    detail: valid
      ? "Cryptographic signature verified (ecdsa-rdfc-2019)."
      : "Cryptographic signature verification failed (ecdsa-rdfc-2019).",
  });

  return {
    signatureValid: valid,
    cryptosuite: "ecdsa-rdfc-2019",
    issuerDid,
    verificationMethodId,
    checks,
  };
}
