import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { SignJWT } from "jose";
import jsonld from "jsonld";
import * as rdfCanonize from "rdf-canonize";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { CredentialStandardManager } from "../../providers/credentials/credential-standard.manager.js";
import {
  deriveDocumentEcdsaSd2023,
  resolveEffectiveMandatoryPointers,
  signDocumentEcdsaSd2023Base,
} from "../../providers/credentials/data-integrity-ecdsa-sd.util.js";
import { signDocumentEddsaRdfc2022 } from "../../providers/credentials/data-integrity-eddsa.util.js";
import {
  encodeBase58Btc,
  extractEd25519PublicMaterial,
} from "../../providers/credentials/ed25519-multikey.util.js";
import { createLocalPemSigningMaterial } from "../../providers/credentials/local-credential-signer.js";
import { extractP256PublicMaterial } from "../../providers/credentials/p256-multikey.util.js";
import { OBV3_ACHIEVEMENT_SCHEMA_URL } from "../../providers/credentials/obv3-schema-validator.util.js";
import {
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  W3C_VC_V2_CONTEXT_URL,
  offlineDocumentLoader,
} from "../../providers/credentials/offline-context-loader.js";
import { OpenBadgesV3Provider } from "../../providers/credentials/open-badges-v3.provider.js";
import { createEmptyEncodedBitstring, setBitstringBit } from "../credentials/bitstring.util.js";
import type { StatusListService } from "../credentials/status-list.service.js";
import type { DidService } from "../keys/did.service.js";
import type { SsrfSafeHttpClient } from "./ssrf-safe-http.client.js";
import { VerificationKeyResolverService } from "./verification-key-resolver.service.js";
import { VerifierService } from "./verifier.service.js";

function makeEd25519Issuer(did: string, keyId = "key-1") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { publicKeyMultibase } = extractEd25519PublicMaterial(publicKey);
  const vmId = `${did}#${keyId}`;
  const privateKeyPkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const signingKey = createLocalPemSigningMaterial({
    keyId,
    issuerDid: did,
    verificationMethodId: vmId,
    algorithm: "Ed25519",
    publicKeyMultibase,
    privateKeyPkcs8Pem,
  });
  return {
    did,
    vmId,
    publicKey,
    privateKey,
    publicKeyMultibase,
    signingKey,
    signer: signingKey.signer,
    didDocument(options?: { revoked?: boolean; overrideMultibase?: string }) {
      return {
        "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
        id: did,
        verificationMethod: [
          {
            id: vmId,
            type: "Multikey",
            controller: did,
            publicKeyMultibase: options?.overrideMultibase ?? publicKeyMultibase,
            ...(options?.revoked ? { revoked: "2026-06-01T00:00:00.000Z" } : {}),
          },
        ],
        assertionMethod: [vmId],
      };
    },
  };
}

function makeP256Issuer(did: string, keyId = "p256-1") {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { publicKeyMultibase } = extractP256PublicMaterial(publicKey);
  const vmId = `${did}#${keyId}`;
  const privateKeyPkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const signingKey = createLocalPemSigningMaterial({
    keyId,
    issuerDid: did,
    verificationMethodId: vmId,
    algorithm: "P-256",
    publicKeyMultibase,
    privateKeyPkcs8Pem,
  });
  return {
    did,
    vmId,
    publicKey,
    privateKey,
    publicKeyMultibase,
    signingKey,
    signer: signingKey.signer,
    didDocument() {
      return {
        "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
        id: did,
        verificationMethod: [
          {
            id: vmId,
            type: "Multikey",
            controller: did,
            publicKeyMultibase,
          },
        ],
        assertionMethod: [vmId],
      };
    },
  };
}

function createObv3CredentialPayload(
  issuerDid: string,
  overrides?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL],
    id: `https://api.credify.test/api/public/credentials/crd-${Math.random().toString(36).slice(2, 10)}`,
    type: ["VerifiableCredential", "OpenBadgeCredential"],
    name: "Distributed Systems Mastery",
    issuer: {
      id: issuerDid,
      type: ["Profile"],
      name: "Acme Academy",
      url: "https://issuer.example.org",
    },
    awardedDate: "2026-01-01T00:00:00.000Z",
    validFrom: "2026-01-01T00:00:00.000Z",
    credentialSchema: [
      {
        id: OBV3_ACHIEVEMENT_SCHEMA_URL,
        type: "1EdTechJsonSchemaValidator2019",
      },
    ],
    credentialSubject: {
      id: "did:example:learner-1",
      type: ["AchievementSubject"],
      name: "Ada Lovelace",
      identifier: [
        {
          type: "IdentityObject",
          identityType: "emailAddress",
          hashed: true,
          salt: "salt-f042",
          identityHash: `sha256$${createHash("sha256").update("ada@example.orgsalt-f042").digest("hex")}`,
        },
      ],
      achievement: {
        id: "urn:uuid:11111111-1111-4111-8111-111111111111",
        type: ["Achievement"],
        name: "Distributed Systems Mastery",
        description: "Completed distributed systems track.",
        criteria: { narrative: "Passed all lab benchmarks." },
      },
    },
    ...overrides,
  };
}

async function signStatusListCredential(input: {
  id: string;
  issuer: ReturnType<typeof makeEd25519Issuer>;
  purpose: "revocation" | "suspension";
  encodedList: string;
  validFrom?: string;
  validUntil?: string;
}): Promise<Record<string, unknown>> {
  const { signedDocument } = await signDocumentEddsaRdfc2022({
    document: {
      "@context": [W3C_VC_V2_CONTEXT_URL],
      id: input.id,
      type: ["VerifiableCredential", "BitstringStatusListCredential"],
      issuer: input.issuer.did,
      validFrom: input.validFrom ?? "2026-01-01T00:00:00.000Z",
      ...(input.validUntil ? { validUntil: input.validUntil } : {}),
      credentialSubject: {
        id: `${input.id}#list`,
        type: "BitstringStatusList",
        statusPurpose: input.purpose,
        encodedList: input.encodedList,
      },
    },
    verificationMethodId: input.issuer.vmId,
    signer: input.issuer.signer,
  });
  return signedDocument;
}

function createHarness(options: {
  didDocs: Map<string, Record<string, unknown>>;
  statusLists?: Map<string, Record<string, unknown>>;
}) {
  const provider = new OpenBadgesV3Provider();
  const verifyProofSpy = vi.spyOn(provider, "verifyProof");
  const manager = new CredentialStandardManager(provider);

  const didService = {
    resolveLocalDidDocumentByDidUri: vi.fn(async (did: string) => options.didDocs.get(did) ?? null),
    getConfiguredBaseOrigin: vi.fn(() => "https://api.credify.test"),
    isHttpDidWebAllowed: vi.fn(() => false),
  } as unknown as DidService;

  const statusListService = {
    getSignedStatusListCredential: vi.fn(async (_orgId: string, listId: string) => {
      const doc = options.statusLists?.get(listId);
      if (!doc) {
        throw new Error(`Status list ${listId} not found`);
      }
      return doc;
    }),
  } as unknown as StatusListService;

  const issuedCredRepo = {
    findPublicByStatusListEntry: vi.fn().mockResolvedValue(null),
    findPublicBySuspensionStatusListEntry: vi.fn().mockResolvedValue(null),
    findPublicById: vi.fn().mockResolvedValue(null),
  } as unknown as IssuedCredentialRepository;

  const ssrfHttp = {
    requestText: vi.fn(),
    fetchJson: vi.fn(),
  } as unknown as SsrfSafeHttpClient;

  const keyResolver = new VerificationKeyResolverService(didService, ssrfHttp);
  const resolvePublicKeySpy = vi.spyOn(keyResolver, "resolvePublicKey");

  const verifier = new VerifierService(
    manager,
    didService,
    statusListService,
    issuedCredRepo,
    ssrfHttp,
    undefined,
    undefined,
    keyResolver,
  );

  return {
    verifier,
    provider,
    verifyProofSpy,
    keyResolver,
    resolvePublicKeySpy,
    didService,
    statusListService,
  };
}

describe("VerifierService Content-Addressed L1 Cache (F042 AC-1)", () => {
  const originalCacheEnabled = process.env.VERIFIER_CACHE_ENABLED;

  afterEach(() => {
    vi.useRealTimers();
    if (originalCacheEnabled === undefined) {
      delete process.env.VERIFIER_CACHE_ENABLED;
    } else {
      process.env.VERIFIER_CACHE_ENABLED = originalCacheEnabled;
    }
  });

  it("caches EdDSA proof & decoded bitstring status list on repeat calls, clones checks, and reflects revocation/suspension with 0ms staleness", async () => {
    const issuer = makeEd25519Issuer("did:web:api.credify.test:orgs:org_cache_1");
    const revListUrl = "https://api.credify.test/orgs/org_cache_1/status-lists/sl_rev_1";
    const suspListUrl = "https://api.credify.test/orgs/org_cache_1/status-lists/sl_susp_1";

    const emptyBits = createEmptyEncodedBitstring();
    const revDoc = await signStatusListCredential({
      id: revListUrl,
      issuer,
      purpose: "revocation",
      encodedList: emptyBits,
    });
    const suspDoc = await signStatusListCredential({
      id: suspListUrl,
      issuer,
      purpose: "suspension",
      encodedList: emptyBits,
    });

    const didDocs = new Map([[issuer.did, issuer.didDocument()]]);
    const statusLists = new Map<string, Record<string, unknown>>([
      ["sl_rev_1", revDoc],
      ["sl_susp_1", suspDoc],
    ]);
    const { verifier, verifyProofSpy } = createHarness({ didDocs, statusLists });

    const { signedDocument: signedCred } = await signDocumentEddsaRdfc2022({
      document: createObv3CredentialPayload(issuer.did, {
        credentialStatus: [
          {
            id: `${revListUrl}#7`,
            type: "BitstringStatusListEntry",
            statusPurpose: "revocation",
            statusListIndex: "7",
            statusListCredential: revListUrl,
          },
          {
            id: `${suspListUrl}#9`,
            type: "BitstringStatusListEntry",
            statusPurpose: "suspension",
            statusListIndex: "9",
            statusListCredential: suspListUrl,
          },
        ],
      }),
      verificationMethodId: issuer.vmId,
      signer: issuer.signer,
    });

    // Call 1: cold miss on proof + 2 status lists
    const first = await verifier.verifyCredential(signedCred);
    expect(first.valid).toBe(true);
    expect(first.status).toBe("VALID");
    expect(first.cryptosuite).toBe("eddsa-rdfc-2022");
    expect(verifyProofSpy).toHaveBeenCalledTimes(1);
    expect(verifier.getVerificationCacheStats()).toEqual({
      proofHits: 0,
      proofMisses: 1,
      statusListHits: 0,
      statusListMisses: 2,
      proofSize: 1,
      statusListSize: 2,
    });

    // Mutate returned checks array to ensure cached value is defensively cloned
    first.checks[0]!.detail = "MUTATED_BY_CALLER";

    // Call 2: warm hit on proof AND both status lists (provider.verifyProof NOT called again)
    const second = await verifier.verifyCredential(signedCred);
    expect(second.valid).toBe(true);
    expect(second.status).toBe("VALID");
    expect(second.cryptosuite).toBe("eddsa-rdfc-2022");
    expect(second.issuerDid).toBe(issuer.did);
    expect(second.checks.some((c) => c.detail === "MUTATED_BY_CALLER")).toBe(false);
    expect(verifyProofSpy).toHaveBeenCalledTimes(1);
    expect(verifier.getVerificationCacheStats()).toEqual({
      proofHits: 1,
      proofMisses: 1,
      statusListHits: 2,
      statusListMisses: 2,
      proofSize: 1,
      statusListSize: 2,
    });

    // Suspend index 9 -> new encodedList + signature -> 0 ms staleness
    const suspendedBits = setBitstringBit(emptyBits, 9, true);
    statusLists.set(
      "sl_susp_1",
      await signStatusListCredential({
        id: suspListUrl,
        issuer,
        purpose: "suspension",
        encodedList: suspendedBits,
      }),
    );
    const suspendedRes = await verifier.verifyCredential(signedCred);
    expect(suspendedRes.valid).toBe(false);
    expect(suspendedRes.status).toBe("SUSPENDED");
    expect(verifyProofSpy).toHaveBeenCalledTimes(1); // proof still cached!

    // Revoke index 7 -> new encodedList + signature -> 0 ms staleness
    const revokedBits = setBitstringBit(emptyBits, 7, true);
    statusLists.set(
      "sl_rev_1",
      await signStatusListCredential({
        id: revListUrl,
        issuer,
        purpose: "revocation",
        encodedList: revokedBits,
      }),
    );
    const revokedRes = await verifier.verifyCredential(signedCred);
    expect(revokedRes.valid).toBe(false);
    expect(revokedRes.status).toBe("REVOKED");
    expect(verifyProofSpy).toHaveBeenCalledTimes(1);
  });

  it("caches VC-JWT and ecdsa-sd-2023 derived proofs while preserving cryptosuite and selectiveDisclosure", async () => {
    const edIssuer = makeEd25519Issuer("did:web:api.credify.test:orgs:org_jwt_1");
    const p256Issuer = makeP256Issuer("did:web:api.credify.test:orgs:org_sd_1");
    const didDocs = new Map([
      [edIssuer.did, edIssuer.didDocument()],
      [p256Issuer.did, p256Issuer.didDocument()],
    ]);
    const { verifier, verifyProofSpy } = createHarness({ didDocs });

    // 1. VC-JWT
    const jwtPayload = createObv3CredentialPayload(edIssuer.did);
    const compactJwt = await new SignJWT(jwtPayload)
      .setProtectedHeader({ alg: "EdDSA", typ: "vc+jwt", kid: edIssuer.vmId })
      .sign(edIssuer.privateKey);

    const jwt1 = await verifier.verifyCredential(compactJwt);
    const jwt2 = await verifier.verifyCredential(compactJwt);
    expect(jwt1.valid).toBe(true);
    expect(jwt2.valid).toBe(true);
    expect(jwt2.proofFormat).toBe("VC_JWT");
    expect(jwt2.issuerDid).toBe(edIssuer.did);
    expect(verifyProofSpy).toHaveBeenCalledTimes(1);
    expect(verifier.getVerificationCacheStats().proofHits).toBe(1);

    // 2. ecdsa-sd-2023 derived proof
    const sdUnsigned = createObv3CredentialPayload(p256Issuer.did);
    const baseSigned = await signDocumentEcdsaSd2023Base({
      document: sdUnsigned,
      verificationMethodId: p256Issuer.vmId,
      signer: p256Issuer.signer,
      mandatoryPointers: resolveEffectiveMandatoryPointers({ document: sdUnsigned }),
    });
    const derived = await deriveDocumentEcdsaSd2023({
      baseDocument: baseSigned.signedDocument,
      selectivePointers: ["/credentialSubject/name"],
    });

    const sd1 = await verifier.verifyCredential(derived.derivedDocument);
    const sd2 = await verifier.verifyCredential(derived.derivedDocument);
    expect(sd1.valid).toBe(true);
    expect(sd2.valid).toBe(true);
    expect(sd2.cryptosuite).toBe("ecdsa-sd-2023");
    expect(sd2.selectiveDisclosure?.isDerivedProof).toBe(true);
    expect(verifyProofSpy).toHaveBeenCalledTimes(2);
    expect(verifier.getVerificationCacheStats().proofHits).toBe(2);
  });

  it("evaluates credential and status-list temporal windows live even on L1 cache hits", async () => {
    vi.useFakeTimers();
    const baseMs = Date.parse("2026-06-01T12:00:00.000Z");
    vi.setSystemTime(baseMs);

    const issuer = makeEd25519Issuer("did:web:api.credify.test:orgs:org_time_1");
    const revListUrl = "https://api.credify.test/orgs/org_time_1/status-lists/sl_time_1";
    const statusLists = new Map<string, Record<string, unknown>>([
      [
        "sl_time_1",
        await signStatusListCredential({
          id: revListUrl,
          issuer,
          purpose: "revocation",
          encodedList: createEmptyEncodedBitstring(),
          validFrom: "2026-06-01T11:00:00.000Z",
          validUntil: "2026-06-01T12:02:00.000Z",
        }),
      ],
    ]);
    const didDocs = new Map([[issuer.did, issuer.didDocument()]]);
    const { verifier, verifyProofSpy } = createHarness({ didDocs, statusLists });

    const { signedDocument: signedCred } = await signDocumentEddsaRdfc2022({
      document: createObv3CredentialPayload(issuer.did, {
        validFrom: "2026-06-01T12:00:10.000Z",
        validUntil: "2026-06-01T12:01:00.000Z",
        credentialStatus: {
          id: `${revListUrl}#1`,
          type: "BitstringStatusListEntry",
          statusPurpose: "revocation",
          statusListIndex: "1",
          statusListCredential: revListUrl,
        },
      }),
      verificationMethodId: issuer.vmId,
      signer: issuer.signer,
    });

    // T+0s: NOT_YET_VALID (proof + status list cached)
    const rNotYet = await verifier.verifyCredential(signedCred);
    expect(rNotYet.status).toBe("NOT_YET_VALID");
    expect(verifyProofSpy).toHaveBeenCalledTimes(1);

    // T+20s: within validity window -> cache hits, now VALID!
    vi.setSystemTime(baseMs + 20_000);
    const rValid = await verifier.verifyCredential(signedCred);
    expect(rValid.valid).toBe(true);
    expect(rValid.status).toBe("VALID");
    expect(verifyProofSpy).toHaveBeenCalledTimes(1);

    // T+65s: credential validUntil passed -> proof cache hits, yet returns EXPIRED live!
    vi.setSystemTime(baseMs + 65_000);
    const rExpired = await verifier.verifyCredential(signedCred);
    expect(rExpired.valid).toBe(false);
    expect(rExpired.status).toBe("EXPIRED");
    expect(verifyProofSpy).toHaveBeenCalledTimes(1);

    // T+130s: status list validUntil passed -> status-list cache hits key check, rejects live with status_list_validity!
    vi.setSystemTime(baseMs + 130_000);
    const rExpiredList = await verifier.verifyCredential(signedCred);
    expect(rExpiredList.valid).toBe(false);
    expect(rExpiredList.status).toBe("UNTRUSTED_ISSUER");
    expect(
      rExpiredList.checks.some(
        (c) => c.name === "status_list_validity" && c.detail.includes("2026-06-01T12:02:00.000Z"),
      ),
    ).toBe(true);
  });

  it("evicts cached proof immediately on key revocation or key rotation without duplicating key fetches", async () => {
    const issuer = makeEd25519Issuer("did:web:api.credify.test:orgs:org_rot_1");
    const replacementKey = makeEd25519Issuer("did:web:api.credify.test:orgs:org_rot_1");
    const didDocs = new Map([[issuer.did, issuer.didDocument()]]);
    const { verifier, verifyProofSpy, resolvePublicKeySpy } = createHarness({ didDocs });

    const { signedDocument: signedCred } = await signDocumentEddsaRdfc2022({
      document: createObv3CredentialPayload(issuer.did),
      verificationMethodId: issuer.vmId,
      signer: issuer.signer,
    });

    // Warm cache
    expect((await verifier.verifyCredential(signedCred)).valid).toBe(true);
    expect((await verifier.verifyCredential(signedCred)).valid).toBe(true);
    expect(verifyProofSpy).toHaveBeenCalledTimes(1);

    // Case 1: Key revoked in live DID document -> immediate invalidation & zero duplicate key fetches
    didDocs.set(issuer.did, issuer.didDocument({ revoked: true }));
    resolvePublicKeySpy.mockClear();
    const afterRevoke = await verifier.verifyCredential(signedCred);
    expect(afterRevoke.valid).toBe(false);
    expect(verifyProofSpy).toHaveBeenCalledTimes(2);
    expect(resolvePublicKeySpy).toHaveBeenCalledTimes(1); // per-call memoization prevents duplicate fetch!

    // Restore active key, re-warm cache
    didDocs.set(issuer.did, issuer.didDocument());
    expect((await verifier.verifyCredential(signedCred)).valid).toBe(true);
    expect(verifier.getVerificationCacheStats().proofSize).toBe(1);

    // Case 2: Public key material replaced under same verificationMethodId -> immediate invalidation
    didDocs.set(
      issuer.did,
      issuer.didDocument({ overrideMultibase: replacementKey.publicKeyMultibase }),
    );
    resolvePublicKeySpy.mockClear();
    const afterRotate = await verifier.verifyCredential(signedCred);
    expect(afterRotate.valid).toBe(false);
    expect(afterRotate.status).toBe("INVALID_SIGNATURE");
    expect(resolvePublicKeySpy).toHaveBeenCalledTimes(1);
  });

  it("enforces bounded LRU eviction, dynamic VERIFIER_CACHE_ENABLED=false, options.skipCache, and never caches invalid proofs or corrupt bitstrings", async () => {
    const issuer = makeEd25519Issuer("did:web:api.credify.test:orgs:org_bound_1");
    const corruptListUrl = "https://api.credify.test/orgs/org_bound_1/status-lists/sl_corrupt";
    const statusLists = new Map<string, Record<string, unknown>>([
      [
        "sl_corrupt",
        await signStatusListCredential({
          id: corruptListUrl,
          issuer,
          purpose: "revocation",
          encodedList: "uNOT_VALID_GZIP_DATA!!!",
        }),
      ],
    ]);
    const didDocs = new Map([[issuer.did, issuer.didDocument()]]);
    const { verifier, verifyProofSpy } = createHarness({ didDocs, statusLists });

    verifier.clearVerificationCachesForTesting({ proofMax: 2, statusListMax: 2 });

    const creds = await Promise.all(
      [1, 2, 3].map(async (n) => {
        const { signedDocument } = await signDocumentEddsaRdfc2022({
          document: createObv3CredentialPayload(issuer.did, {
            id: `https://api.credify.test/api/public/credentials/crd-lru-${n}`,
          }),
          verificationMethodId: issuer.vmId,
          signer: issuer.signer,
        });
        return signedDocument;
      }),
    );

    // Fill LRU capacity (max=2) then insert 3rd -> evicts creds[0]
    expect((await verifier.verifyCredential(creds[0]!)).valid).toBe(true);
    expect((await verifier.verifyCredential(creds[1]!)).valid).toBe(true);
    expect((await verifier.verifyCredential(creds[2]!)).valid).toBe(true);
    expect(verifier.getVerificationCacheStats().proofSize).toBe(2);

    // creds[2] is cached (hit); creds[0] was evicted (miss)
    const callsBefore = verifyProofSpy.mock.calls.length;
    expect((await verifier.verifyCredential(creds[2]!)).valid).toBe(true);
    expect(verifyProofSpy).toHaveBeenCalledTimes(callsBefore);
    expect((await verifier.verifyCredential(creds[0]!)).valid).toBe(true);
    expect(verifyProofSpy).toHaveBeenCalledTimes(callsBefore + 1);

    // options.skipCache=true bypasses cache
    const callsBeforeSkip = verifyProofSpy.mock.calls.length;
    expect((await verifier.verifyCredential(creds[0]!, { skipCache: true })).valid).toBe(true);
    expect(verifyProofSpy).toHaveBeenCalledTimes(callsBeforeSkip + 1);

    // Dynamic VERIFIER_CACHE_ENABLED=false bypasses cache immediately
    process.env.VERIFIER_CACHE_ENABLED = "false";
    const callsBeforeEnvOff = verifyProofSpy.mock.calls.length;
    expect((await verifier.verifyCredential(creds[0]!)).valid).toBe(true);
    expect(verifyProofSpy).toHaveBeenCalledTimes(callsBeforeEnvOff + 1);
    delete process.env.VERIFIER_CACHE_ENABLED;

    // Tampered credential is never cached
    verifier.clearVerificationCachesForTesting();
    const tampered = structuredClone(creds[0]!);
    tampered.name = "Tampered Title";
    const badRes = await verifier.verifyCredential(tampered);
    expect(badRes.valid).toBe(false);
    expect(badRes.status).toBe("INVALID_SIGNATURE");
    expect(verifier.getVerificationCacheStats().proofSize).toBe(0);

    // Corrupt bitstring fails closed without poisoning statusListCache
    const { signedDocument: credWithCorruptList } = await signDocumentEddsaRdfc2022({
      document: createObv3CredentialPayload(issuer.did, {
        credentialStatus: {
          id: `${corruptListUrl}#0`,
          type: "BitstringStatusListEntry",
          statusPurpose: "revocation",
          statusListIndex: "0",
          statusListCredential: corruptListUrl,
        },
      }),
      verificationMethodId: issuer.vmId,
      signer: issuer.signer,
    });
    const corruptRes = await verifier.verifyCredential(credWithCorruptList);
    expect(corruptRes.valid).toBe(false);
    expect(corruptRes.status).toBe("UNTRUSTED_ISSUER");
    expect(verifier.getVerificationCacheStats().statusListSize).toBe(0);
  });

  it("resets recorded keys on dual-proof status-list fallback (failed EdDSA -> valid ecdsa-rdfc-2019) and expires cached entries past TTL", async () => {
    vi.useFakeTimers();
    const baseMs = Date.parse("2026-06-01T12:00:00.000Z");
    vi.setSystemTime(baseMs);

    const did = "did:web:api.credify.test:orgs:org_dual_1";
    const edIssuer = makeEd25519Issuer(did, "ed-1");
    const p256Issuer = makeP256Issuer(did, "p256-1");
    let edRevoked = false;
    let p256Revoked = false;
    const buildCombinedDidDoc = () => ({
      "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
      id: did,
      verificationMethod: [
        {
          id: edIssuer.vmId,
          type: "Multikey",
          controller: did,
          publicKeyMultibase: edIssuer.publicKeyMultibase,
          ...(edRevoked ? { revoked: "2026-06-01T00:00:00.000Z" } : {}),
        },
        {
          id: p256Issuer.vmId,
          type: "Multikey",
          controller: did,
          publicKeyMultibase: p256Issuer.publicKeyMultibase,
          ...(p256Revoked ? { revoked: "2026-06-01T00:00:00.000Z" } : {}),
        },
      ],
      assertionMethod: [edIssuer.vmId, p256Issuer.vmId],
    });

    const revListUrl = "https://api.credify.test/orgs/org_dual_1/status-lists/sl_dual_1";
    const unsignedList: Record<string, unknown> = {
      "@context": [W3C_VC_V2_CONTEXT_URL],
      id: revListUrl,
      type: ["VerifiableCredential", "BitstringStatusListCredential"],
      issuer: did,
      validFrom: "2026-01-01T00:00:00.000Z",
      credentialSubject: {
        id: `${revListUrl}#list`,
        type: "BitstringStatusList",
        statusPurpose: "revocation",
        encodedList: createEmptyEncodedBitstring(),
      },
    };

    // First proof: tampered EdDSA proof (fails verification, triggers fallback)
    const { signedDocument: edSignedList } = await signDocumentEddsaRdfc2022({
      document: unsignedList,
      verificationMethodId: edIssuer.vmId,
      signer: edIssuer.signer,
    });
    const invalidEdProof = {
      ...(edSignedList.proof as Record<string, unknown>),
      proofValue: `z${encodeBase58Btc(Buffer.alloc(64, 0xaa))}`,
    };

    // Second proof: genuine ecdsa-rdfc-2019 proof signed with p256Issuer
    const proofOptions: Record<string, unknown> = {
      "@context": unsignedList["@context"],
      type: "DataIntegrityProof",
      cryptosuite: "ecdsa-rdfc-2019",
      created: "2026-06-01T12:00:00Z",
      verificationMethod: p256Issuer.vmId,
      proofPurpose: "assertionMethod",
    };
    const rdfCanonizeRuntime = ("default" in rdfCanonize && rdfCanonize.default
      ? rdfCanonize.default
      : rdfCanonize) as unknown as {
      canonize: (
        input: string,
        options: { algorithm: "RDFC-1.0"; inputFormat: string; format: string },
      ) => Promise<string>;
    };
    const canonize = async (doc: Record<string, unknown>): Promise<string> => {
      const nquads = await jsonld.toRDF(doc, {
        documentLoader: offlineDocumentLoader,
        format: "application/n-quads",
      });
      return rdfCanonizeRuntime.canonize(nquads, {
        algorithm: "RDFC-1.0",
        inputFormat: "application/n-quads",
        format: "application/n-quads",
      });
    };
    const canonicalProofOpts = await canonize(proofOptions);
    const canonicalDoc = await canonize(unsignedList);
    const hashPayload = Buffer.concat([
      createHash("sha256").update(canonicalProofOpts, "utf8").digest(),
      createHash("sha256").update(canonicalDoc, "utf8").digest(),
    ]);
    const sigBytes = sign("sha256", hashPayload, {
      key: p256Issuer.privateKey,
      dsaEncoding: "ieee-p1363",
    });
    const validEcdsaProof = {
      type: "DataIntegrityProof",
      cryptosuite: "ecdsa-rdfc-2019",
      created: "2026-06-01T12:00:00Z",
      verificationMethod: p256Issuer.vmId,
      proofPurpose: "assertionMethod",
      proofValue: `z${encodeBase58Btc(sigBytes)}`,
    };

    const dualProofList: Record<string, unknown> = {
      ...unsignedList,
      proof: [invalidEdProof, validEcdsaProof],
    };

    // Sign the credential itself with an independent active EdDSA issuer so revoking edIssuer only affects the status list's failed proof
    const credIssuer = makeEd25519Issuer("did:web:api.credify.test:orgs:org_cred_dual");
    const didDocs = new Map<string, Record<string, unknown>>([
      [did, buildCombinedDidDoc()],
      [credIssuer.did, credIssuer.didDocument()],
    ]);
    const statusLists = new Map<string, Record<string, unknown>>([["sl_dual_1", dualProofList]]);
    const { verifier, verifyProofSpy } = createHarness({ didDocs, statusLists });

    verifier.clearVerificationCachesForTesting({ ttlMs: 1_000 });

    const { signedDocument: signedCred } = await signDocumentEddsaRdfc2022({
      document: createObv3CredentialPayload(credIssuer.did, {
        credentialStatus: {
          id: `${revListUrl}#2`,
          type: "BitstringStatusListEntry",
          statusPurpose: "revocation",
          statusListIndex: "2",
          statusListCredential: revListUrl,
        },
      }),
      verificationMethodId: credIssuer.vmId,
      signer: credIssuer.signer,
    });

    // 1. Cold verify: falls back from failed EdDSA to valid ecdsa-rdfc-2019 and caches status list
    const r1 = await verifier.verifyCredential(signedCred);
    expect(r1.valid).toBe(true);
    expect(verifier.getVerificationCacheStats()).toMatchObject({
      statusListHits: 0,
      statusListMisses: 1,
      statusListSize: 1,
    });

    // 2. Revoking the FAILED EdDSA key does NOT invalidate the cached status list (recorded key refs were reset)
    edRevoked = true;
    didDocs.set(did, buildCombinedDidDoc());
    const r2 = await verifier.verifyCredential(signedCred);
    expect(r2.valid).toBe(true);
    expect(verifier.getVerificationCacheStats().statusListHits).toBe(1);

    // 3. Advance time past ttlMs (1_000 ms) -> both proof & status-list entries expire and recompute
    vi.setSystemTime(baseMs + 1_500);
    const callsBeforeExpiry = verifyProofSpy.mock.calls.length;
    const r3 = await verifier.verifyCredential(signedCred);
    expect(r3.valid).toBe(true);
    expect(verifyProofSpy).toHaveBeenCalledTimes(callsBeforeExpiry + 1);
    expect(verifier.getVerificationCacheStats().statusListMisses).toBe(2);

    // 4. Revoking the WINNING P-256 key immediately invalidates the cached status list
    p256Revoked = true;
    didDocs.set(did, buildCombinedDidDoc());
    const r4 = await verifier.verifyCredential(signedCred);
    expect(r4.valid).toBe(false);
    expect(r4.status).toBe("UNTRUSTED_ISSUER");
  });
});
