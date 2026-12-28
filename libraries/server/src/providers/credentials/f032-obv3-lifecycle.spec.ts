import { generateKeyPairSync } from "node:crypto";
import { ConflictException, NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import {
  createEmptyEncodedBitstring,
  getBitstringBit,
  setBitstringBit,
} from "../../domains/credentials/bitstring.util.js";
import { StatusListService } from "../../domains/credentials/status-list.service.js";
import {
  deriveDocumentEcdsaSd2023,
  verifyDocumentEcdsaSd2023,
} from "./data-integrity-ecdsa-sd.util.js";
import { extractEd25519PublicMaterial } from "./ed25519-multikey.util.js";
import {
  OBV3_ACHIEVEMENT_SCHEMA_URL,
  validateAchievementForVerifier,
  validateStrictIssuanceSchema,
} from "./obv3-schema-validator.util.js";
import { createLocalPemSigningMaterial } from "./local-credential-signer.js";
import { OpenBadgesV3Provider } from "./open-badges-v3.provider.js";
import { extractP256PublicMaterial } from "./p256-multikey.util.js";

function createEd25519Key(
  issuerDid = "did:web:certs.example.org:orgs:org_0196f8a2b3c47abc8def012345",
) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { publicKeyMultibase } = extractEd25519PublicMaterial(publicKey);
  return createLocalPemSigningMaterial({
    keyId: "key_0196f8a2b3c47abc8def012345",
    issuerDid,
    verificationMethodId: `${issuerDid}#key-1`,
    publicKeyMultibase,
    privateKeyPkcs8Pem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    algorithm: "Ed25519",
  });
}

function createP256Key(
  issuerDid = "did:web:certs.example.org:orgs:org_0196f8a2b3c47abc8def012345",
) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { publicKeyMultibase } = extractP256PublicMaterial(publicKey);
  return createLocalPemSigningMaterial({
    keyId: "key_0196f8a2b3c47abc8def012346",
    issuerDid,
    verificationMethodId: `${issuerDid}#p256-1`,
    algorithm: "P-256",
    publicKeyMultibase,
    privateKeyPkcs8Pem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  });
}

describe("F032 OBv3 Scheduled validFrom, Status Modes & Bitstring StatusList Conformance", () => {
  const provider = new OpenBadgesV3Provider();
  const baseOrigin = "https://api.example.org";
  const orgId = "org_0196f8a2b3c47abc8def012345";

  it("emits validFrom separately from awardedDate, passes strict 1EdTech schema for REVOCATION_ONLY and SUSPENSION_ONLY, and rejects validFrom >= expiresAt (AC-1, AC-2, AC-3)", async () => {
    const key = createEd25519Key();
    const issuedAt = new Date("2026-12-23T12:00:00.000Z");
    const futureValidFrom = new Date("2030-06-01T09:00:00.000Z");
    const expiresAt = new Date("2031-06-01T09:00:00.000Z");

    // 1. REVOCATION_ONLY (default single object)
    const revOnly = await provider.sign({
      credentialId: "crd_0196f8a2b3c47abc8def012345",
      credentialUri: `${baseOrigin}/api/public/credentials/crd_0196f8a2b3c47abc8def012345`,
      issuer: { did: key.issuerDid, name: "Acme Academy", url: "https://acme.example.org" },
      subject: {
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@example.org",
        achievementName: "Scheduled Honors",
        achievementDescription: "Scheduled release credential.",
        issuedAt,
        validFrom: futureValidFrom,
        expiresAt,
        statusEntries: [
          {
            id: `${baseOrigin}/orgs/${orgId}/status-lists/stl_0196f8a2b3c47abc8def012345#0`,
            statusListCredential: `${baseOrigin}/orgs/${orgId}/status-lists/stl_0196f8a2b3c47abc8def012345`,
            statusListIndex: "0",
            statusPurpose: "revocation",
          },
        ],
      },
      signingKey: key,
    });

    const revOnlyDoc = revOnly.signedPayloadJson!;
    expect(revOnlyDoc.validFrom).toBe(futureValidFrom.toISOString());
    expect(revOnlyDoc.awardedDate).toBe(issuedAt.toISOString());
    expect(revOnlyDoc.validUntil).toBe(expiresAt.toISOString());
    expect(Array.isArray(revOnlyDoc.credentialStatus)).toBe(false);
    expect((revOnlyDoc.credentialStatus as Record<string, unknown>).statusPurpose).toBe(
      "revocation",
    );
    const strictRev = validateStrictIssuanceSchema(revOnlyDoc);
    expect(strictRev.valid, JSON.stringify(strictRev.errors)).toBe(true);

    // 2. SUSPENSION_ONLY (single object with statusPurpose: "suspension")
    const suspOnly = await provider.sign({
      credentialId: "crd_0196f8a2b3c47abc8def012346",
      credentialUri: `${baseOrigin}/api/public/credentials/crd_0196f8a2b3c47abc8def012346`,
      issuer: { did: key.issuerDid, name: "Acme Academy", url: "https://acme.example.org" },
      subject: {
        recipientName: "Grace Hopper",
        recipientEmail: "grace@example.org",
        achievementName: "Active License",
        achievementDescription: "Renewable professional license.",
        issuedAt,
        statusEntries: [
          {
            id: `${baseOrigin}/orgs/${orgId}/status-lists/stl_0196f8a2b3c47abc8def012346#0`,
            statusListCredential: `${baseOrigin}/orgs/${orgId}/status-lists/stl_0196f8a2b3c47abc8def012346`,
            statusListIndex: "0",
            statusPurpose: "suspension",
          },
        ],
      },
      signingKey: key,
    });

    const suspOnlyDoc = suspOnly.signedPayloadJson!;
    expect(Array.isArray(suspOnlyDoc.credentialStatus)).toBe(false);
    expect((suspOnlyDoc.credentialStatus as Record<string, unknown>).statusPurpose).toBe(
      "suspension",
    );
    const strictSusp = validateStrictIssuanceSchema(suspOnlyDoc);
    expect(strictSusp.valid, JSON.stringify(strictSusp.errors)).toBe(true);

    // 3. validFrom >= expiresAt rejected at provider boundary
    await expect(
      provider.sign({
        credentialId: "crd_0196f8a2b3c47abc8def012347",
        credentialUri: `${baseOrigin}/api/public/credentials/crd_0196f8a2b3c47abc8def012347`,
        issuer: { did: key.issuerDid, name: "Acme Academy", url: "https://acme.example.org" },
        subject: {
          recipientName: "Invalid Window",
          recipientEmail: "bad@example.org",
          achievementName: "Bad Window",
          achievementDescription: "Invalid validity window.",
          issuedAt,
          validFrom: expiresAt,
          expiresAt,
        },
        signingKey: key,
      }),
    ).rejects.toThrow(/validFrom/i);
  });

  it("emits 2-entry W3C VC 2.0 credentialStatus array for REVOCATION_AND_SUSPENSION, passes verifier schema, and preserves both entries under ecdsa-sd-2023 selective disclosure (AC-4)", async () => {
    const p256Key = createP256Key();
    const issuedAt = new Date("2026-12-23T12:00:00.000Z");

    const dual = await provider.sign({
      credentialId: "crd_0196f8a2b3c47abc8def012348",
      credentialUri: `${baseOrigin}/api/public/credentials/crd_0196f8a2b3c47abc8def012348`,
      cryptosuite: "ecdsa-sd-2023",
      issuer: { did: p256Key.issuerDid, name: "Acme Academy", url: "https://acme.example.org" },
      subject: {
        recipientName: "Alan Turing",
        recipientEmail: "alan@example.org",
        achievementName: "Cryptography Board License",
        achievementDescription: "Supports both temporary suspension and permanent revocation.",
        achievementCriteriaNarrative: "Optional narrative that may be redacted.",
        issuedAt,
        statusEntries: [
          {
            id: `${baseOrigin}/orgs/${orgId}/status-lists/stl_0196f8a2b3c47abc8def012345#1`,
            statusListCredential: `${baseOrigin}/orgs/${orgId}/status-lists/stl_0196f8a2b3c47abc8def012345`,
            statusListIndex: "1",
            statusPurpose: "revocation",
          },
          {
            id: `${baseOrigin}/orgs/${orgId}/status-lists/stl_0196f8a2b3c47abc8def012346#1`,
            statusListCredential: `${baseOrigin}/orgs/${orgId}/status-lists/stl_0196f8a2b3c47abc8def012346`,
            statusListIndex: "1",
            statusPurpose: "suspension",
          },
        ],
      },
      signingKey: p256Key,
    });

    const dualDoc = dual.signedPayloadJson!;
    const statusList = dualDoc.credentialStatus as Array<Record<string, unknown>>;
    expect(Array.isArray(statusList)).toBe(true);
    expect(statusList).toHaveLength(2);
    expect(statusList.map((entry) => entry.statusPurpose)).toEqual(["revocation", "suspension"]);

    // Verifier-mode widened OBv3 schema accepts 2-element credentialStatus array
    const verifierValidation = validateAchievementForVerifier(dualDoc, OBV3_ACHIEVEMENT_SCHEMA_URL);
    expect(verifierValidation.valid, JSON.stringify(verifierValidation.errors)).toBe(true);

    // Derive mandatory-only ecdsa-sd-2023 proof (no optional pointers selected)
    const { derivedDocument } = await deriveDocumentEcdsaSd2023({
      baseDocument: dualDoc,
      selectivePointers: [],
    });

    const derivedStatus = derivedDocument.credentialStatus as Array<Record<string, unknown>>;
    expect(Array.isArray(derivedStatus)).toBe(true);
    expect(derivedStatus).toHaveLength(2);
    expect(derivedStatus.map((entry) => entry.statusPurpose)).toEqual(["revocation", "suspension"]);

    const verifiedDerived = await verifyDocumentEcdsaSd2023({
      payload: derivedDocument,
      resolveVerificationMethod: async (vmId) =>
        vmId === p256Key.verificationMethodId
          ? {
              id: vmId,
              controller: p256Key.issuerDid,
              publicKeyMultibase: p256Key.publicKeyMultibase,
            }
          : null,
    });
    expect(verifiedDerived.signatureValid).toBe(true);
    expect(verifiedDerived.selectiveDisclosure?.isDerivedProof).toBe(true);
  });

  it("enforces monotonic REVOCATION irreversibility (409), reversible SUSPENSION toggling, and org isolation in StatusListService.setBit (F032 §4.1, §5)", async () => {
    const key = createEd25519Key();
    let storedEncodedList = createEmptyEncodedBitstring(16);
    let storedPurpose: "REVOCATION" | "SUSPENSION" = "SUSPENSION";

    const statusListRepository = {
      update: vi.fn(async (_id: string, data: Record<string, unknown>) => {
        if (typeof data.encodedList === "string") {
          storedEncodedList = data.encodedList;
        }
        return {
          id: "stl_0196f8a2b3c47abc8def012345",
          organizationId: orgId,
          signingKeyId: key.keyId,
          shardNumber: 0,
          purpose: storedPurpose,
          bitLength: 16,
          nextAvailableIndex: 1,
          encodedList: storedEncodedList,
          signedListCredentialJson: data.signedListCredentialJson ?? {},
          isFull: false,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      }),
    };

    const didService = {
      getConfiguredBaseOrigin: () => baseOrigin,
      getOrganizationDidUri: () => key.issuerDid,
      resolvePlatformIssuerDid: vi.fn(async () => key.issuerDid),
    };

    const signingKeyService = {
      getActiveSigningMaterial: vi.fn(async () => key),
      getPlatformSigningMaterial: vi.fn(async () => key),
    };

    const service = new StatusListService(
      {} as never,
      {} as never,
      statusListRepository as never,
      didService as never,
      signingKeyService as never,
    );

    const makeTx = () =>
      ({
        statusList: {
          update: vi.fn(async () => ({
            id: "stl_0196f8a2b3c47abc8def012345",
            organizationId: orgId,
            purpose: storedPurpose,
            bitLength: 16,
            encodedList: storedEncodedList,
          })),
        },
        organization: {
          findFirst: vi.fn(async () => ({ id: orgId })),
        },
      }) as never;

    // 1. Cross-org mismatch rejected before mutating bitstring
    await expect(
      service.setBit(
        makeTx(),
        "stl_0196f8a2b3c47abc8def012345",
        0,
        true,
        "org_0196f8a2b3c47abc8def099999",
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    // 2. SUSPENSION allows 0 -> 1 -> 0 reversible toggle and signs statusPurpose: "suspension"
    const suspended = await service.setBit(
      makeTx(),
      "stl_0196f8a2b3c47abc8def012345",
      0,
      true,
      orgId,
    );
    expect(getBitstringBit(suspended.encodedList, 0)).toBe(true);
    expect(
      (
        (suspended.signedListCredentialJson as Record<string, unknown>).credentialSubject as Record<
          string,
          unknown
        >
      ).statusPurpose,
    ).toBe("suspension");

    const reinstated = await service.setBit(
      makeTx(),
      "stl_0196f8a2b3c47abc8def012345",
      0,
      false,
      orgId,
    );
    expect(getBitstringBit(reinstated.encodedList, 0)).toBe(false);

    // 3. REVOCATION rejects 1 -> 0 with 409 ConflictException
    storedPurpose = "REVOCATION";
    storedEncodedList = setBitstringBit(createEmptyEncodedBitstring(16), 0, true, 16);
    await expect(
      service.setBit(makeTx(), "stl_0196f8a2b3c47abc8def012345", 0, false, orgId),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
