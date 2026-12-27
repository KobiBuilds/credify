import { BadRequestException, NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../database/prisma.service.js";
import type { DataSubjectRequestRepository } from "../../database/repositories/data-subject-request.repository.js";
import type { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import type { CredentialStandardManager } from "../../providers/credentials/credential-standard.manager.js";
import type { EncryptionService } from "../../providers/encryption/encryption.service.js";
import type { StorageService } from "../../providers/storage/storage.service.js";
import type { StatusListService } from "../credentials/status-list.service.js";
import type { AsyncJobsService } from "../jobs/async-jobs.service.js";
import type { DidService } from "../keys/did.service.js";
import type { SigningKeyService } from "../keys/signing-key.service.js";
import type { AuditLogService } from "./audit-log.service.js";
import { PrivacyDsarService, sha256Hex } from "./privacy-dsar.service.js";

describe("PrivacyDsarService (F023)", () => {
  it("encrypts GDPR Article 15 exports before storing and decrypts cleanly on download", async () => {
    const uploaded = new Map<string, Buffer>();
    const prisma = {
      issuedCredential: {
        findMany: vi.fn(async () => [
          {
            id: "cred-1",
            workspaceId: "ws-1",
            standardType: "OBV3",
            status: "ACTIVE",
            revision: 1,
            recipientName: "Ada Lovelace",
            recipientEmail: "ada@example.edu",
            achievementName: "Analytical Engine",
            achievementDescription: "Completed course",
            issuedAt: new Date("2026-11-01T00:00:00.000Z"),
            expiresAt: null,
            revokedAt: null,
            revocationReason: null,
            firstViewedAt: new Date("2026-11-02T00:00:00.000Z"),
            claimedAt: new Date("2026-11-03T00:00:00.000Z"),
            erasedAt: null,
            customFieldsJson: { cohort: "2026" },
            evidenceJson: null,
          },
        ]),
      },
      lmsIssuanceEvent: { findMany: vi.fn(async () => []) },
      orgInvite: { findMany: vi.fn(async () => []) },
    } as unknown as PrismaService;

    const storedRecords = new Map<string, Record<string, unknown>>();
    const dsarRepo = {
      create: vi.fn(async (data: Record<string, unknown>) => {
        const rec = {
          ...data,
          id: (data.id as string) ?? "dsar-1",
          errorMessage: null,
          createdAt: new Date("2026-12-01T00:00:00.000Z"),
          updatedAt: new Date("2026-12-01T00:00:00.000Z"),
        };
        storedRecords.set(rec.id as string, rec);
        return rec;
      }),
      findByIdInOrg: vi.fn(async (orgId: string, id: string) => {
        const rec = storedRecords.get(id);
        return rec && rec.organizationId === orgId ? rec : null;
      }),
    } as unknown as DataSubjectRequestRepository;

    const orgRepo = {
      findActiveById: vi.fn(async () => ({
        id: "org-1",
        name: "Acme Edu",
        slug: "acme-edu",
        logoUrl: null,
      })),
    } as unknown as OrganizationRepository;

    const encryption = {
      encrypt: vi.fn(async (plaintext: string, aad: string) => `ENC(${aad})::${plaintext}`),
      decrypt: vi.fn(async (ciphertext: string, aad: string) => {
        const prefix = `ENC(${aad})::`;
        if (!ciphertext.startsWith(prefix)) throw new Error("AAD mismatch");
        return ciphertext.slice(prefix.length);
      }),
    } as unknown as EncryptionService;

    const storage = {
      upload: vi.fn(async ({ key, body }: { key: string; body: Buffer }) => {
        uploaded.set(key, body);
      }),
      get: vi.fn(async (key: string) => ({
        body: uploaded.get(key)!,
        contentType: "application/octet-stream",
      })),
    } as unknown as StorageService;

    const asyncJobs = {
      createJob: vi.fn(async () => ({ id: "job-1" })),
    } as unknown as AsyncJobsService;
    const auditLog = {
      recordBestEffort: vi.fn(async () => undefined),
    } as unknown as AuditLogService;

    const service = new PrivacyDsarService(
      prisma,
      dsarRepo,
      orgRepo,
      {} as SigningKeyService,
      {} as StatusListService,
      { getConfiguredBaseOrigin: () => "https://api.credify.test" } as unknown as DidService,
      {} as CredentialStandardManager,
      encryption,
      storage,
      undefined,
      asyncJobs,
      auditLog,
    );

    const exported = await service.exportRecipientData("org-1", "admin-1", "Ada@Example.EDU");
    expect(exported.type).toBe("EXPORT");
    expect(exported.status).toBe("COMPLETED");
    expect(exported.subjectEmailHash).toBe(sha256Hex("ada@example.edu"));
    expect(exported.hasDownloadableExport).toBe(true);
    expect(asyncJobs.createJob).toHaveBeenCalledWith(
      expect.objectContaining({ type: "DATA_EXPORT", workspaceId: null }),
    );

    const downloaded = await service.downloadExport("org-1", exported.id);
    const parsed = JSON.parse(downloaded.json) as {
      subjectEmail: string;
      credentials: Array<{ firstViewedAt: string | null; claimedAt: string | null }>;
    };
    expect(parsed.subjectEmail).toBe("ada@example.edu");
    expect(parsed.credentials[0]?.firstViewedAt).toBe("2026-11-02T00:00:00.000Z");
    expect(parsed.credentials[0]?.claimedAt).toBe("2026-11-03T00:00:00.000Z");

    await expect(service.downloadExport("other-org", exported.id)).rejects.toThrow(
      NotFoundException,
    );
  });

  it("rejects erasure when confirmEmail does not match email", async () => {
    const service = new PrivacyDsarService(
      {} as PrismaService,
      {} as DataSubjectRequestRepository,
      {} as OrganizationRepository,
      {} as SigningKeyService,
      {} as StatusListService,
      {} as DidService,
      {} as CredentialStandardManager,
      {} as EncryptionService,
      {} as StorageService,
    );

    await expect(
      service.eraseRecipientData("org-1", "admin-1", {
        email: "ada@example.edu",
        confirmEmail: "other@example.edu",
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it("re-signs OBv3 envelopes outside DB transactions with optimistic CAS, scrubs batch/roster storage files, and deletes artifacts strictly post-commit (F039 AC-5)", async () => {
    const events: string[] = [];
    let insideTx = false;
    const storageBlobs = new Map<string, Buffer>([
      [
        "batches/org-1/batch-1/items.json",
        Buffer.from(
          JSON.stringify([
            { recipientName: "Ada Lovelace", recipientEmail: "ada@example.edu" },
            { recipientName: "Grace Hopper", recipientEmail: "grace@example.edu" },
          ]),
          "utf8",
        ),
      ],
      [
        "rosters/org-1/rst-1/parsed-raw.json",
        Buffer.from(
          JSON.stringify({
            headers: ["Name", "Email"],
            rows: [{ Name: "Ada Lovelace", Email: "ada@example.edu" }],
          }),
          "utf8",
        ),
      ],
    ]);

    const tx = {
      learnerCredentialVisibility: { deleteMany: vi.fn(async () => ({ count: 1 })) },
      appleWalletDeviceRegistration: { deleteMany: vi.fn(async () => ({ count: 1 })) },
      lmsIssuanceEvent: { updateMany: vi.fn(async () => ({ count: 1 })) },
      orgInvite: {
        findMany: vi.fn(async () => [{ id: "inv-1", revokedAt: null }]),
        update: vi.fn(async () => ({ id: "inv-1" })),
      },
    };

    const prisma = {
      issuedCredential: {
        findMany: vi.fn(async () => [
          {
            id: "cred-1",
            issuerDid: "did:web:custom.acme.edu",
            standardType: "OBV3",
            proofFormat: "DATA_INTEGRITY",
            revision: 2,
            statusListId: "sl-1",
            statusListIndex: 4,
            achievementName: "Cloud Architect",
            achievementDescription: "Passed exam",
            achievementCriteriaNarrative: null,
            achievementImageUrl: null,
            signedPayloadJson: {
              validFrom: "2026-10-01T00:00:00.000Z",
            },
            issuedAt: new Date("2026-10-01T00:00:00.000Z"),
            expiresAt: null,
            erasedAt: null,
            certificatePdfKey: "private/cred-1.pdf",
            certificatePngKey: "private/cred-1.png",
            certificateSvgKey: "private/cred-1.svg",
            badgePngKey: "private/cred-1-badge.png",
            badgeSvgKey: "private/cred-1-badge.svg",
            ogImageKey: "private/cred-1-og.png",
          },
        ]),
        updateMany: vi.fn(
          async ({
            where,
            data,
          }: {
            where: Record<string, unknown>;
            data: Record<string, unknown>;
          }) => {
            expect(insideTx).toBe(false);
            events.push("db.cas.cred");
            expect(where).toMatchObject({ id: "cred-1", revision: 2, erasedAt: null });
            expect(data).not.toHaveProperty("deletedAt");
            expect(data).not.toHaveProperty("status");
            expect(data.issuerDid).toBe("did:web:custom.acme.edu");
            expect(data.recipientName).toBe("Redacted Recipient");
            expect(data.revision).toBe(3);
            return { count: 1 };
          },
        ),
        findUnique: vi.fn(),
      },
      issuanceBatch: {
        findMany: vi.fn(async () => [
          {
            id: "batch-1",
            itemsStorageKey: "batches/org-1/batch-1/items.json",
            errorsStorageKey: null,
            errorsJson: [
              { index: 0, recipientEmail: "ada@example.edu", reason: "Bad row ada@example.edu" },
            ],
          },
        ]),
        update: vi.fn(
          async ({
            data,
          }: {
            data: { errorsJson: Array<{ recipientEmail: string; reason: string }> };
          }) => {
            expect(data.errorsJson[0]?.recipientEmail).toBe("[REDACTED]");
            expect(data.errorsJson[0]?.reason).not.toContain("ada@example.edu");
            return { id: "batch-1" };
          },
        ),
      },
      rosterPreflight: {
        findMany: vi.fn(async () => [
          {
            id: "rst-1",
            status: "STAGED",
            rawStorageKey: "rosters/org-1/rst-1/parsed-raw.json",
            overflowPreviewsStorageKey: "rosters/org-1/rst-1/overflow.json",
            rowOverridesJson: {
              "0": { recipientName: "Ada Lovelace", recipientEmail: "ada@example.edu" },
            },
          },
        ]),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          expect(data.overflowPreviewsStorageKey).toBeNull();
          expect(data.status).toBe("EXPIRED");
          return { id: "rst-1" };
        }),
      },
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => {
        insideTx = true;
        try {
          const res = await fn(tx);
          events.push("tx.commit");
          return res;
        } finally {
          insideTx = false;
        }
      }),
    } as unknown as PrismaService;

    const dsarRepo = {
      create: vi.fn(async () => ({ id: "dsar-erase-1" })),
      markCompleted: vi.fn(async () => ({
        id: "dsar-erase-1",
        organizationId: "org-1",
        type: "ERASURE",
        status: "COMPLETED",
        subjectEmailHash: sha256Hex("ada@example.edu"),
        requestedByUserId: "admin-1",
        affectedCredentialsCount: 1,
        affectedEventsCount: 4,
        exportStorageKey: null,
        errorMessage: null,
        completedAt: new Date("2026-12-01T00:00:00.000Z"),
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        updatedAt: new Date("2026-12-01T00:00:00.000Z"),
      })),
      markFailed: vi.fn(async () => undefined),
    } as unknown as DataSubjectRequestRepository;

    const storage = {
      get: vi.fn(async (key: string) => {
        const body = storageBlobs.get(key);
        if (!body) throw new Error("Not found");
        return { body, contentType: "application/json" };
      }),
      upload: vi.fn(async ({ key, body }: { key: string; body: Buffer }) => {
        storageBlobs.set(key, body);
        events.push(`storage.upload:${key}`);
      }),
      delete: vi.fn(async (key: string) => {
        storageBlobs.delete(key);
        events.push(`storage.delete:${key}`);
      }),
    } as unknown as StorageService;

    const standardManager = {
      getProvider: vi.fn(() => ({
        sign: vi.fn(async () => {
          expect(insideTx).toBe(false);
          return {
            proofFormat: "DATA_INTEGRITY",
            identitySalt: "new-salt",
            signedPayloadJson: { proof: { type: "DataIntegrityProof" } },
            proofSummaryJson: { cryptosuite: "eddsa-rdfc-2022" },
          };
        }),
      })),
    } as unknown as CredentialStandardManager;

    const auditLog = { record: vi.fn(async () => undefined) } as unknown as AuditLogService;

    const service = new PrivacyDsarService(
      prisma,
      dsarRepo,
      {
        findActiveById: vi.fn(async () => ({
          id: "org-1",
          name: "Acme",
          slug: "acme",
          logoUrl: null,
        })),
      } as unknown as OrganizationRepository,
      {
        getSigningMaterialForDid: vi.fn(async (_orgId: string, did: string) => ({
          didFallbackUsed: false,
          material: {
            keyId: "key-active",
            issuerDid: did,
            verificationMethodId: `${did}#key-1`,
            publicKeyMultibase: "z6Mk...",
            algorithm: "Ed25519",
            signer: {
              keyId: "key-active",
              verificationMethodId: `${did}#key-1`,
              issuerDid: did,
              algorithm: "Ed25519",
              publicKeyMultibase: "z6Mk...",
              sign: vi.fn(async () => new Uint8Array(64)),
            },
          },
        })),
      } as unknown as SigningKeyService,
      {
        buildStatusListUrl: vi.fn(() => "https://api.credify.test/orgs/acme/status-lists/sl-1"),
      } as unknown as StatusListService,
      { getConfiguredBaseOrigin: () => "https://api.credify.test" } as unknown as DidService,
      standardManager,
      {} as EncryptionService,
      storage,
      undefined,
      undefined,
      auditLog,
    );

    const res = await service.eraseRecipientData("org-1", "admin-1", {
      email: "ada@example.edu",
      confirmEmail: "ADA@EXAMPLE.EDU",
    });

    expect(res.erasedCredentialsCount).toBe(1);
    expect(res.deletedArtifactsCount).toBe(6);
    expect(events.lastIndexOf("tx.commit")).toBeLessThan(
      events.indexOf("storage.delete:private/cred-1.pdf"),
    );
    expect(events).toContain("storage.delete:private/cred-1-badge.png");
    expect(events).toContain("storage.delete:private/cred-1-badge.svg");
    // Batch items file & roster staging file scrubbed via StorageService
    const scrubbedItems =
      storageBlobs.get("batches/org-1/batch-1/items.json")?.toString("utf8") ?? "";
    expect(scrubbedItems).not.toContain("ada@example.edu");
    expect(scrubbedItems).toContain("grace@example.edu");
    const scrubbedRoster =
      storageBlobs.get("rosters/org-1/rst-1/parsed-raw.json")?.toString("utf8") ?? "";
    expect(scrubbedRoster).not.toContain("ada@example.edu");
    expect(scrubbedRoster).toContain("redactedByDsar");
    expect(events).toContain("storage.delete:rosters/org-1/rst-1/overflow.json");
  });

  it("scrubBatchErrorsArray redacts only matched recipients and preserves unrelated subsequent recipientName values", () => {
    const service = new PrivacyDsarService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const scrub = (
      service as unknown as {
        scrubBatchErrorsArray: (
          rawErrors: unknown,
          normalizedEmail: string,
          emailRegex: RegExp,
        ) => { scrubbed: Array<Record<string, unknown>>; dirty: boolean };
      }
    ).scrubBatchErrorsArray.bind(service);

    const result = scrub(
      [
        {
          index: 0,
          recipientEmail: "ADA@EXAMPLE.EDU",
          recipientName: "Ada Lovelace",
          reason: "Invalid field for ada@example.edu",
        },
        {
          index: 1,
          recipientEmail: "grace@example.edu",
          recipientName: "Grace Hopper",
          reason: "Missing graduation date",
        },
      ],
      "ada@example.edu",
      /ada@example\.edu/gi,
    );

    expect(result.dirty).toBe(true);
    expect(result.scrubbed[0]).toEqual({
      index: 0,
      recipientEmail: "[REDACTED]",
      recipientName: "Redacted Recipient",
      reason: "Invalid field for [REDACTED]",
    });
    expect(result.scrubbed[1]).toEqual({
      index: 1,
      recipientEmail: "grace@example.edu",
      recipientName: "Grace Hopper",
      reason: "Missing graduation date",
    });
  });
});
