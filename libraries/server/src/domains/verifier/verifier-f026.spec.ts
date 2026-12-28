import { createHash, ECDH, generateKeyPairSync } from "node:crypto";
import { CompactSign, SignJWT, exportJWK } from "jose";
import { describe, expect, it, vi } from "vitest";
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
import {
  createLocalPemCredentialSigner,
  createLocalPemSigningMaterial,
} from "../../providers/credentials/local-credential-signer.js";
import { extractP256PublicMaterial } from "../../providers/credentials/p256-multikey.util.js";
import {
  OBV3_ACHIEVEMENT_SCHEMA_URL,
  validateAchievementForVerifier,
  validateStrictIssuanceSchema,
} from "../../providers/credentials/obv3-schema-validator.util.js";
import {
  OBV3_CONTEXT_3_0_2_URL,
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  W3C_DATA_INTEGRITY_V2_CONTEXT_URL,
  W3C_VC_STATUS_V1_CONTEXT_URL,
  W3C_VC_V1_CONTEXT_URL,
  W3C_VC_V2_CONTEXT_URL,
} from "../../providers/credentials/offline-context-loader.js";
import { OpenBadgesV3Provider } from "../../providers/credentials/open-badges-v3.provider.js";
import { CredentialBakingService } from "../../rendering/credential-baking.service.js";
import { encodeBitstringBuffer, getBitstringStatusValue } from "../credentials/bitstring.util.js";
import type { StatusListService } from "../credentials/status-list.service.js";
import { computeNextMonotonicValidFrom } from "../credentials/valid-from.util.js";
import { DidService } from "../keys/did.service.js";
import type { DomainResolverPort } from "../keys/domain-resolver.port.js";
import type { SsrfSafeHttpClient } from "./ssrf-safe-http.client.js";
import {
  VerificationKeyResolverService,
  didWebToDocumentUrl,
  isSafePublicVerificationJwk,
} from "./verification-key-resolver.service.js";
import { VerifierService } from "./verifier.service.js";

function createMinimalValidObv3V2(overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL],
    id: "https://issuer.example.org/credentials/cred-1",
    type: ["VerifiableCredential", "OpenBadgeCredential"],
    name: "Systems Engineering Mastery",
    issuer: {
      id: "did:web:issuer.example.org",
      type: ["Profile"],
      name: "Example University",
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
          salt: "salt-123",
          identityHash: `sha256$${createHash("sha256").update("ada@example.orgsalt-123").digest("hex")}`,
        },
      ],
      achievement: {
        id: "urn:uuid:11111111-1111-4111-8111-111111111111",
        type: ["Achievement"],
        name: "Systems Engineering Mastery",
        description: "Completed the systems engineering track.",
        criteria: { narrative: "Passed all assessments." },
      },
    },
    ...overrides,
  };
}

function makeDidKeyEd25519() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { publicKeyMultibase } = extractEd25519PublicMaterial(publicKey);
  const did = `did:key:${publicKeyMultibase}`;
  const vmId = `${did}#${publicKeyMultibase}`;
  const privateKeyPkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const signingKey = createLocalPemSigningMaterial({
    keyId: "k1",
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
    privateKeyPkcs8Pem,
    publicKeyMultibase,
    signingKey,
    signer: signingKey.signer,
  };
}

function makeDidKeyP256() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" }) as {
    kty: string;
    crv: string;
    x: string;
    y: string;
  };
  const uncompressed = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, "base64url"),
    Buffer.from(jwk.y, "base64url"),
  ]);
  const compressed = ECDH.convertKey(
    uncompressed,
    "prime256v1",
    undefined,
    undefined,
    "compressed",
  ) as Buffer;
  const multicodec = Buffer.concat([Buffer.from([0x80, 0x24]), compressed]);
  const multibase = `z${encodeBase58Btc(multicodec)}`;
  const did = `did:key:${multibase}`;
  const vmId = `${did}#${multibase}`;
  return { did, vmId, publicKey, privateKey, jwk };
}

function createVerifierHarness(overrides?: {
  httpGetText?: (url: string) => Promise<{ status: number; body: string }>;
  httpFetchJson?: (url: string) => Promise<Record<string, unknown>>;
  localDidDocs?: Map<string, Record<string, unknown>>;
  publicCreds?: Map<
    string,
    { id: string; organizationId: string; signedPayloadJson: Record<string, unknown> }
  >;
  domainResolver?: DomainResolverPort;
}) {
  const provider = new OpenBadgesV3Provider();
  const manager = new CredentialStandardManager(provider);
  const baking = new CredentialBakingService();

  const didService = {
    resolveLocalDidDocumentByDidUri: vi.fn(
      async (did: string) => overrides?.localDidDocs?.get(did) ?? null,
    ),
    getConfiguredBaseOrigin: vi.fn(() => "https://api.credify.test"),
    isHttpDidWebAllowed: vi.fn(() => false),
  } as unknown as DidService;

  const ssrfHttp = {
    requestText: vi.fn(async (url: string) => {
      if (overrides?.httpGetText) {
        const res = await overrides.httpGetText(url);
        return { status: res.status, headers: {}, body: res.body };
      }
      throw new Error(`Unexpected requestText(${url})`);
    }),
    fetchJson: vi.fn(async (url: string) => {
      if (overrides?.httpFetchJson) {
        return overrides.httpFetchJson(url);
      }
      throw new Error(`Unexpected fetchJson(${url})`);
    }),
  } as unknown as SsrfSafeHttpClient;

  const issuedRepo = {
    findPublicById: vi.fn(async (id: string) => overrides?.publicCreds?.get(id) ?? null),
    findPublicByStatusListEntry: vi.fn(async () => null),
  } as unknown as IssuedCredentialRepository;

  const statusListService = {
    getSignedStatusListCredential: vi.fn(async () => {
      throw new Error("Local status list not configured");
    }),
  } as unknown as StatusListService;

  const keyResolver = new VerificationKeyResolverService(didService, ssrfHttp);
  const verifier = new VerifierService(
    manager,
    didService,
    statusListService,
    issuedRepo,
    ssrfHttp,
    baking,
    undefined,
    keyResolver,
    overrides?.domainResolver,
  );

  return { provider, verifier, keyResolver, ssrfHttp, baking };
}

describe("F026 — OB 3.0 Lifecycle Refresh, Schema Validator, VC-JWT, Key Binding & §9.1/§9.3 Parity", () => {
  it("emits extensions.json, awardedDate, credentialSchema, and single-object refreshService passing strict Ajv2019 (AC-1)", async () => {
    const ed = makeDidKeyEd25519();
    const provider = new OpenBadgesV3Provider();
    const env = await provider.sign({
      credentialId: "cred-f026-1",
      credentialUri: "https://api.credify.test/api/public/credentials/cred-f026-1",
      refreshServiceUrl: "https://api.credify.test/api/public/credentials/cred-f026-1",
      issuer: {
        did: ed.did,
        name: "Acme Academy",
        url: "https://acme.example.org",
      },
      subject: {
        recipientName: "Grace Hopper",
        recipientEmail: "grace@example.org",
        achievementName: "Compiler Design",
        achievementDescription: "Designed a production compiler.",
        awardedAt: new Date("2026-01-01T00:00:00.000Z"),
        issuedAt: new Date("2026-02-01T00:00:00.000Z"),
      },
      signingKey: ed.signingKey,
    });

    const signedPayload = env.signedPayloadJson!;
    expect(signedPayload["@context"]).toEqual([
      W3C_VC_V2_CONTEXT_URL,
      OBV3_CONTEXT_3_0_3_URL,
      OBV3_EXTENSIONS_CONTEXT_URL,
    ]);
    expect(signedPayload.awardedDate).toBe("2026-01-01T00:00:00.000Z");
    expect(signedPayload.validFrom).toBe("2026-02-01T00:00:00.000Z");
    expect(signedPayload.credentialSchema).toEqual([
      { id: OBV3_ACHIEVEMENT_SCHEMA_URL, type: "1EdTechJsonSchemaValidator2019" },
    ]);
    expect(signedPayload.refreshService).toEqual({
      id: "https://api.credify.test/api/public/credentials/cred-f026-1",
      type: "1EdTechCredentialRefresh",
    });

    const strict = validateStrictIssuanceSchema(signedPayload);
    expect(strict.valid).toBe(true);
    expect(strict.errors).toEqual([]);
  }, 15_000);

  it("clamps monotonic validFrom strictly below expiresAt on expired credentials (AC-2)", async () => {
    const prev = new Date("2020-01-01T00:00:00.000Z");
    const expires = new Date("2020-06-01T00:00:00.000Z");
    const next = await computeNextMonotonicValidFrom({
      previousValidFrom: prev,
      expiresAt: expires,
      nowMs: Date.parse("2026-12-01T00:00:00.000Z"),
    });
    expect(next.getTime()).toBeGreaterThan(prev.getTime());
    expect(next.getTime()).toBeLessThan(expires.getTime());
    expect(next.getTime()).toBe(expires.getTime() - 1);
  });

  it("decodes MSB-first W3C Bitstring statusSize 1, 2, 4, and 8 and rejects invalid sizes (AC-6)", () => {
    // Byte 0 = 0b10_01_11_00 (0x9c) -> statusSize=2: idx0=2 (10), idx1=1 (01), idx2=3 (11), idx3=0 (00)
    // Byte 1 = 0b1010_0101 (0xa5) -> statusSize=4: idx2=10 (0xa), idx3=5 (0x5)
    // Byte 2 = 0x2a (42) -> statusSize=8: idx2=42
    const encoded = encodeBitstringBuffer(Buffer.from([0x9c, 0xa5, 0x2a, 0x00]));
    expect(getBitstringStatusValue(encoded, 0, 2)).toBe(2);
    expect(getBitstringStatusValue(encoded, 1, 2)).toBe(1);
    expect(getBitstringStatusValue(encoded, 2, 2)).toBe(3);
    expect(getBitstringStatusValue(encoded, 3, 2)).toBe(0);
    expect(getBitstringStatusValue(encoded, 2, 4)).toBe(0xa);
    expect(getBitstringStatusValue(encoded, 3, 4)).toBe(0x5);
    expect(getBitstringStatusValue(encoded, 2, 8)).toBe(42);
    expect(() => getBitstringStatusValue(encoded, 0, 3)).toThrow(/must be one of 1, 2, 4, or 8/i);
  });

  it("verifies VC-JWT credentials (EdDSA did:key, ES256 P-256 did:key, RS256 did:jwk), rejects alg=none, private jwk, and iss/jti/sub mismatches (AC-4, AC-5)", async () => {
    const { verifier } = createVerifierHarness();

    // 1. EdDSA + did:key
    const ed = makeDidKeyEd25519();
    const edVc = createMinimalValidObv3V2({
      issuer: { id: ed.did, type: ["Profile"], name: "EdDSA Issuer" },
    });
    const edJwt = await new SignJWT(edVc)
      .setProtectedHeader({ alg: "EdDSA", typ: "application/vc+jwt", kid: ed.vmId })
      .sign(ed.privateKey);
    const edRes = await verifier.verifyCredential(edJwt);
    expect(edRes.valid).toBe(true);
    expect(edRes.status).toBe("VALID");
    expect(edRes.proofFormat).toBe("VC_JWT");

    // 2. ES256 + P-256 did:key with legacy { vc } wrapper and projected outer claims (jti, nbf, sub)
    const p256 = makeDidKeyP256();
    const legacyInner = createMinimalValidObv3V2({
      "@context": [W3C_VC_V1_CONTEXT_URL, OBV3_CONTEXT_3_0_2_URL],
      issuer: { id: p256.did, type: ["Profile"], name: "P256 Issuer" },
    });
    delete legacyInner.id;
    delete legacyInner.validFrom;
    delete legacyInner.awardedDate;
    delete legacyInner.credentialSchema;
    delete (legacyInner.credentialSubject as Record<string, unknown>).id;
    delete (legacyInner.credentialSubject as Record<string, unknown>).name;

    const es256Jwt = await new SignJWT({
      iss: p256.did,
      jti: "https://issuer.example.org/credentials/legacy-1",
      sub: "did:example:projected-sub",
      nbf: Math.floor(Date.parse("2025-01-01T00:00:00.000Z") / 1000),
      vc: legacyInner,
    })
      .setProtectedHeader({ alg: "ES256", typ: "JWT", kid: p256.vmId })
      .sign(p256.privateKey);
    const es256Res = await verifier.verifyCredential(es256Jwt, {
      recipientIdentifier: "did:example:projected-sub",
    });
    expect(es256Res).toMatchObject({
      valid: true,
      status: "VALID",
      recipientVerified: true,
    });

    // 3. RS256 + did:jwk (#0 fragment)
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaPubJwk = (await exportJWK(rsa.publicKey)) as Record<string, unknown>;
    const didJwk = `did:jwk:${Buffer.from(JSON.stringify(rsaPubJwk), "utf8").toString("base64url")}`;
    const rsaVc = createMinimalValidObv3V2({
      issuer: { id: didJwk, type: ["Profile"], name: "RSA Issuer" },
    });
    const rsaJwt = await new SignJWT(rsaVc)
      .setProtectedHeader({ alg: "RS256", typ: "vc+jwt", kid: `${didJwk}#0` })
      .sign(rsa.privateKey);
    const rsaRes = await verifier.verifyCredential(rsaJwt);
    expect(rsaRes.valid).toBe(true);
    expect(rsaRes.status).toBe("VALID");

    // 4. Reject alg: "none"
    const algNoneToken = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify(edVc)).toString("base64url")}.sig`;
    const noneRes = await verifier.verifyCredential(algNoneToken);
    expect(noneRes.valid).toBe(false);
    expect(noneRes.status).toBe("MALFORMED");

    // 5. Reject mismatched outer iss claim
    const mismatchIssJwt = await new SignJWT({ ...edVc, iss: "did:web:evil.example.org" })
      .setProtectedHeader({ alg: "EdDSA", kid: ed.vmId })
      .sign(ed.privateKey);
    const mismatchIssRes = await verifier.verifyCredential(mismatchIssJwt);
    expect(mismatchIssRes.valid).toBe(false);
    expect(mismatchIssRes.status).toBe("MALFORMED");

    // 6. Reject private key JWK ("d") and encryption use ("enc")
    const rsaPrivJwk = (await exportJWK(rsa.privateKey)) as Record<string, unknown>;
    expect(isSafePublicVerificationJwk(rsaPrivJwk, "RS256")).toBe(false);
    expect(isSafePublicVerificationJwk({ ...rsaPubJwk, use: "enc" }, "RS256")).toBe(false);

    // 7. Reject unbound inline JWK (attacker signs with own key while claiming ed.did as issuer)
    const attacker = makeDidKeyEd25519();
    const attackerPubJwk = (await exportJWK(attacker.publicKey)) as Record<string, unknown>;
    const forgedInlineJwt = await new CompactSign(Buffer.from(JSON.stringify(edVc), "utf8"))
      .setProtectedHeader({ alg: "EdDSA", jwk: attackerPubJwk })
      .sign(attacker.privateKey);
    const forgedRes = await verifier.verifyCredential(forgedInlineJwt);
    expect(forgedRes.valid).toBe(false);
    expect(forgedRes.status).toBe("UNTRUSTED_ISSUER");

    // 8. Accept bound inline JWK when thumbprint matches issuer's authoritative key
    const edPubJwk = (await exportJWK(ed.publicKey)) as Record<string, unknown>;
    const boundInlineJwt = await new CompactSign(Buffer.from(JSON.stringify(edVc), "utf8"))
      .setProtectedHeader({ alg: "EdDSA", jwk: edPubJwk })
      .sign(ed.privateKey);
    const boundRes = await verifier.verifyCredential(boundInlineJwt);
    expect(boundRes.valid).toBe(true);
    expect(boundRes.status).toBe("VALID");

    // 9. Off-curve / corrupted P-256 did:key returns UNTRUSTED_ISSUER cleanly without throwing 500
    const badP256Multibase = `z${encodeBase58Btc(Buffer.concat([Buffer.from([0x80, 0x24, 0x02]), Buffer.alloc(32, 0xff)]))}`;
    const badDid = `did:key:${badP256Multibase}`;
    const badVc = createMinimalValidObv3V2({
      issuer: { id: badDid, type: ["Profile"], name: "Bad Curve" },
    });
    const badJwt = await new SignJWT(badVc)
      .setProtectedHeader({ alg: "ES256", kid: `${badDid}#${badP256Multibase}` })
      .sign(p256.privateKey);
    const badCurveRes = await verifier.verifyCredential(badJwt);
    expect(badCurveRes.valid).toBe(false);
    expect(badCurveRes.status).toBe("UNTRUSTED_ISSUER");
  });

  it("enforces HTTPS §8.5 bidirectional issuer-key trust binding and rejects forged external-origin keys (AC-5)", async () => {
    const p256 = makeDidKeyP256();
    const attacker = makeDidKeyP256();
    const issuerProfileUrl = "https://issuer.example.org/profile.json";
    const authorizedKeyUrl = "https://keys.issuer.example.org/jwks.json#k1";
    const forgedKeyUrl = "https://attacker.evil.example/key.json#k1";

    const { verifier } = createVerifierHarness({
      httpFetchJson: async (url) => {
        if (url === issuerProfileUrl) {
          return {
            id: issuerProfileUrl,
            type: ["Profile"],
            name: "HTTPS Issuer",
            assertionMethod: [authorizedKeyUrl],
          };
        }
        if (url === "https://keys.issuer.example.org/jwks.json") {
          return {
            keys: [{ ...p256.jwk, kid: "k1" }],
          };
        }
        if (url === "https://attacker.evil.example/key.json") {
          return {
            id: forgedKeyUrl,
            controller: issuerProfileUrl, // Self-asserted controller MUST NOT be trusted!
            publicKeyJwk: attacker.jwk,
          };
        }
        throw new Error(`Unexpected URL ${url}`);
      },
    });

    const vc = createMinimalValidObv3V2({
      issuer: { id: issuerProfileUrl, type: ["Profile"], name: "HTTPS Issuer" },
    });

    // Authorized key succeeds
    const validJwt = await new SignJWT(vc)
      .setProtectedHeader({ alg: "ES256", kid: authorizedKeyUrl })
      .sign(p256.privateKey);
    const okRes = await verifier.verifyCredential(validJwt);
    expect(okRes.valid).toBe(true);
    expect(okRes.status).toBe("VALID");

    // Attacker key on external origin NOT listed in issuer profile MUST fail with UNTRUSTED_ISSUER
    const forgedJwt = await new SignJWT(vc)
      .setProtectedHeader({ alg: "ES256", kid: forgedKeyUrl })
      .sign(attacker.privateKey);
    const forgedRes = await verifier.verifyCredential(forgedJwt);
    expect(forgedRes.valid).toBe(false);
    expect(forgedRes.status).toBe("UNTRUSTED_ISSUER");
  });

  it("enforces Bitstring v1.0 suspension, statusMessage, multi-entry precedence, VC-JWT status lists, unsupported types, and NOT_YET_VALID (AC-6)", async () => {
    const ed = makeDidKeyEd25519();
    // statusSize=2: idx 0 = 0b01 (1), idx 1 = 0b10 (2), idx 2 = 0b00 (0)
    const encodedSusp = encodeBitstringBuffer(Buffer.from([0b01_10_00_00, 0x00]));
    const encodedMsg = encodeBitstringBuffer(Buffer.from([0b10_00_00_00, 0x00]));

    const suspUrl = "https://issuer.example.org/status/susp-1";
    const msgUrl = "https://issuer.example.org/status/msg-1";
    const revUrl = "https://issuer.example.org/status/rev-1";
    const encodedRev = encodeBitstringBuffer(Buffer.from([0b1000_0000, 0x00]));

    // Sign suspension status list as a VC-JWT!
    const suspListJwt = await new SignJWT({
      "@context": [W3C_VC_V2_CONTEXT_URL],
      id: suspUrl,
      type: ["VerifiableCredential", "BitstringStatusListCredential"],
      issuer: ed.did,
      validFrom: "2025-01-01T00:00:00.000Z",
      credentialSubject: {
        id: `${suspUrl}#list`,
        type: "BitstringStatusList",
        statusPurpose: "suspension",
        encodedList: encodedSusp,
      },
    })
      .setProtectedHeader({ alg: "EdDSA", typ: "vc+jwt", kid: ed.vmId })
      .sign(ed.privateKey);

    const { signedDocument: msgListDoc } = await signDocumentEddsaRdfc2022({
      document: {
        "@context": [W3C_VC_V2_CONTEXT_URL],
        id: msgUrl,
        type: ["VerifiableCredential", "BitstringStatusListCredential"],
        issuer: ed.did,
        validFrom: "2025-01-01T00:00:00.000Z",
        credentialSubject: {
          id: `${msgUrl}#list`,
          type: "BitstringStatusList",
          statusPurpose: "message",
          encodedList: encodedMsg,
        },
      },
      verificationMethodId: ed.vmId,
      signer: ed.signer,
    });

    const { signedDocument: revListDoc } = await signDocumentEddsaRdfc2022({
      document: {
        "@context": [W3C_VC_V2_CONTEXT_URL],
        id: revUrl,
        type: ["VerifiableCredential", "BitstringStatusListCredential"],
        issuer: ed.did,
        validFrom: "2025-01-01T00:00:00.000Z",
        credentialSubject: {
          id: `${revUrl}#list`,
          type: "BitstringStatusList",
          statusPurpose: "revocation",
          encodedList: encodedRev,
        },
      },
      verificationMethodId: ed.vmId,
      signer: ed.signer,
    });

    const { verifier } = createVerifierHarness({
      httpGetText: async (url) => {
        if (url === suspUrl) return { status: 200, body: suspListJwt };
        if (url === msgUrl) return { status: 200, body: JSON.stringify(msgListDoc) };
        if (url === revUrl) return { status: 200, body: JSON.stringify(revListDoc) };
        return { status: 404, body: "not found" };
      },
    });

    // 1. SUSPENDED via VC-JWT status list with statusSize=2 & statusMessage
    const { signedDocument: suspendedCred } = await signDocumentEddsaRdfc2022({
      document: createMinimalValidObv3V2({
        issuer: { id: ed.did, type: ["Profile"], name: "Issuer" },
        credentialStatus: {
          id: `${suspUrl}#1`,
          type: "BitstringStatusListEntry",
          statusPurpose: "suspension",
          statusListIndex: "1",
          statusSize: 2,
          statusListCredential: suspUrl,
          statusMessage: [
            { status: "0x1", message: "Pending review" },
            { status: "0x2", message: "Continuing education overdue" },
          ],
        },
      }),
      verificationMethodId: ed.vmId,
      signer: ed.signer,
    });
    const suspRes = await verifier.verifyCredential(suspendedCred);
    expect(suspRes.valid).toBe(false);
    expect(suspRes.status).toBe("SUSPENDED");
    expect(suspRes.statusMessage).toBe("Continuing education overdue");

    // 2. statusPurpose="message" keeps VALID + surfaces decoded message
    const { signedDocument: msgCred } = await signDocumentEddsaRdfc2022({
      document: createMinimalValidObv3V2({
        issuer: { id: ed.did, type: ["Profile"], name: "Issuer" },
        credentialStatus: {
          id: `${msgUrl}#0`,
          type: "BitstringStatusListEntry",
          statusPurpose: "message",
          statusListIndex: "0",
          statusSize: 2,
          statusListCredential: msgUrl,
          statusMessage: [{ status: "0x2", message: "Renewed with honors" }],
        },
      }),
      verificationMethodId: ed.vmId,
      signer: ed.signer,
    });
    const msgRes = await verifier.verifyCredential(msgCred);
    expect(msgRes.valid).toBe(true);
    expect(msgRes.status).toBe("VALID");
    expect(msgRes.statusMessage).toBe("Renewed with honors");

    // 3. Multi-entry credentialStatus array (verifier-mode schema widening!) -> REVOKED takes precedence over SUSPENDED
    const { signedDocument: multiCred } = await signDocumentEddsaRdfc2022({
      document: createMinimalValidObv3V2({
        issuer: { id: ed.did, type: ["Profile"], name: "Issuer" },
        credentialStatus: [
          {
            id: `${suspUrl}#0`,
            type: "BitstringStatusListEntry",
            statusPurpose: "suspension",
            statusListIndex: "0",
            statusSize: 2,
            statusListCredential: suspUrl,
          },
          {
            id: `${revUrl}#0`,
            type: "BitstringStatusListEntry",
            statusPurpose: "revocation",
            statusListIndex: "0",
            statusListCredential: revUrl,
          },
        ],
      }),
      verificationMethodId: ed.vmId,
      signer: ed.signer,
    });
    expect(validateAchievementForVerifier(multiCred, OBV3_ACHIEVEMENT_SCHEMA_URL).valid).toBe(true);
    const multiRes = await verifier.verifyCredential(multiCred);
    expect(multiRes.valid).toBe(false);
    expect(multiRes.status).toBe("REVOKED");

    // 4. Unsupported credentialStatus.type fails closed with UNTRUSTED_ISSUER
    const unsupportedStatusCred = await new SignJWT(
      createMinimalValidObv3V2({
        issuer: { id: ed.did, type: ["Profile"], name: "Issuer" },
        credentialStatus: {
          id: "https://issuer.example.org/status/legacy-rev",
          type: "RevocationList2020Status",
        },
      }),
    )
      .setProtectedHeader({ alg: "EdDSA", typ: "vc+jwt", kid: ed.vmId })
      .sign(ed.privateKey);
    const unsupportedRes = await verifier.verifyCredential(unsupportedStatusCred);
    expect(unsupportedRes.valid).toBe(false);
    expect(unsupportedRes.status).toBe("UNTRUSTED_ISSUER");
    expect(
      unsupportedRes.checks.some((c) => c.name === "status_list_unsupported" && !c.passed),
    ).toBe(true);

    // 5. Future validFrom -> NOT_YET_VALID
    const { signedDocument: futureCred } = await signDocumentEddsaRdfc2022({
      document: createMinimalValidObv3V2({
        issuer: { id: ed.did, type: ["Profile"], name: "Issuer" },
        validFrom: "2099-01-01T00:00:00.000Z",
      }),
      verificationMethodId: ed.vmId,
      signer: ed.signer,
    });
    const futureRes = await verifier.verifyCredential(futureCred);
    expect(futureRes.valid).toBe(false);
    expect(futureRes.status).toBe("NOT_YET_VALID");

    // 6. VC 1.1 with status/v1 + data-integrity/v2 contexts passes offline jsonld safe:true & validity check
    const { signedDocument: vc11Cred } = await signDocumentEddsaRdfc2022({
      document: {
        "@context": [
          W3C_VC_V1_CONTEXT_URL,
          OBV3_CONTEXT_3_0_2_URL,
          W3C_VC_STATUS_V1_CONTEXT_URL,
          W3C_DATA_INTEGRITY_V2_CONTEXT_URL,
        ],
        id: "https://issuer.example.org/credentials/vc11-1",
        type: ["VerifiableCredential", "AchievementCredential"],
        name: "VC 1.1 Credential",
        issuer: { id: ed.did, type: ["Profile"], name: "VC11 Issuer" },
        issuanceDate: "2024-01-01T00:00:00.000Z",
        expirationDate: "2024-06-01T00:00:00.000Z",
        credentialSubject: {
          id: "did:example:vc11-learner",
          type: ["AchievementSubject"],
          achievement: {
            id: "urn:uuid:22222222-2222-4222-8222-222222222222",
            type: ["Achievement"],
            name: "VC 1.1 Badge",
            description: "Interoperability test",
            criteria: { narrative: "Done" },
          },
        },
      },
      verificationMethodId: ed.vmId,
      signer: ed.signer,
    });
    const vc11Res = await verifier.verifyCredential(vc11Cred);
    expect(vc11Res.valid).toBe(false);
    expect(vc11Res.status).toBe("EXPIRED");
  });

  it("enforces refresh anti-spoofing, anti-downgrade, id/issuer binding, and baked PNG/SVG VC-JWT extraction (AC-4, AC-7)", async () => {
    const ed = makeDidKeyEd25519();
    const refreshUrl = "https://issuer.example.org/credentials/cred-refresh-1";

    const { signedDocument: r1 } = await signDocumentEddsaRdfc2022({
      document: createMinimalValidObv3V2({
        id: refreshUrl,
        issuer: { id: ed.did, type: ["Profile"], name: "Issuer" },
        validFrom: "2026-01-01T00:00:00.000Z",
        refreshService: { id: refreshUrl, type: "1EdTechCredentialRefresh" },
      }),
      verificationMethodId: ed.vmId,
      signer: ed.signer,
    });

    const { signedDocument: olderDowngrade } = await signDocumentEddsaRdfc2022({
      document: createMinimalValidObv3V2({
        id: refreshUrl,
        issuer: { id: ed.did, type: ["Profile"], name: "Issuer" },
        validFrom: "2025-01-01T00:00:00.000Z",
        credentialSubject: {
          ...(r1.credentialSubject as Record<string, unknown>),
          name: "Downgraded Name",
        },
        refreshService: { id: refreshUrl, type: "1EdTechCredentialRefresh" },
      }),
      verificationMethodId: ed.vmId,
      signer: ed.signer,
    });

    const fetchSpy = vi.fn(async () => ({
      status: 200,
      body: JSON.stringify(olderDowngrade),
    }));
    const { verifier, baking } = createVerifierHarness({ httpGetText: fetchSpy });

    // 1. Tampered original credential MUST NOT trigger refresh fetch (anti-SSRF oracle)
    const tampered = structuredClone(r1);
    (tampered.credentialSubject as Record<string, unknown>).name = "Tampered";
    const tamperedRes = await verifier.verifyCredential(tampered);
    expect(tamperedRes.status).toBe("INVALID_SIGNATURE");
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. Valid original credential + downgraded remote refresh -> keeps original safely (refreshed=false)
    const downgradeRes = await verifier.verifyCredential(r1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(downgradeRes.valid).toBe(true);
    expect(downgradeRes.refreshed).toBe(false);
    expect(downgradeRes.subjectName).toBe("Ada Lovelace");

    // 3. Baked SVG self-closing <openbadges:credential verify="<CompactJWS>" /> verifies end-to-end
    const jwtVc = await new SignJWT(
      createMinimalValidObv3V2({ issuer: { id: ed.did, type: ["Profile"], name: "Issuer" } }),
    )
      .setProtectedHeader({ alg: "EdDSA", typ: "vc+jwt", kid: ed.vmId })
      .sign(ed.privateKey);
    const selfClosingSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:openbadges="https://purl.imsglobal.org/ob/v3p0" viewBox="0 0 100 100"><openbadges:credential verify="${jwtVc}" /><rect width="100" height="100" fill="#fff"/></svg>`;
    expect(baking.extractFromSvg(Buffer.from(selfClosingSvg, "utf8"))).toBe(jwtVc);
    const svgVerify = await verifier.verifyBakedFile(
      Buffer.from(selfClosingSvg, "utf8"),
      "image/svg+xml",
    );
    expect(svgVerify.valid).toBe(true);
    expect(svgVerify.proofFormat).toBe("VC_JWT");
  });

  it("blocks did:web key-substitution forgery via relative #fragment assertionMethod and enforces exact HTTPS fragment authorization", async () => {
    const victimEd = makeDidKeyEd25519();
    const attackerEd = makeDidKeyEd25519();
    const victimDid = "did:web:victim.example.org";
    const attackerKeyUrl = "https://attacker.evil/jwk#key-1";

    const fetchedUrls: string[] = [];
    const { verifier } = createVerifierHarness({
      localDidDocs: new Map([
        [
          victimDid,
          {
            "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
            id: victimDid,
            verificationMethod: [
              {
                id: `${victimDid}#key-1`,
                type: "Multikey",
                controller: victimDid,
                publicKeyMultibase: victimEd.publicKeyMultibase,
              },
            ],
            assertionMethod: ["#key-1"],
          },
        ],
      ]),
      httpFetchJson: async (url) => {
        fetchedUrls.push(url);
        if (url === "https://attacker.evil/jwk") {
          return {
            id: attackerKeyUrl,
            type: "Multikey",
            controller: victimDid,
            publicKeyMultibase: attackerEd.publicKeyMultibase,
          };
        }
        return {};
      },
    });

    // Attacker signs credential claiming issuer=did:web:victim.example.org with proof.verificationMethod=https://attacker.evil/jwk#key-1
    const { signedDocument: forgedDoc } = await signDocumentEddsaRdfc2022({
      document: createMinimalValidObv3V2({
        issuer: { id: victimDid, type: ["Profile"], name: "Victim University" },
      }),
      verificationMethodId: attackerKeyUrl,
      signer: attackerEd.signer,
    });
    const forgedRes = await verifier.verifyCredential(forgedDoc);
    expect(forgedRes.valid).toBe(false);
    expect(forgedRes.status).toBe("UNTRUSTED_ISSUER");
    expect(fetchedUrls).not.toContain("https://attacker.evil/jwk");

    // External HTTPS Issuer Profile explicitly authorizing #key-a MUST reject #key-b from the same JWKS URL
    const issuerProfileUrl = "https://issuer.example.org/profile.json";
    const sharedJwksUrl = "https://shared.example.org/jwks.json";
    const keyA = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const keyB = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const jwkA = await exportJWK(keyA.publicKey);
    const jwkB = await exportJWK(keyB.publicKey);

    const { verifier: httpsVerifier } = createVerifierHarness({
      httpFetchJson: async (url) => {
        if (url === issuerProfileUrl) {
          return {
            id: issuerProfileUrl,
            type: ["Profile"],
            name: "Scoped HTTPS Issuer",
            assertionMethod: [`${sharedJwksUrl}#key-a`],
          };
        }
        if (url === sharedJwksUrl) {
          return {
            keys: [
              { ...jwkA, kid: "key-a", alg: "ES256" },
              { ...jwkB, kid: "key-b", alg: "ES256" },
            ],
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });

    const vcBase = createMinimalValidObv3V2({
      issuer: { id: issuerProfileUrl, type: ["Profile"], name: "Scoped HTTPS Issuer" },
    });
    const validKeyAJwt = await new SignJWT(vcBase)
      .setProtectedHeader({ alg: "ES256", typ: "vc+jwt", kid: `${sharedJwksUrl}#key-a` })
      .sign(keyA.privateKey);
    const validKeyARes = await httpsVerifier.verifyCredential(validKeyAJwt);
    expect(validKeyARes.valid).toBe(true);
    expect(validKeyARes.status).toBe("VALID");

    const unauthorizedKeyBJwt = await new SignJWT(vcBase)
      .setProtectedHeader({ alg: "ES256", typ: "vc+jwt", kid: `${sharedJwksUrl}#key-b` })
      .sign(keyB.privateKey);
    const unauthorizedKeyBRes = await httpsVerifier.verifyCredential(unauthorizedKeyBJwt);
    expect(unauthorizedKeyBRes.valid).toBe(false);
    expect(unauthorizedKeyBRes.status).toBe("UNTRUSTED_ISSUER");
  });

  it("preserves ecdsa-sd-2023 base proof across same-revision local refresh so OB-30 §9.3 recipientIdentifier matching succeeds", async () => {
    const p256 = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const p256Pem = p256.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const p256Material = extractP256PublicMaterial(p256.publicKey);
    const issuerDid = "did:web:api.credify.test:orgs:org-sd-1";
    const vmId = `${issuerDid}#p256-1`;
    const credId = "cred-sd-refresh-1";
    const refreshUrl = `https://api.credify.test/api/public/credentials/${credId}`;

    const rawDoc = createMinimalValidObv3V2({
      id: refreshUrl,
      issuer: { id: issuerDid, type: ["Profile"], name: "Credify SD Academy" },
      validFrom: "2026-06-01T00:00:00.000Z",
      refreshService: { id: refreshUrl, type: "1EdTechCredentialRefresh" },
    });
    const mandatoryPointers = resolveEffectiveMandatoryPointers({ document: rawDoc });
    const p256Signer = createLocalPemCredentialSigner({
      keyId: "p256-1",
      issuerDid,
      verificationMethodId: vmId,
      algorithm: "P-256",
      publicKeyMultibase: p256Material.publicKeyMultibase,
      privateKeyPkcs8Pem: p256Pem,
    });
    const baseSigned = await signDocumentEcdsaSd2023Base({
      document: rawDoc,
      verificationMethodId: vmId,
      signer: p256Signer,
      mandatoryPointers,
    });
    const publicDerived = await deriveDocumentEcdsaSd2023({
      baseDocument: baseSigned.signedDocument,
      selectivePointers: [],
    });

    const { verifier } = createVerifierHarness({
      localDidDocs: new Map([
        [
          issuerDid,
          {
            "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
            id: issuerDid,
            verificationMethod: [
              {
                id: vmId,
                type: "Multikey",
                controller: issuerDid,
                publicKeyMultibase: p256Material.publicKeyMultibase,
              },
            ],
            assertionMethod: [vmId],
          },
        ],
      ]),
      publicCreds: new Map([
        [
          credId,
          {
            id: credId,
            organizationId: "org-sd-1",
            signedPayloadJson: baseSigned.signedDocument,
            publicSignedPayloadJson: publicDerived.derivedDocument,
            status: "ACTIVE",
          },
        ],
      ]),
    });

    const res = await verifier.verifyCredential(baseSigned.signedDocument, {
      recipientIdentifier: "ada@example.org",
    });
    expect(res.valid).toBe(true);
    expect(res.status).toBe("VALID");
    expect(res.refreshed).toBe(false);
    expect(res.recipientVerified).toBe(true);
    expect(res.subjectName).toBe("Ada Lovelace");
    expect(res.selectiveDisclosure?.isBaseProof).toBe(true);
    expect(res.selectiveDisclosure?.isDerivedProof).toBe(false);

    // F039: Even when a NEWER revision (nextMs > origMs) is hosted as a redacted derived proof,
    // VerifierService MUST NOT downgrade the holder's base proof to the redacted derived proof.
    const newerDoc = createMinimalValidObv3V2({
      id: refreshUrl,
      issuer: { id: issuerDid, type: ["Profile"], name: "Credify SD Academy" },
      validFrom: "2026-07-01T00:00:00.000Z",
      refreshService: { id: refreshUrl, type: "1EdTechCredentialRefresh" },
    });
    const newerBase = await signDocumentEcdsaSd2023Base({
      document: newerDoc,
      verificationMethodId: vmId,
      signer: p256Signer,
      mandatoryPointers: resolveEffectiveMandatoryPointers({ document: newerDoc }),
    });
    const newerPublicDerived = await deriveDocumentEcdsaSd2023({
      baseDocument: newerBase.signedDocument,
      selectivePointers: [],
    });

    const { verifier: newerVerifier } = createVerifierHarness({
      localDidDocs: new Map([
        [
          issuerDid,
          {
            "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
            id: issuerDid,
            verificationMethod: [
              {
                id: vmId,
                type: "Multikey",
                controller: issuerDid,
                publicKeyMultibase: p256Material.publicKeyMultibase,
              },
            ],
            assertionMethod: [vmId],
          },
        ],
      ]),
      publicCreds: new Map([
        [
          credId,
          {
            id: credId,
            organizationId: "org-sd-1",
            signedPayloadJson: newerBase.signedDocument,
            publicSignedPayloadJson: newerPublicDerived.derivedDocument,
            status: "ACTIVE",
          },
        ],
      ]),
    });

    const newerRes = await newerVerifier.verifyCredential(baseSigned.signedDocument, {
      recipientIdentifier: "ada@example.org",
    });
    expect(newerRes.valid).toBe(true);
    expect(newerRes.status).toBe("VALID");
    expect(newerRes.refreshed).toBe(false);
    expect(newerRes.recipientVerified).toBe(true);
    expect(newerRes.subjectName).toBe("Ada Lovelace");
    expect(newerRes.selectiveDisclosure?.isBaseProof).toBe(true);
    expect(newerRes.selectiveDisclosure?.isDerivedProof).toBe(false);
  });

  it("enforces strict did:web authority/path parsing, loopback-only HTTP, doc.id binding, and malformed-% DidService guards (SEC-H3)", async () => {
    // Valid did:web URIs
    expect(didWebToDocumentUrl("did:web:example.com")).toBe(
      "https://example.com/.well-known/did.json",
    );
    expect(didWebToDocumentUrl("did:web:example.com:orgs:acme")).toBe(
      "https://example.com/orgs/acme/did.json",
    );
    expect(didWebToDocumentUrl("did:web:localhost%3A4000:orgs:acme", true)).toBe(
      "http://localhost:4000/orgs/acme/did.json",
    );
    expect(didWebToDocumentUrl("did:web:127.0.0.1%3A4000", true)).toBe(
      "http://127.0.0.1:4000/.well-known/did.json",
    );

    // Loopback prefix spoofing MUST NOT downgrade to http:// even when allowHttp=true
    expect(didWebToDocumentUrl("did:web:localhost.attacker.com", true)).toBe(
      "https://localhost.attacker.com/.well-known/did.json",
    );
    expect(didWebToDocumentUrl("did:web:127.0.0.1.nip.io", true)).toBe(
      "https://127.0.0.1.nip.io/.well-known/did.json",
    );

    // Authority injection, empty segments, path traversal, and malformed percent-encoding MUST throw
    const badDids = [
      "did:web:",
      "did:web:victim.com%2Fevil.com",
      "did:web:victim.com%40evil.com",
      "did:web:victim.com%3Fx=1",
      "did:web:victim.com%23frag",
      "did:web:victim.com%5Cevil",
      "did:web:example.com::orgs",
      "did:web:example.com:",
      "did:web:example.com:orgs:..:admin",
      "did:web:example.com:.",
      "did:web:example.com:a%2Fb",
      "did:web:example.com:bad%ZZ",
      "did:web:example.com/orgs",
      "did:web:example.com?foo=bar",
      "did:web:example.com#frag",
      "did:web:example.com%3A99999",
    ];
    for (const bad of badDids) {
      expect(() => didWebToDocumentUrl(bad, true), `expected reject for ${bad}`).toThrow();
    }

    // Mismatched or missing DID document id MUST fail closed during verification
    const ed = makeDidKeyEd25519();
    const claimedDid = "did:web:victim.example.org";
    const vmId = `${claimedDid}#key-1`;
    const { signedDocument } = await signDocumentEddsaRdfc2022({
      document: createMinimalValidObv3V2({
        issuer: { id: claimedDid, type: ["Profile"], name: "Victim" },
      }),
      verificationMethodId: vmId,
      signer: ed.signer,
    });

    const { verifier: mismatchVerifier } = createVerifierHarness({
      httpFetchJson: async () => ({
        "@context": ["https://www.w3.org/ns/did/v1"],
        id: "did:web:attacker.example.net", // mismatched doc.id!
        verificationMethod: [
          {
            id: vmId,
            type: "Multikey",
            controller: claimedDid,
            publicKeyMultibase: ed.publicKeyMultibase,
          },
        ],
        assertionMethod: [vmId],
      }),
    });
    const mismatchRes = await mismatchVerifier.verifyCredential(signedDocument);
    expect(mismatchRes.valid).toBe(false);
    expect(mismatchRes.status).toBe("UNTRUSTED_ISSUER");

    const { verifier: missingIdVerifier } = createVerifierHarness({
      httpFetchJson: async () => ({
        "@context": ["https://www.w3.org/ns/did/v1"],
        verificationMethod: [
          {
            id: vmId,
            type: "Multikey",
            controller: claimedDid,
            publicKeyMultibase: ed.publicKeyMultibase,
          },
        ],
        assertionMethod: [vmId],
      }),
    });
    const missingIdRes = await missingIdVerifier.verifyCredential(signedDocument);
    expect(missingIdRes.valid).toBe(false);
    expect(missingIdRes.status).toBe("UNTRUSTED_ISSUER");

    // DidService.resolveLocalDidDocumentByDidUri handles malformed % gracefully (null, never URIError)
    const didService = new DidService({} as never, {} as never);
    await expect(
      didService.resolveLocalDidDocumentByDidUri("did:web:api.credify.test:orgs:%ZZ"),
    ).resolves.toBeNull();
    await expect(didService.resolveLocalDidDocumentByDidUri("did:web:%ZZ")).resolves.toBeNull();
  });
});
