import { generateKeyPairSync } from "node:crypto";
import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { extractEd25519PublicMaterial } from "../../providers/credentials/ed25519-multikey.util.js";
import { SelectiveDisclosurePointerError } from "../../providers/credentials/data-integrity-ecdsa-sd.util.js";
import { createLocalPemSigningMaterial } from "../../providers/credentials/local-credential-signer.js";
import type { SigningKeyMaterial } from "../../providers/credentials/credential-standard-provider.interface.js";
import { OrgStorageAccountingService } from "../../providers/storage/org-storage-accounting.service.js";
import { createEmptyEncodedBitstring } from "./bitstring.util.js";
import { CredentialsService } from "./credentials.service.js";
import { StatusListService } from "./status-list.service.js";

function createTestEd25519Material(): SigningKeyMaterial {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { publicKeyMultibase } = extractEd25519PublicMaterial(publicKey);
  return createLocalPemSigningMaterial({
    keyId: "key_0196f8a2b3c47abc8def012345",
    issuerDid: "did:web:localhost%3A4000:orgs:org_0196f8a2b3c47abc8def012345",
    verificationMethodId: "did:web:localhost%3A4000:orgs:org_0196f8a2b3c47abc8def012345#key-1",
    publicKeyMultibase,
    privateKeyPkcs8Pem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    algorithm: "Ed25519",
  });
}

describe("StatusListService fast-path allocation & CredentialsService decoupled signing (P2028 prevention)", () => {
  const orgId = "org_0196f8a2b3c47abc8def012345";
  const wsId = "ws_0196f8a2b3c47abc8def012345";

  it("allocates status list indices via single auto-committed shard-row increment without opening a transaction or locking organizations", async () => {
    const signingMaterial = createTestEd25519Material();
    const activeShard = {
      id: "stl_0196f8a2b3c47abc8def000001",
      organizationId: orgId,
      signingKeyId: signingMaterial.keyId,
      shardNumber: 1,
      purpose: "REVOCATION" as const,
      bitLength: 131_072,
      nextAvailableIndex: 42,
      encodedList: createEmptyEncodedBitstring(16),
      signedListCredentialJson: {},
      isFull: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const statusListRepository = {
      findActiveAvailableShard: vi.fn(async () => activeShard),
      findLatestShardNumber: vi.fn(async () => 1),
      create: vi.fn(),
      update: vi.fn(),
    };
    const signingKeyService = {
      getActiveSigningMaterial: vi.fn(async () => signingMaterial),
      getPlatformSigningMaterial: vi.fn(async () => signingMaterial),
    };
    const prisma = {
      organization: {
        findFirst: vi.fn(async () => ({ id: orgId })),
        update: vi.fn(),
      },
      statusList: {
        update: vi.fn(async () => ({
          id: activeShard.id,
          shardNumber: 1,
          purpose: "REVOCATION" as const,
          bitLength: 131_072,
          nextAvailableIndex: 43,
          isFull: false,
        })),
        updateMany: vi.fn(),
      },
      $transaction: vi.fn(),
    };
    const service = new StatusListService(
      prisma as never,
      {} as never,
      statusListRepository as never,
      {
        getConfiguredBaseOrigin: () => "https://issuer.example.org",
        resolvePlatformIssuerDid: vi.fn(async () => signingMaterial.issuerDid),
      } as never,
      signingKeyService as never,
    );

    const slot = await service.allocateSlot(orgId, "REVOCATION", undefined, signingMaterial);

    expect(slot).toEqual({
      statusListId: activeShard.id,
      shardNumber: 1,
      purpose: "REVOCATION",
      statusListIndex: 42,
      statusListUrl: `https://issuer.example.org/orgs/${orgId}/status-lists/${activeShard.id}`,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.organization.update).not.toHaveBeenCalled();
    expect(prisma.statusList.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: activeShard.id,
          isFull: false,
          nextAvailableIndex: { lt: 131_072 },
        },
        data: { nextAvailableIndex: { increment: 1 } },
      }),
    );
    expect(signingKeyService.getActiveSigningMaterial).not.toHaveBeenCalled();
    expect(signingKeyService.getPlatformSigningMaterial).not.toHaveBeenCalled();
  });

  it("falls back to a fresh org-locked transaction on last-slot P2025 race and reuses preloaded Ed25519 signing material", async () => {
    const signingMaterial = createTestEd25519Material();
    const nearlyFullShard = {
      id: "stl_0196f8a2b3c47abc8def000001",
      organizationId: orgId,
      signingKeyId: signingMaterial.keyId,
      shardNumber: 1,
      purpose: "REVOCATION" as const,
      bitLength: 8,
      nextAvailableIndex: 7,
      encodedList: createEmptyEncodedBitstring(8),
      signedListCredentialJson: {},
      isFull: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const statusListRepository = {
      findActiveAvailableShard: vi
        .fn()
        .mockResolvedValueOnce(nearlyFullShard)
        .mockResolvedValueOnce(null),
      findLatestShardNumber: vi.fn(async () => 1),
      create: vi.fn(async (data: Record<string, unknown>) => ({
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      update: vi.fn(),
    };
    const signingKeyService = {
      getActiveSigningMaterial: vi.fn(async () => signingMaterial),
      getPlatformSigningMaterial: vi.fn(async () => signingMaterial),
    };

    const tx = {
      organization: {
        update: vi.fn(async () => ({ id: orgId, deletedAt: null })),
      },
      statusList: {
        update: vi.fn(),
      },
    };
    const prisma = {
      organization: {
        findFirst: vi.fn(async () => ({ id: orgId })),
      },
      statusList: {
        update: vi.fn(async () => {
          throw Object.assign(new Error("Record not found"), { code: "P2025" });
        }),
      },
      $transaction: vi.fn(async (fn: (client: unknown) => Promise<unknown>, opts?: unknown) => {
        expect(opts).toEqual({ maxWait: 10_000, timeout: 15_000 });
        return fn(tx);
      }),
    };
    const service = new StatusListService(
      prisma as never,
      {} as never,
      statusListRepository as never,
      {
        getConfiguredBaseOrigin: () => "https://issuer.example.org",
        resolvePlatformIssuerDid: vi.fn(async () => signingMaterial.issuerDid),
      } as never,
      signingKeyService as never,
    );

    const slot = await service.allocateSlot(orgId, "REVOCATION", 8, signingMaterial);

    expect(slot.shardNumber).toBe(2);
    expect(slot.statusListIndex).toBe(0);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.organization.update).toHaveBeenCalledTimes(1);
    expect(statusListRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        shardNumber: 2,
        bitLength: 8,
        nextAvailableIndex: 1,
        isFull: false,
      }),
      tx,
    );
    // Preloaded Ed25519 platform key reused without triggering a KMS decrypt inside tx
    expect(signingKeyService.getActiveSigningMaterial).not.toHaveBeenCalled();
    expect(signingKeyService.getPlatformSigningMaterial).not.toHaveBeenCalled();
  });

  it("executes getActiveSigningMaterial, allocateSlot, and provider.sign strictly outside Prisma transactions, preserves zero quota charge on sign error, and reuses envelope across publicCode retries", async () => {
    const signingMaterial = createTestEd25519Material();
    const events: string[] = [];
    let insideTransaction = false;

    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>, opts?: unknown) => {
        expect(opts).toEqual({ maxWait: 10_000, timeout: 15_000 });
        insideTransaction = true;
        events.push("tx:start");
        try {
          return await fn({});
        } finally {
          events.push("tx:end");
          insideTransaction = false;
        }
      }),
    };

    const signingKeyService = {
      getActiveSigningMaterial: vi.fn(async () => {
        expect(insideTransaction).toBe(false);
        events.push("kms:decrypt");
        return signingMaterial;
      }),
      getPlatformSigningMaterial: vi.fn(async () => signingMaterial),
    };

    const statusListService = {
      allocateSlot: vi.fn(async () => {
        expect(insideTransaction).toBe(false);
        events.push("slot:allocate");
        return {
          statusListId: "stl_0196f8a2b3c47abc8def000001",
          shardNumber: 1,
          purpose: "REVOCATION" as const,
          statusListIndex: 7,
          statusListUrl: "https://issuer.example.org/orgs/org/status-lists/stl_1",
        };
      }),
      setBit: vi.fn(),
    };

    let signShouldFail = false;
    const provider = {
      sign: vi.fn(async () => {
        expect(insideTransaction).toBe(false);
        events.push("crypto:sign");
        if (signShouldFail) {
          throw new SelectiveDisclosurePointerError("Invalid mandatory pointer");
        }
        return {
          proofFormat: "DATA_INTEGRITY" as const,
          cryptosuite: "eddsa-rdfc-2022" as const,
          identitySalt: "salt123",
          signedPayloadJson: { id: "urn:cred:1" },
          publicSignedPayloadJson: null,
          proofSummaryJson: { type: "DataIntegrityProof" },
        };
      }),
    };

    let createAttempts = 0;
    const issuedCredentialRepository = {
      create: vi.fn(async (data: Record<string, unknown>) => {
        expect(insideTransaction).toBe(true);
        createAttempts += 1;
        events.push(`db:create:${createAttempts}`);
        if (createAttempts === 1) {
          throw Object.assign(new Error("Unique constraint failed on public_code"), {
            code: "P2002",
            meta: { target: ["public_code"] },
          });
        }
        return {
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      }),
    };

    const billingService = {
      reserveCredentialsQuota: vi.fn(async () => ({ meterQueued: false })),
      reserveTestCredentialsQuota: vi.fn(async () => undefined),
    };

    const credentialsService = new CredentialsService(
      prisma as never,
      {
        findActiveById: vi.fn(async () => ({
          id: orgId,
          name: "Acme",
          slug: "acme",
          issuerWebsiteUrl: null,
          logoUrl: null,
          attachedEndorsementsJson: null,
        })),
      } as never,
      issuedCredentialRepository as never,
      statusListService as never,
      signingKeyService as never,
      {
        getConfiguredBaseOrigin: () => "https://issuer.example.org",
        resolvePlatformIssuerDid: vi.fn(async () => signingMaterial.issuerDid),
      } as never,
      { getProvider: () => provider } as never,
      billingService as never,
    );

    // 1. Happy path with 1 publicCode collision: KMS + sign run ONCE outside tx, insert retries cleanly
    const result = await credentialsService.issueDirectCredentialWithMeta(orgId, wsId, {
      recipientName: "Ada Lovelace",
      recipientEmail: "ada@example.org",
      achievementName: "Distributed Systems",
      achievementDescription: "Completed distributed systems track.",
    });

    expect(result.deduplicated).toBe(false);
    expect(signingKeyService.getActiveSigningMaterial).toHaveBeenCalledTimes(1);
    expect(provider.sign).toHaveBeenCalledTimes(1);
    expect(statusListService.allocateSlot).toHaveBeenCalledTimes(1);
    expect(issuedCredentialRepository.create).toHaveBeenCalledTimes(2);
    expect(events).toEqual([
      "kms:decrypt",
      "slot:allocate",
      "crypto:sign",
      "tx:start",
      "db:create:1",
      "tx:end",
      "tx:start",
      "db:create:2",
      "tx:end",
    ]);

    // 2. SelectiveDisclosurePointerError maps to BadRequestException and NEVER reserves quota
    billingService.reserveCredentialsQuota.mockClear();
    signShouldFail = true;
    await expect(
      credentialsService.issueDirectCredentialWithMeta(orgId, wsId, {
        recipientName: "Grace Hopper",
        recipientEmail: "grace@example.org",
        achievementName: "Compilers",
        achievementDescription: "Completed compiler track.",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(billingService.reserveCredentialsQuota).not.toHaveBeenCalled();
  });

  it("retries transient Prisma P2028 once inside OrgStorageAccountingService without dropping byte accounting", async () => {
    let attempts = 0;
    const upsert = vi.fn(async () => ({ storageKey: "private/a.png" }));
    const orgUpdate = vi.fn(async () => ({ storageUsedBytes: 2048n }));
    const prisma = {
      storageObjectStat: {
        findMany: vi.fn(async () => []),
        findUnique: vi.fn(async () => null),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<void>, opts?: unknown) => {
        expect(opts).toEqual({ maxWait: 10_000, timeout: 15_000 });
        attempts += 1;
        if (attempts === 1) {
          throw Object.assign(new Error("Transaction API error: Unable to start a transaction"), {
            code: "P2028",
          });
        }
        await fn({
          organization: {
            findFirst: vi.fn(async () => ({ id: orgId })),
            update: orgUpdate,
          },
          storageObjectStat: {
            findUnique: vi.fn(async () => null),
            upsert,
          },
        });
      }),
    };

    const storageService = {
      upload: vi.fn(async () => ({ key: "private/a.png", sizeBytes: 2048 })),
      delete: vi.fn(async () => undefined),
    };

    const accounting = new OrgStorageAccountingService(
      storageService as never,
      prisma as never,
      undefined,
    );

    await accounting.uploadForOrg({
      organizationId: orgId,
      key: "private/a.png",
      body: Buffer.alloc(2048),
      contentType: "image/png",
      category: "artifact",
      enforceQuota: false,
    });

    expect(attempts).toBe(2);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(orgUpdate).toHaveBeenCalledTimes(1);
  });

  it("re-reads fresh encodedList under row lock in getSignedStatusListCredential so concurrent setBit revocations are never overwritten by stale pre-KMS reads", async () => {
    const signingMaterial = createTestEd25519Material();
    const staleEncodedList = createEmptyEncodedBitstring(16);
    const { setBitstringBit, getBitstringBit } = await import("./bitstring.util.js");
    const revokedEncodedList = setBitstringBit(staleEncodedList, 3, true);
    const listId = "stl_0196f8a2b3c47abc8def000099";

    const persistedUpdates: Array<Record<string, unknown>> = [];
    const statusListRepository = {
      findByIdInOrg: vi.fn(async () => ({
        id: listId,
        organizationId: orgId,
        signingKeyId: "key_old_rotated",
        shardNumber: 1,
        purpose: "REVOCATION" as const,
        bitLength: 16,
        nextAvailableIndex: 4,
        encodedList: staleEncodedList,
        signedListCredentialJson: null,
        isFull: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
      update: vi.fn(async (_id: string, data: Record<string, unknown>) => {
        persistedUpdates.push(data);
        return data;
      }),
    };

    const tx = {
      statusList: {
        update: vi.fn(async () => ({
          id: listId,
          purpose: "REVOCATION" as const,
          // Simulates a concurrent setBit committing while KMS decrypt was in flight
          encodedList: revokedEncodedList,
          signingKeyId: "key_old_rotated",
          signedListCredentialJson: null,
        })),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: unknown) => Promise<unknown>, opts?: unknown) => {
        expect(opts).toEqual({ maxWait: 10_000, timeout: 15_000 });
        return fn(tx);
      }),
    };

    const service = new StatusListService(
      prisma as never,
      { findActiveById: vi.fn(async () => ({ id: orgId })) } as never,
      statusListRepository as never,
      {
        getConfiguredBaseOrigin: () => "https://issuer.example.org",
        resolvePlatformIssuerDid: vi.fn(async () => signingMaterial.issuerDid),
      } as never,
      {
        ensureOrganizationHasActiveKey: vi.fn(async () => ({ id: signingMaterial.keyId })),
        getPlatformSigningMaterial: vi.fn(async () => signingMaterial),
        getActiveSigningMaterial: vi.fn(async () => signingMaterial),
      } as never,
    );

    const signedDoc = await service.getSignedStatusListCredential(orgId, listId);
    const subject = signedDoc.credentialSubject as { encodedList: string };
    expect(subject.encodedList).toBe(revokedEncodedList);
    expect(getBitstringBit(subject.encodedList, 3)).toBe(true);
    expect(tx.statusList.update).toHaveBeenCalledTimes(1);
    expect(persistedUpdates).toHaveLength(1);
  });

  it("rejects invalid mandatory JSON pointers and over-quota pre-flight before KMS decrypt or status list slot allocation", async () => {
    const signingKeyService = {
      getActiveSigningMaterial: vi.fn(),
    };
    const statusListService = {
      allocateSlot: vi.fn(),
      setBit: vi.fn(),
    };
    const billingService = {
      preflightCredentialsQuota: vi.fn(async () => {
        throw new BadRequestException("Over quota preflight");
      }),
      reserveCredentialsQuota: vi.fn(),
    };

    const credentialsService = new CredentialsService(
      { $transaction: vi.fn() } as never,
      {
        findActiveById: vi.fn(async () => ({
          id: orgId,
          name: "Acme",
          slug: "acme",
          issuerWebsiteUrl: null,
          logoUrl: null,
          attachedEndorsementsJson: null,
        })),
      } as never,
      { create: vi.fn() } as never,
      statusListService as never,
      signingKeyService as never,
      { getConfiguredBaseOrigin: () => "https://issuer.example.org" } as never,
      { getProvider: () => ({ sign: vi.fn() }) } as never,
      billingService as never,
    );

    // 1. Malformed mandatory pointer rejected before quota preflight, KMS, or slot allocation
    await expect(
      credentialsService.issueDirectCredentialWithMeta(orgId, wsId, {
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@example.org",
        achievementName: "Privacy",
        achievementDescription: "Completed privacy track.",
        cryptosuite: "ecdsa-sd-2023",
        mandatoryPointers: ["missing-leading-slash"],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(signingKeyService.getActiveSigningMaterial).not.toHaveBeenCalled();
    expect(statusListService.allocateSlot).not.toHaveBeenCalled();

    // 2. Over-quota preflight rejected before KMS or slot allocation
    await expect(
      credentialsService.issueDirectCredentialWithMeta(orgId, wsId, {
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@example.org",
        achievementName: "Privacy",
        achievementDescription: "Completed privacy track.",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(billingService.preflightCredentialsQuota).toHaveBeenCalledTimes(1);
    expect(signingKeyService.getActiveSigningMaterial).not.toHaveBeenCalled();
    expect(statusListService.allocateSlot).not.toHaveBeenCalled();
  });
});
