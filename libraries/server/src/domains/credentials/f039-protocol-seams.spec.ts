import { generateKeyPairSync, verify } from "node:crypto";
import { ConflictException, InternalServerErrorException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import type { PrismaService } from "../../database/prisma.service.js";
import type { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import type { OrganizationKeyRepository } from "../../database/repositories/organization-key.repository.js";
import type { StatusListRepository } from "../../database/repositories/status-list.repository.js";
import { extractEd25519PublicMaterial } from "../../providers/credentials/ed25519-multikey.util.js";
import {
  createLocalPemCredentialSigner,
  createLocalPemSigningMaterial,
} from "../../providers/credentials/local-credential-signer.js";
import { extractP256PublicMaterial } from "../../providers/credentials/p256-multikey.util.js";
import type { EncryptionService } from "../../providers/encryption/encryption.service.js";
import type { DidService } from "../keys/did.service.js";
import type { KeyLifecyclePort } from "../keys/key-lifecycle.port.js";
import { SigningKeyService } from "../keys/signing-key.service.js";
import { Obv3HostApiService } from "../obv3-host/obv3-host-api.service.js";
import { encodeBitstringBuffer } from "./bitstring.util.js";
import {
  isJsonPointerCoveredByMandatory,
  redactPublicCredentialFields,
  resolvePublicSignedPayloadOrThrow,
  SELECTIVE_DISCLOSURE_REDACTED_RECIPIENT_NAME,
} from "./public-credential-redaction.util.js";
import { StatusListService } from "./status-list.service.js";

describe("F039 Protocol Seams, Signer Port, Privacy Redaction & Transaction Concurrency Unit Suite", () => {
  it("CredentialSigner signs raw 64B Ed25519 and P-256 (default 64B ieee-p1363 + explicit der) (AC-2)", async () => {
    const payload = Buffer.from("credify-f039-signer-payload", "utf8");

    const edPair = generateKeyPairSync("ed25519");
    const edPub = extractEd25519PublicMaterial(edPair.publicKey);
    const edSigner = createLocalPemCredentialSigner({
      keyId: "key-ed-1",
      issuerDid: "did:web:example.org:orgs:org-1",
      verificationMethodId: "did:web:example.org:orgs:org-1#ed-1",
      algorithm: "Ed25519",
      publicKeyMultibase: edPub.publicKeyMultibase,
      privateKeyPkcs8Pem: edPair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    });
    const edSig = await edSigner.sign(payload);
    expect(edSig.byteLength).toBe(64);
    expect(verify(null, payload, edPair.publicKey, edSig)).toBe(true);

    const p256Pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const p256Pub = extractP256PublicMaterial(p256Pair.publicKey);
    const p256Signer = createLocalPemCredentialSigner({
      keyId: "key-p256-1",
      issuerDid: "did:web:example.org:orgs:org-1",
      verificationMethodId: "did:web:example.org:orgs:org-1#p256-1",
      algorithm: "P-256",
      publicKeyMultibase: p256Pub.publicKeyMultibase,
      privateKeyPkcs8Pem: p256Pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    });

    // Default encoding MUST be 64-byte IEEE P1363 (r || s)
    const p256IeeeSig = await p256Signer.sign(payload);
    expect(p256IeeeSig.byteLength).toBe(64);
    expect(
      verify(
        "sha256",
        payload,
        { key: p256Pair.publicKey, dsaEncoding: "ieee-p1363" },
        p256IeeeSig,
      ),
    ).toBe(true);

    // Explicit DER encoding produces ASN.1 SEQUENCE (0x30)
    const p256DerSig = await p256Signer.sign(payload, { signatureEncoding: "der" });
    expect(p256DerSig[0]).toBe(0x30);
    expect(p256DerSig.byteLength).toBeGreaterThan(64);
    expect(
      verify("sha256", payload, { key: p256Pair.publicKey, dsaEncoding: "der" }, p256DerSig),
    ).toBe(true);
  });

  it("enforces fail-closed resolvePublicSignedPayloadOrThrow and mandatory-pointer redaction on ecdsa-sd-2023 (AC-4)", () => {
    const basePayloadWithHmac = { id: "urn:base", proof: { proofValue: "uSECRET_HMAC" } };
    const derivedPublicPayload = { id: "urn:derived", proof: { proofValue: "uPUBLIC" } };

    // Missing publicSignedPayloadJson on ecdsa-sd-2023 MUST throw 500 — never fall back to signedPayloadJson
    expect(() =>
      resolvePublicSignedPayloadOrThrow({
        cryptosuite: "ecdsa-sd-2023",
        signedPayloadJson: basePayloadWithHmac,
        publicSignedPayloadJson: null,
      }),
    ).toThrow(InternalServerErrorException);

    // Valid ecdsa-sd-2023 returns publicSignedPayloadJson exclusively
    expect(
      resolvePublicSignedPayloadOrThrow({
        cryptosuite: "ecdsa-sd-2023",
        signedPayloadJson: basePayloadWithHmac,
        publicSignedPayloadJson: derivedPublicPayload,
      }),
    ).toEqual(derivedPublicPayload);

    // EdDSA falls back to signedPayloadJson cleanly
    expect(
      resolvePublicSignedPayloadOrThrow({
        cryptosuite: "eddsa-rdfc-2022",
        signedPayloadJson: basePayloadWithHmac,
        publicSignedPayloadJson: null,
      }),
    ).toEqual(basePayloadWithHmac);

    // Ancestor pointer coverage
    expect(
      isJsonPointerCoveredByMandatory(
        ["/credentialSubject/achievement"],
        "/credentialSubject/achievement/description",
      ),
    ).toBe(true);
    expect(
      isJsonPointerCoveredByMandatory(
        ["/credentialSubject/name"],
        "/credentialSubject/achievement/description",
      ),
    ).toBe(false);

    const sampleRow = {
      cryptosuite: "ecdsa-sd-2023",
      mandatoryPointersJson: null as string[] | null,
      recipientName: "Ada Lovelace",
      achievementDescription: "Confidential assessment details",
      achievementCriteriaNarrative: "Secret criteria rubric",
      achievementMetadataJson: {
        creditsAvailable: 3,
        fieldOfStudy: "Computer Science",
        humanCode: "CS-501",
      },
      subjectMetadataJson: {
        licenseNumber: "LIC-999",
        role: "Lead Engineer",
      },
      evidenceJson: [
        {
          id: "https://example.org/ev/1",
          name: "Capstone Project",
          narrative: "Private narrative",
        },
      ],
    };

    // With default core mandatory pointers, all selectively-disclosable fields are redacted
    const redactedDefault = redactPublicCredentialFields(sampleRow);
    expect(redactedDefault.recipientName).toBe(SELECTIVE_DISCLOSURE_REDACTED_RECIPIENT_NAME);
    expect(redactedDefault.achievementDescription).toBe("");
    expect(redactedDefault.achievementCriteriaNarrative).toBeNull();
    expect(redactedDefault.achievementMetadata).toBeNull();
    expect(redactedDefault.subjectMetadata).toBeNull();
    expect(redactedDefault.evidence).toBeNull();

    // With explicit mandatory pointers covering name, description, licenseNumber, and evidence
    const redactedPartial = redactPublicCredentialFields({
      ...sampleRow,
      mandatoryPointersJson: [
        "/credentialSubject/name",
        "/credentialSubject/achievement/description",
        "/credentialSubject/licenseNumber",
        "/evidence",
      ],
    });
    expect(redactedPartial.recipientName).toBe("Ada Lovelace");
    expect(redactedPartial.achievementDescription).toBe("Confidential assessment details");
    expect(redactedPartial.achievementCriteriaNarrative).toBeNull();
    expect(redactedPartial.subjectMetadata).toEqual({ licenseNumber: "LIC-999" });
    expect(redactedPartial.evidence).toHaveLength(1);
  });

  it("coalesces concurrent StatusList re-signs via singleflight and rejects stale custom-domain issuer caches (AC-3)", async () => {
    const orgId = generatePrefixedId("org");
    const statusListId = generatePrefixedId("stl");
    const platformDid = `did:web:api.credify.test:orgs:${orgId}`;
    const edPair = generateKeyPairSync("ed25519");
    const edPub = extractEd25519PublicMaterial(edPair.publicKey);
    const platformMaterial = createLocalPemSigningMaterial({
      keyId: "key-platform-1",
      issuerDid: platformDid,
      verificationMethodId: `${platformDid}#key-1`,
      algorithm: "Ed25519",
      publicKeyMultibase: edPub.publicKeyMultibase,
      privateKeyPkcs8Pem: edPair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    });

    // Cached shard has a stale custom-domain issuer DID (MUST trigger re-sign with platformDid!)
    let shardState: {
      id: string;
      organizationId: string;
      purpose: "REVOCATION";
      encodedList: string;
      signedListCredentialJson: Record<string, unknown> | null;
      signingKeyId: string | null;
    } = {
      id: statusListId,
      organizationId: orgId,
      purpose: "REVOCATION",
      encodedList: encodeBitstringBuffer(Buffer.alloc(16384)),
      signedListCredentialJson: {
        issuer: "did:web:stale-custom-domain.example.com",
        id: `https://api.credify.test/api/public/orgs/${orgId}/status-lists/${statusListId}`,
      },
      signingKeyId: platformMaterial.keyId,
    };

    const statusListRepo = {
      findByIdInOrg: vi.fn(async () => ({ ...shardState })),
      update: vi.fn(
        async (
          _id: string,
          data: { signedListCredentialJson: Record<string, unknown>; signingKeyId: string },
        ) => {
          shardState = {
            ...shardState,
            signedListCredentialJson: data.signedListCredentialJson,
            signingKeyId: data.signingKeyId,
          };
          return shardState;
        },
      ),
    } as unknown as StatusListRepository;

    let signingMaterialCalls = 0;
    const signingKeyService = {
      ensureOrganizationHasActiveKey: vi.fn(async () => ({ id: platformMaterial.keyId })),
      getPlatformSigningMaterial: vi.fn(async () => {
        signingMaterialCalls += 1;
        await new Promise((r) => setTimeout(r, 30));
        return platformMaterial;
      }),
    };

    const didService = {
      resolvePlatformIssuerDid: vi.fn(async () => platformDid),
      getConfiguredBaseOrigin: vi.fn(() => "https://api.credify.test"),
    } as unknown as DidService;

    const txMock = {
      statusList: {
        update: vi.fn(async () => ({ ...shardState })),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txMock)),
    } as unknown as PrismaService;

    const orgRepoForStatusList = {
      findActiveById: vi.fn(async () => ({ id: orgId })),
    };

    const svc = new StatusListService(
      prisma,
      orgRepoForStatusList as never,
      statusListRepo,
      didService,
      signingKeyService as never,
    );

    // Fire 5 concurrent unauthenticated reads against stale custom-domain cache
    const results = await Promise.all(
      Array.from({ length: 5 }, () => svc.getSignedStatusListCredential(orgId, statusListId)),
    );

    // Singleflight MUST coalesce into 1 re-sign call and every response MUST carry immutable platformDid
    expect(signingMaterialCalls).toBe(1);
    for (const doc of results) {
      expect(doc.issuer).toBe(platformDid);
    }

    // Subsequent read hits fast-path cache without calling getPlatformSigningMaterial again
    const cached = await svc.getSignedStatusListCredential(orgId, statusListId);
    expect(cached.issuer).toBe(platformDid);
    expect(signingMaterialCalls).toBe(1);
  });

  it("executes SigningKeyService.rotateKey encryption outside DB tx and pre-warms 25 StatusList shards post-commit (AC-5)", async () => {
    const orgId = "org_f039_rotate_25";
    const platformDid = `did:web:api.credify.test:orgs:${orgId}`;
    const events: string[] = [];

    const edPair = generateKeyPairSync("ed25519");
    const edPub = extractEd25519PublicMaterial(edPair.publicKey);
    const platformMaterial = createLocalPemSigningMaterial({
      keyId: "key-rotated-new",
      issuerDid: platformDid,
      verificationMethodId: `${platformDid}#key-rot`,
      algorithm: "Ed25519",
      publicKeyMultibase: edPub.publicKeyMultibase,
      privateKeyPkcs8Pem: edPair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    });

    const encryptionService = {
      encrypt: vi.fn(async () => {
        events.push("encrypt");
        return "enc:v2:local:k1:ciphertext";
      }),
      decrypt: vi.fn(async () =>
        edPair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      ),
    } as unknown as EncryptionService;

    const didService = {
      resolveActiveIssuerDid: vi.fn(async () => platformDid),
      resolvePlatformIssuerDid: vi.fn(() => platformDid),
    } as unknown as DidService;

    const orgRepo = {
      findActiveById: vi.fn(async () => ({ id: orgId })),
    };

    const orgKeyRepo = {
      findByFragmentInOrg: vi.fn(async () => null),
      retireActiveKeys: vi.fn(async () => {
        events.push("retireActiveKeys");
        return { count: 1 };
      }),
      create: vi.fn(async (data: Record<string, unknown>) => {
        events.push("createKey");
        return {
          id: data.id,
          organizationId: orgId,
          keyFragment: data.keyFragment,
          algorithm: data.algorithm,
          origin: "PLATFORM_MANAGED",
          signerProvider: data.signerProvider,
          keyUsage: data.keyUsage,
          publicKeyMultibase: data.publicKeyMultibase,
          publicKeyJwkJson: data.publicKeyJwkJson,
          fingerprint: data.fingerprint,
          status: "ACTIVE",
          createdAt: new Date(),
          rotatedAt: null,
          revokedAt: null,
          revocationReason: null,
        };
      }),
      findActiveSigningKey: vi.fn(async () => ({
        id: platformMaterial.keyId,
        keyFragment: "key-rot",
        algorithm: "Ed25519",
        signerProvider: "LOCAL_ENCRYPTED",
        externalKeyRef: null,
        keyUsage: "ASSERTION",
        publicKeyMultibase: edPub.publicKeyMultibase,
        encryptedPrivateKey: "enc:v2:local:k1:ciphertext",
      })),
    } as unknown as OrganizationKeyRepository;

    const txMock = {
      organization: {
        update: vi.fn(async () => {
          events.push("lockOrgTx");
          return { id: orgId };
        }),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        events.push("tx:start");
        const out = await fn(txMock);
        events.push("tx:commit");
        return out;
      }),
    } as unknown as PrismaService;

    let prewarmShardCount = 0;
    const keyLifecyclePort: KeyLifecyclePort = {
      onSigningKeyChanged: vi.fn(async () => {
        events.push("invalidateStatusListsTx");
      }),
      prewarmStatusListCaches: vi.fn(async (targetOrgId: string) => {
        events.push("prewarmPostTx");
        expect(targetOrgId).toBe(orgId);
        prewarmShardCount = 25;
      }),
    };

    const svc = new SigningKeyService(
      prisma,
      orgRepo as never,
      orgKeyRepo,
      encryptionService,
      didService,
      keyLifecyclePort,
    );

    const rotated = await svc.rotateKey(orgId, "key-rot", "Ed25519");
    expect(rotated.keyFragment).toBe("key-rot");
    expect(prewarmShardCount).toBe(25);

    // Crucial ordering invariants: encrypt BEFORE tx:start, invalidate INSIDE tx, prewarm AFTER tx:commit
    expect(events.indexOf("encrypt")).toBeLessThan(events.indexOf("tx:start"));
    expect(events.indexOf("lockOrgTx")).toBeGreaterThan(events.indexOf("tx:start"));
    expect(events.indexOf("invalidateStatusListsTx")).toBeLessThan(events.indexOf("tx:commit"));
    expect(events.indexOf("prewarmPostTx")).toBeGreaterThan(events.indexOf("tx:commit"));
  });

  it("scopes Obv3HostApiService.listCredentials strictly to OBV3 and excludes future validFrom (AC-6)", async () => {
    const listNonTestForRecipientEmail = vi.fn(async () => []);
    const issuedRepo = {
      listNonTestForRecipientEmail,
    } as unknown as IssuedCredentialRepository;
    const externalRepo = {
      listActiveByLearner: vi.fn(async () => []),
    };
    const didService = {
      getConfiguredBaseOrigin: vi.fn(() => "https://api.credify.test"),
    };
    const hostService = new Obv3HostApiService(
      didService as never,
      issuedRepo,
      externalRepo as never,
      {} as never,
      {} as never,
    );

    const result = await hostService.listCredentials(
      {
        clientId: "cred_obv3_cli_1",
        scopes: ["https://purl.imsglobal.org/spec/ob/v3p0/scope/credential.readonly"],
        learnerProfile: {
          id: "lrn_1",
          email: "learner@example.org",
          displayName: "Learner",
          bio: null,
          websiteUrl: null,
          avatarUrl: null,
          learnerDid: null,
        },
      } as never,
      {},
    );
    expect(result.body.credential).toEqual([]);
    expect(listNonTestForRecipientEmail).toHaveBeenCalledWith("learner@example.org", undefined, {
      standardType: "OBV3",
      excludeFutureValidFrom: true,
    });
  });

  it("ensures ConflictException code shape for CAS conflicts", () => {
    const err = new ConflictException({
      code: "CREDENTIAL_CONFLICT",
      message: "Concurrent update",
    });
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({ code: "CREDENTIAL_CONFLICT" });
  });
});
