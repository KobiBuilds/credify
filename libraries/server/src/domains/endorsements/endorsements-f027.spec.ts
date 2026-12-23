import { generateKeyPairSync } from "node:crypto";
import { CompactSign } from "jose";
import { describe, expect, it, vi } from "vitest";
import { BadRequestException } from "@nestjs/common";
import { Prisma } from "../../database/generated/prisma/client.js";
import type { PrismaService } from "../../database/prisma.service.js";
import type { AchievementRepository } from "../../database/repositories/achievement.repository.js";
import type { DataSubjectRequestRepository } from "../../database/repositories/data-subject-request.repository.js";
import type { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import type { IssuedEndorsementRepository } from "../../database/repositories/issued-endorsement.repository.js";
import type { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { CredentialStandardManager } from "../../providers/credentials/credential-standard.manager.js";
import { signDocumentEddsaRdfc2022 } from "../../providers/credentials/data-integrity-eddsa.util.js";
import { extractEd25519PublicMaterial } from "../../providers/credentials/ed25519-multikey.util.js";
import {
  OBV3_ENDORSEMENT_SCHEMA_URL,
  validateEndorsementForVerifier,
  validateStrictEndorsementSchema,
  validateStrictIssuanceSchema,
} from "../../providers/credentials/obv3-schema-validator.util.js";
import {
  OBV3_CONTEXT_3_0_2_URL,
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  W3C_DATA_INTEGRITY_V2_CONTEXT_URL,
  W3C_VC_V1_CONTEXT_URL,
  W3C_VC_V2_CONTEXT_URL,
} from "../../providers/credentials/offline-context-loader.js";
import { OpenBadgesV3Provider } from "../../providers/credentials/open-badges-v3.provider.js";
import type { EncryptionService } from "../../providers/encryption/encryption.service.js";
import type { StorageService } from "../../providers/storage/storage.service.js";
import type { StatusListService } from "../credentials/status-list.service.js";
import { PrivacyDsarService, sha256Hex } from "../governance/privacy-dsar.service.js";
import type { DidService } from "../keys/did.service.js";
import type { DomainResolverPort } from "../keys/domain-resolver.port.js";
import type { SigningKeyService } from "../keys/signing-key.service.js";
import type { SsrfSafeHttpClient } from "../verifier/ssrf-safe-http.client.js";
import { VerificationKeyResolverService } from "../verifier/verification-key-resolver.service.js";
import { VerifierService } from "../verifier/verifier.service.js";
import {
  EndorsementsService,
  filterAttachedEndorsementsForTarget,
} from "./endorsements.service.js";

function makeDidKeyEd25519() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { publicKeyMultibase } = extractEd25519PublicMaterial(publicKey);
  const did = `did:key:${publicKeyMultibase}`;
  const vmId = `${did}#${publicKeyMultibase}`;
  return {
    did,
    vmId,
    publicKey,
    privateKey,
    privateKeyPkcs8Pem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKeyMultibase,
  };
}

function makeVerifier(options?: {
  httpGet?: (url: string) => Promise<{
    ok: boolean;
    status: number;
    url: string;
    contentType: string;
    body: Buffer;
    json: <T = unknown>() => T;
  }>;
  issuedEndorsementRepo?: Partial<IssuedEndorsementRepository>;
}) {
  const provider = new OpenBadgesV3Provider();
  const manager = new CredentialStandardManager(provider);
  const httpClient = {
    get: vi.fn(async (url: string) => {
      if (options?.httpGet) {
        return options.httpGet(url);
      }
      throw new Error(`Unexpected outbound fetch: ${url}`);
    }),
  } as unknown as SsrfSafeHttpClient;
  const didService = {
    resolveDidDocument: vi.fn(async () => null),
    resolveActiveIssuerDid: vi.fn(async () => "did:web:issuer.example.org"),
    getConfiguredBaseOrigin: vi.fn(() => "https://issuer.example.org"),
  } as unknown as DidService;
  const statusListService = {
    getPublicBitstring: vi.fn(async () => null),
  } as unknown as StatusListService;
  const domainResolver = {
    resolveVerifiedCustomDomain: vi.fn(async () => null),
  } as unknown as DomainResolverPort;
  const issuedCredentialRepo = {
    findPublicById: vi.fn(async () => null),
    findPublicByStatusListEntry: vi.fn(async () => null),
  } as unknown as IssuedCredentialRepository;
  const issuedEndorsementRepo = {
    findPublicById: vi.fn(async () => null),
    findPublicByStatusListEntry: vi.fn(async () => null),
    ...options?.issuedEndorsementRepo,
  } as unknown as IssuedEndorsementRepository;
  const keyResolver = new VerificationKeyResolverService(didService, httpClient);
  const verifier = new VerifierService(
    manager,
    didService,
    statusListService,
    issuedCredentialRepo,
    httpClient,
    undefined,
    undefined,
    keyResolver,
    domainResolver,
    issuedEndorsementRepo,
  );
  return { provider, verifier, httpClient, issuedEndorsementRepo };
}

describe("F027 OB 3.0 Rich Data Model, HTTPS Achievements & §9.2 Endorsements", () => {
  it(
    "signs rich OB 3.0 AchievementCredential & EndorsementCredential passing strict Ajv2019 schemas",
    { timeout: 20_000 },
    async () => {
      const provider = new OpenBadgesV3Provider();
      const issuerKey = makeDidKeyEd25519();
      const endorserKey = makeDidKeyEd25519();
      const achievementId = "https://issuer.example.org/api/public/achievements/tpl-rich-1";

      // 1. Sign a standalone EndorsementCredential targeting the Achievement
      const signedEndorsement = await provider.signEndorsement({
        endorsementId: "end-1",
        endorsementUri: "https://endorser.example.org/api/public/endorsements/end-1",
        name: "ABET Engineering Endorsement",
        description: "Accreditation review board approval",
        endorsedTargetId: achievementId,
        endorsementComment: "Meets all 2026 systems architecture competency standards.",
        issuedAt: new Date("2026-06-01T00:00:00.000Z"),
        issuer: {
          did: endorserKey.did,
          name: "Engineering Accreditation Board",
          url: "https://endorser.example.org",
        },
        signingKey: {
          keyId: "key-end",
          issuerDid: endorserKey.did,
          publicKeyMultibase: endorserKey.publicKeyMultibase,
          verificationMethodId: endorserKey.vmId,
          privateKeyPkcs8Pem: endorserKey.privateKeyPkcs8Pem,
        },
      });

      const strictEndorsement = validateStrictEndorsementSchema(
        signedEndorsement.signedPayloadJson,
      );
      expect(strictEndorsement.valid).toBe(true);
      expect(signedEndorsement.signedPayloadJson.type).toEqual([
        "VerifiableCredential",
        "EndorsementCredential",
      ]);

      // 2. Sign a VC-JWT endorsement targeting the issuer DID
      const vcJwtEndorsement = await new CompactSign(
        new TextEncoder().encode(
          JSON.stringify({
            "@context": [
              W3C_VC_V2_CONTEXT_URL,
              OBV3_CONTEXT_3_0_3_URL,
              OBV3_EXTENSIONS_CONTEXT_URL,
            ],
            id: "https://endorser.example.org/endorsements/jwt-org-1",
            type: ["VerifiableCredential", "EndorsementCredential"],
            name: "Issuer Trust Seal",
            issuer: {
              id: endorserKey.did,
              type: ["Profile"],
              name: "Trust Seal Authority",
            },
            validFrom: "2026-06-01T00:00:00.000Z",
            credentialSubject: {
              id: issuerKey.did,
              type: ["EndorsementSubject"],
              endorsementComment: "Verified institution in good standing.",
            },
          }),
        ),
      )
        .setProtectedHeader({
          alg: "EdDSA",
          typ: "vc+jwt",
          kid: endorserKey.vmId,
        })
        .sign(endorserKey.privateKey);

      // 3. Sign a Rich OB 3.0 AchievementCredential embedding both endorsements
      const signedCredential = await provider.sign({
        credentialId: "cred-rich-1",
        credentialUri: "https://issuer.example.org/api/public/credentials/cred-rich-1",
        issuer: {
          did: issuerKey.did,
          name: "Example Polytechnic",
          url: "https://issuer.example.org",
          endorsements: [
            {
              id: "att-issuer-jwt-1",
              credentialId: "https://endorser.example.org/endorsements/jwt-org-1",
              format: "VC_JWT",
              endorserDid: endorserKey.did,
              endorserName: "Trust Seal Authority",
              endorsementComment: "Verified institution in good standing.",
              payload: vcJwtEndorsement,
              attachedAt: "2026-06-01T00:00:00.000Z",
            },
          ],
        },
        subject: {
          recipientName: "Ada Lovelace",
          recipientEmail: "ada@example.org",
          issuedAt: new Date("2026-06-02T00:00:00.000Z"),
          awardedAt: new Date("2026-06-02T00:00:00.000Z"),
          expiresAt: new Date("2030-06-02T00:00:00.000Z"),
          achievementId,
          achievementName: "Distributed Systems Architect",
          achievementDescription: "Designed fault-tolerant multi-region distributed systems.",
          achievementCriteriaNarrative: "Completed capstone and oral architecture review.",
          achievementType: "MicroCredential",
          achievementMetadata: {
            criteriaUrl: "https://issuer.example.org/criteria/dist-sys",
            creditsAvailable: 4.5,
            humanCode: "CS-640",
            fieldOfStudy: "Computer Science",
            specialization: "Distributed Systems",
            tag: ["consensus", "distributed-systems"],
            version: "2026.2",
            inLanguage: "en-US",
            alignment: [
              {
                targetName: "Fault-Tolerant Architecture",
                targetUrl: "https://frameworks.example.org/competencies/fta-1",
                targetCode: "FTA-101",
                targetFramework: "Cloud Architecture Framework",
                targetType: "ceasn:Competency",
              },
            ],
            resultDescription: [
              {
                id: "urn:uuid:11111111-1111-4111-8111-111111111111",
                name: "Capstone Score",
                resultType: "Percent",
                valueMin: "0",
                valueMax: "100",
                requiredValue: "80",
              },
            ],
          },
          subjectMetadata: {
            recipientDid: "did:example:ada-lovelace",
            creditsEarned: 4.5,
            activityStartDate: "2026-01-15T00:00:00.000Z",
            activityEndDate: "2026-05-30T00:00:00.000Z",
            licenseNumber: "LIC-2026-0042",
            role: "Lead Architect",
            term: "Spring 2026",
            narrative: "Delivered Raft consensus implementation with chaos verification.",
            result: [
              {
                value: "98",
                status: "Completed",
                resultDescription: "urn:uuid:11111111-1111-4111-8111-111111111111",
              },
            ],
          },
          achievementEndorsements: [
            {
              id: "att-ach-jsonld-1",
              credentialId: "https://endorser.example.org/api/public/endorsements/end-1",
              format: "DATA_INTEGRITY",
              endorserDid: endorserKey.did,
              endorserName: "Engineering Accreditation Board",
              endorsementComment: "Meets all 2026 systems architecture competency standards.",
              payload: signedEndorsement.signedPayloadJson,
              attachedAt: "2026-06-01T00:00:00.000Z",
            },
          ],
        },
        signingKey: {
          keyId: "key-issuer",
          issuerDid: issuerKey.did,
          publicKeyMultibase: issuerKey.publicKeyMultibase,
          verificationMethodId: issuerKey.vmId,
          privateKeyPkcs8Pem: issuerKey.privateKeyPkcs8Pem,
        },
      });

      const strictAchievement = validateStrictIssuanceSchema(signedCredential.signedPayloadJson);
      expect(strictAchievement.valid).toBe(true);

      // 4. Verify with VerifierService Step 7 (embedded JSON-LD + VC-JWT endorsements)
      const { verifier } = makeVerifier();
      const verification = await verifier.verifyCredential(signedCredential.signedPayloadJson, {
        skipRefresh: true,
      });
      expect(verification.valid).toBe(true);
      expect(verification.status).toBe("VALID");
      expect(verification.credentialType).toBe("AchievementCredential");
      expect(verification.endorsements).toHaveLength(2);
      expect(verification.endorsements?.every((e) => e.valid)).toBe(true);
      expect(verification.endorsements?.map((e) => e.targetType)).toEqual([
        "achievement",
        "issuer",
      ]);
      expect(verification.endorsements?.map((e) => e.proofFormat)).toEqual([
        "DATA_INTEGRITY",
        "VC_JWT",
      ]);
    },
  );

  it("verifies standalone VC 2.0, VC 1.1, and VC-JWT EndorsementCredentials and §9.3 id matching", async () => {
    const endorserKey = makeDidKeyEd25519();
    const { provider, verifier } = makeVerifier();

    // VC 2.0 DataIntegrityProof standalone endorsement
    const signedV2 = await provider.signEndorsement({
      endorsementId: "end-v2",
      endorsementUri: "https://endorser.example.org/api/public/endorsements/end-v2",
      name: "Program Endorsement",
      endorsedTargetId: "did:web:partner.example.org",
      endorsementComment: "Accredited partner",
      issuedAt: new Date("2026-06-01T00:00:00.000Z"),
      issuer: {
        did: endorserKey.did,
        name: "Accrediting Council",
      },
      signingKey: {
        keyId: "k1",
        issuerDid: endorserKey.did,
        publicKeyMultibase: endorserKey.publicKeyMultibase,
        verificationMethodId: endorserKey.vmId,
        privateKeyPkcs8Pem: endorserKey.privateKeyPkcs8Pem,
      },
    });

    const v2Res = await verifier.verifyCredential(signedV2.signedPayloadJson, {
      skipRefresh: true,
      recipientIdentifier: "did:web:partner.example.org",
      recipientIdentifierType: "id",
    });
    expect(v2Res.valid).toBe(true);
    expect(v2Res.credentialType).toBe("EndorsementCredential");
    expect(v2Res.endorsedTargetId).toBe("did:web:partner.example.org");
    expect(v2Res.endorsementComment).toBe("Accredited partner");
    expect(v2Res.recipientVerified).toBe(true);

    // Mismatched §9.3 id
    const v2Mismatch = await verifier.verifyCredential(signedV2.signedPayloadJson, {
      skipRefresh: true,
      recipientIdentifier: "did:web:wrong.example.org",
      recipientIdentifierType: "id",
    });
    expect(v2Mismatch.valid).toBe(false);
    expect(v2Mismatch.status).toBe("RECIPIENT_MISMATCH");

    // VC 1.1 EndorsementCredential via OB 3.0.2 + Data Integrity v2 context
    const unsignedV11: Record<string, unknown> = {
      "@context": [
        W3C_VC_V1_CONTEXT_URL,
        OBV3_CONTEXT_3_0_2_URL,
        W3C_DATA_INTEGRITY_V2_CONTEXT_URL,
      ],
      id: "https://endorser.example.org/endorsements/v11-1",
      type: ["VerifiableCredential", "EndorsementCredential"],
      name: "Legacy VC 1.1 Endorsement",
      issuer: {
        id: endorserKey.did,
        type: ["Profile"],
        name: "Legacy Accreditor",
      },
      issuanceDate: "2026-01-01T00:00:00.000Z",
      credentialSubject: {
        id: "https://issuer.example.org/achievements/legacy-1",
        type: ["EndorsementSubject"],
        endorsementComment: "Legacy endorsement valid under VC 1.1.",
      },
    };
    const signedV11 = await signDocumentEddsaRdfc2022({
      document: unsignedV11,
      verificationMethodId: endorserKey.vmId,
      privateKeyPkcs8Pem: endorserKey.privateKeyPkcs8Pem,
      created: new Date("2026-01-01T00:00:00.000Z"),
    });
    expect(validateEndorsementForVerifier(signedV11.signedDocument).valid).toBe(true);
    expect(validateStrictEndorsementSchema(signedV11.signedDocument).valid).toBe(false);

    const v11Res = await verifier.verifyCredential(signedV11.signedDocument, { skipRefresh: true });
    expect(v11Res.valid).toBe(true);
    expect(v11Res.credentialType).toBe("EndorsementCredential");
    expect(v11Res.endorsedTargetId).toBe("https://issuer.example.org/achievements/legacy-1");
  });

  it("handles Step 7 target mismatch and > 10 endorsement truncation non-fatally", async () => {
    const issuerKey = makeDidKeyEd25519();
    const endorserKey = makeDidKeyEd25519();
    const { provider, verifier } = makeVerifier();

    // Create an endorsement pointing to the WRONG target ID
    const mismatchedEndorsement = await provider.signEndorsement({
      endorsementId: "end-wrong",
      endorsementUri: "https://endorser.example.org/api/public/endorsements/end-wrong",
      name: "Wrong Target",
      endorsedTargetId: "https://other.example.org/achievements/unrelated",
      issuedAt: new Date("2026-06-01T00:00:00.000Z"),
      issuer: { did: endorserKey.did, name: "Endorser" },
      signingKey: {
        keyId: "k1",
        issuerDid: endorserKey.did,
        publicKeyMultibase: endorserKey.publicKeyMultibase,
        verificationMethodId: endorserKey.vmId,
        privateKeyPkcs8Pem: endorserKey.privateKeyPkcs8Pem,
      },
    });

    // Build 11 embedded endorsements (10 + 1 overflow) to test truncation
    const many = Array.from({ length: 11 }, (_, idx) => ({
      id: `att-wrong-${idx}`,
      credentialId: `https://endorser.example.org/api/public/endorsements/end-wrong-${idx}`,
      format: "DATA_INTEGRITY" as const,
      endorserDid: endorserKey.did,
      endorserName: "Endorser",
      endorsementComment: null,
      payload: mismatchedEndorsement.signedPayloadJson,
      attachedAt: "2026-06-01T00:00:00.000Z",
    }));
    const cred = await provider.sign({
      credentialId: "cred-trunc-1",
      credentialUri: "https://issuer.example.org/api/public/credentials/cred-trunc-1",
      issuer: { did: issuerKey.did, name: "Issuer" },
      subject: {
        recipientName: "Ada",
        recipientEmail: "ada@example.org",
        issuedAt: new Date("2026-06-02T00:00:00.000Z"),
        achievementId: "https://issuer.example.org/api/public/achievements/real-target",
        achievementName: "Course",
        achievementDescription: "Desc",
        achievementEndorsements: many,
      },
      signingKey: {
        keyId: "k2",
        issuerDid: issuerKey.did,
        publicKeyMultibase: issuerKey.publicKeyMultibase,
        verificationMethodId: issuerKey.vmId,
        privateKeyPkcs8Pem: issuerKey.privateKeyPkcs8Pem,
      },
    });

    const result = await verifier.verifyCredential(cred.signedPayloadJson, { skipRefresh: true });
    // Parent stays VALID even when embedded endorsements fail target-ID binding or truncate
    expect(result.valid).toBe(true);
    expect(result.status).toBe("VALID");
    expect(result.endorsements).toHaveLength(10);
    expect(result.endorsements?.every((e) => !e.valid && e.status === "MALFORMED")).toBe(true);
    expect(result.checks.some((c) => c.name === "embedded_endorsements_truncated")).toBe(true);
  });

  it("enforces strict VC 2.0 + target match + max 5 pre-flight on endorsement attachment", async () => {
    const endorserKey = makeDidKeyEd25519();
    const { provider, verifier } = makeVerifier();

    const targetAchId = "https://issuer.example.org/api/public/achievements/tpl-1";

    // Reject VC 1.1 JSON-LD attachment during pre-flight
    const unsignedV11: Record<string, unknown> = {
      "@context": [
        W3C_VC_V1_CONTEXT_URL,
        OBV3_CONTEXT_3_0_2_URL,
        W3C_DATA_INTEGRITY_V2_CONTEXT_URL,
      ],
      id: "https://endorser.example.org/endorsements/v11-attach",
      type: ["VerifiableCredential", "EndorsementCredential"],
      name: "VC 1.1 Attachment",
      issuer: { id: endorserKey.did, type: ["Profile"], name: "Legacy" },
      issuanceDate: "2026-01-01T00:00:00.000Z",
      credentialSubject: {
        id: targetAchId,
        type: ["EndorsementSubject"],
      },
    };
    const signedV11 = await signDocumentEddsaRdfc2022({
      document: unsignedV11,
      verificationMethodId: endorserKey.vmId,
      privateKeyPkcs8Pem: endorserKey.privateKeyPkcs8Pem,
      created: new Date("2026-01-01T00:00:00.000Z"),
    });

    let storedAttachments: unknown = [];
    const achievementRepo = {
      findActiveByIdInWorkspace: vi.fn(async () => ({
        id: "tpl-1",
        organizationId: "org-1",
        workspaceId: "ws-1",
        achievementMetadataJson: null,
        attachedEndorsementsJson: storedAttachments,
      })),
      updateAttachedEndorsements: vi.fn(async (_id: string, next: unknown) => {
        storedAttachments = next;
      }),
    } as unknown as AchievementRepository;
    const orgRepo = {
      findAttachedEndorsementsById: vi.fn(async () => ({
        id: "org-1",
        attachedEndorsementsJson: [],
      })),
      updateAttachedEndorsements: vi.fn(async () => undefined),
    } as unknown as OrganizationRepository;
    const didService = {
      getConfiguredBaseOrigin: vi.fn(() => "https://issuer.example.org"),
      resolveActiveIssuerDid: vi.fn(async () => "did:web:issuer.example.org"),
    } as unknown as DidService;

    const endorsementsService = new EndorsementsService(
      {} as PrismaService,
      orgRepo,
      achievementRepo,
      {} as IssuedEndorsementRepository,
      {} as StatusListService,
      {} as SigningKeyService,
      didService,
      new CredentialStandardManager(provider),
      {} as never,
      verifier,
    );

    await expect(
      endorsementsService.attachAchievementEndorsement(
        "org-1",
        "ws-1",
        "tpl-1",
        signedV11.signedDocument,
      ),
    ).rejects.toThrow(BadRequestException);

    // Accept valid VC 2.0 JSON-LD targeting exact canonicalAchievementId
    const validEnd = await provider.signEndorsement({
      endorsementId: "end-ok-1",
      endorsementUri: "https://endorser.example.org/api/public/endorsements/end-ok-1",
      name: "Valid VC 2.0",
      endorsedTargetId: targetAchId,
      endorsementComment: "Approved!",
      issuedAt: new Date("2026-06-01T00:00:00.000Z"),
      issuer: { did: endorserKey.did, name: "Accreditor" },
      signingKey: {
        keyId: "k1",
        issuerDid: endorserKey.did,
        publicKeyMultibase: endorserKey.publicKeyMultibase,
        verificationMethodId: endorserKey.vmId,
        privateKeyPkcs8Pem: endorserKey.privateKeyPkcs8Pem,
      },
    });
    expect(validEnd.signedPayloadJson.credentialSchema).toEqual([
      { id: OBV3_ENDORSEMENT_SCHEMA_URL, type: "1EdTechJsonSchemaValidator2019" },
    ]);

    const attached = await endorsementsService.attachAchievementEndorsement(
      "org-1",
      "ws-1",
      "tpl-1",
      validEnd.signedPayloadJson,
    );
    expect(attached.items).toHaveLength(1);
    expect(attached.attachment.endorserDid).toBe(endorserKey.did);

    // filterAttachedEndorsementsForTarget keeps exact target match and drops mismatched targets
    const matched = filterAttachedEndorsementsForTarget(attached.items, targetAchId);
    expect(matched).toHaveLength(1);
    const unmatched = filterAttachedEndorsementsForTarget(
      attached.items,
      "https://issuer.example.org/api/public/achievements/other",
    );
    expect(unmatched).toHaveLength(0);
  });

  it("scrubs subjectMetadataJson on GDPR Art. 17 erasure while preserving achievement.id and exports rich metadata on Art. 15", async () => {
    const issuerKey = makeDidKeyEd25519();
    const provider = new OpenBadgesV3Provider();
    const manager = new CredentialStandardManager(provider);

    const originalAchievementId = "https://issuer.example.org/api/public/achievements/tpl-gdpr";
    const updatedArgs: Array<Record<string, unknown>> = [];

    const credentialRow = {
      id: "cred-gdpr-1",
      workspaceId: "ws-1",
      achievementId: "tpl-gdpr",
      standardType: "OBV3",
      status: "ACTIVE",
      revision: 1,
      recipientName: "Ada Lovelace",
      recipientEmail: "ada@example.org",
      achievementName: "Cryptography",
      achievementDescription: "Desc",
      achievementCriteriaNarrative: "Pass exam",
      achievementImageUrl: null,
      achievementType: "Certification",
      achievementMetadataJson: {
        creditsAvailable: 3,
        humanCode: "CR-101",
      },
      subjectMetadataJson: {
        recipientDid: "did:example:ada-private",
        creditsEarned: 3,
        licenseNumber: "SENSITIVE-999",
      },
      customFieldsJson: { cohort: "2026" },
      evidenceJson: null,
      signedPayloadJson: {
        validFrom: "2026-01-01T00:00:00.000Z",
        credentialSubject: {
          achievement: { id: originalAchievementId },
        },
      },
      statusListId: "sl-1",
      statusListIndex: 0,
      issuedAt: new Date("2026-01-01T00:00:00.000Z"),
      expiresAt: null,
      revokedAt: null,
      revocationReason: null,
      firstViewedAt: null,
      claimedAt: null,
      erasedAt: null,
      certificatePdfKey: null,
      certificatePngKey: null,
      certificateSvgKey: null,
      badgePngKey: null,
      badgeSvgKey: null,
      ogImageKey: null,
    };

    const tx = {
      issuedCredential: {
        findMany: vi.fn(async () => [credentialRow]),
        update: vi.fn(async (args: { data: Record<string, unknown> }) => {
          updatedArgs.push(args.data);
          return args.data;
        }),
      },
      learnerCredentialVisibility: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      appleWalletDeviceRegistration: { deleteMany: vi.fn(async () => ({ count: 0 })) },
      lmsIssuanceEvent: { updateMany: vi.fn(async () => ({ count: 0 })) },
      orgInvite: { findMany: vi.fn(async () => []), update: vi.fn(async () => ({ id: "inv" })) },
      issuanceBatch: { findMany: vi.fn(async () => []), update: vi.fn(async () => ({ id: "b" })) },
    };

    const prisma = {
      issuedCredential: tx.issuedCredential,
      lmsIssuanceEvent: { findMany: vi.fn(async () => []) },
      orgInvite: { findMany: vi.fn(async () => []) },
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    } as unknown as PrismaService;

    const uploaded = new Map<string, Buffer>();
    const storedDsar = new Map<string, Record<string, unknown>>();
    const dsarRepo = {
      create: vi.fn(async (data: Record<string, unknown>) => {
        const rec = {
          ...data,
          id: (data.id as string) ?? "dsar-f027",
          errorMessage: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        storedDsar.set(rec.id as string, rec);
        return rec;
      }),
      findByIdInOrg: vi.fn(async (_orgId: string, id: string) => storedDsar.get(id) ?? null),
      markCompleted: vi.fn(async (id: string, counts: Record<string, unknown>) => ({
        id,
        organizationId: "org-1",
        type: "ERASURE",
        status: "COMPLETED",
        subjectEmailHash: sha256Hex("ada@example.org"),
        requestedByUserId: "admin-1",
        affectedCredentialsCount: Number(counts.affectedCredentialsCount ?? 1),
        affectedEventsCount: Number(counts.affectedEventsCount ?? 0),
        exportStorageKey: null,
        errorMessage: null,
        completedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      markFailed: vi.fn(async () => undefined),
    } as unknown as DataSubjectRequestRepository;
    const orgRepo = {
      findActiveById: vi.fn(async () => ({
        id: "org-1",
        name: "Acme Edu",
        slug: "acme-edu",
        logoUrl: null,
      })),
    } as unknown as OrganizationRepository;
    const signingKeyService = {
      getActiveSigningMaterial: vi.fn(async () => ({
        keyId: "k-active",
        verificationMethodId: issuerKey.vmId,
        privateKeyPkcs8Pem: issuerKey.privateKeyPkcs8Pem,
        issuerDid: issuerKey.did,
      })),
    } as unknown as SigningKeyService;
    const encryption = {
      encrypt: vi.fn(async (plaintext: string) => plaintext),
      decrypt: vi.fn(async (ciphertext: string) => ciphertext),
    } as unknown as EncryptionService;
    const storage = {
      upload: vi.fn(async ({ key, body }: { key: string; body: Buffer }) => {
        uploaded.set(key, body);
      }),
      get: vi.fn(async (key: string) => ({
        body: uploaded.get(key)!,
        contentType: "application/octet-stream",
      })),
      delete: vi.fn(async () => undefined),
    } as unknown as StorageService;

    const statusListService = {
      buildStatusListUrl: vi.fn(
        (slug: string, listId: string) =>
          `https://issuer.example.org/orgs/${slug}/status-lists/${listId}`,
      ),
    } as unknown as StatusListService;

    const service = new PrivacyDsarService(
      prisma,
      dsarRepo,
      orgRepo,
      signingKeyService,
      statusListService,
      {
        getConfiguredBaseOrigin: () => "https://issuer.example.org",
        resolveActiveIssuerDid: vi.fn(async () => issuerKey.did),
      } as unknown as DidService,
      manager,
      encryption,
      storage,
    );

    // Art. 15 export includes achievementType, achievementMetadata, subjectMetadata
    const exp = await service.exportRecipientData("org-1", "admin-1", "ada@example.org");
    const dl = await service.downloadExport("org-1", exp.id);
    const parsedExport = JSON.parse(dl.json) as {
      credentials: Array<{
        achievementType: string | null;
        achievementMetadata: Record<string, unknown> | null;
        subjectMetadata: Record<string, unknown> | null;
      }>;
    };
    expect(parsedExport.credentials[0]?.achievementType).toBe("Certification");
    expect(parsedExport.credentials[0]?.achievementMetadata).toMatchObject({ humanCode: "CR-101" });
    expect(parsedExport.credentials[0]?.subjectMetadata).toMatchObject({
      licenseNumber: "SENSITIVE-999",
    });

    // Art. 17 erasure scrubs subjectMetadataJson and preserves achievement.id & non-PII achievementMetadata
    const erased = await service.eraseRecipientData("org-1", "admin-1", {
      email: "ada@example.org",
      confirmEmail: "ada@example.org",
    });
    expect(erased.erasedCredentialsCount).toBe(1);
    expect(updatedArgs).toHaveLength(1);
    expect(updatedArgs[0]?.subjectMetadataJson).toBe(Prisma.JsonNull);
    const resignedPayload = updatedArgs[0]?.signedPayloadJson as {
      credentialSubject: {
        licenseNumber?: string;
        creditsEarned?: number;
        achievement: { id: string; achievementType?: string; humanCode?: string };
      };
    };
    expect(resignedPayload.credentialSubject.licenseNumber).toBeUndefined();
    expect(resignedPayload.credentialSubject.creditsEarned).toBeUndefined();
    expect(resignedPayload.credentialSubject.achievement.id).toBe(originalAchievementId);
    expect(resignedPayload.credentialSubject.achievement.achievementType).toBe("Certification");
    expect(resignedPayload.credentialSubject.achievement.humanCode).toBe("CR-101");
  });
});
