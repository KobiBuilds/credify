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

  it("re-signs OBv3 envelopes inside DB transaction and deletes artifacts strictly post-commit", async () => {
    const events: string[] = [];
    const tx = {
      issuedCredential: {
        findMany: vi.fn(async () => [
          {
            id: "cred-1",
            standardType: "OBV3",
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
            certificatePdfKey: "private/cred-1.pdf",
            certificatePngKey: "private/cred-1.png",
            certificateSvgKey: "private/cred-1.svg",
            badgePngKey: "private/cred-1-badge.png",
            badgeSvgKey: "private/cred-1-badge.svg",
            ogImageKey: "private/cred-1-og.png",
          },
        ]),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          events.push("db.update.cred");
          expect(data).not.toHaveProperty("deletedAt");
          expect(data).not.toHaveProperty("status");
          expect(data.recipientName).toBe("Redacted Recipient");
          expect(data.revision).toBe(3);
          return { id: "cred-1" };
        }),
      },
      learnerCredentialVisibility: { deleteMany: vi.fn(async () => ({ count: 1 })) },
      appleWalletDeviceRegistration: { deleteMany: vi.fn(async () => ({ count: 1 })) },
      lmsIssuanceEvent: { updateMany: vi.fn(async () => ({ count: 1 })) },
      orgInvite: {
        findMany: vi.fn(async () => [{ id: "inv-1", revokedAt: null }]),
        update: vi.fn(async () => ({ id: "inv-1" })),
      },
      issuanceBatch: {
        findMany: vi.fn(async () => [
          {
            id: "batch-1",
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
    };

    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => {
        const res = await fn(tx);
        events.push("tx.commit");
        return res;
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
        affectedEventsCount: 3,
        exportStorageKey: null,
        errorMessage: null,
        completedAt: new Date("2026-12-01T00:00:00.000Z"),
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        updatedAt: new Date("2026-12-01T00:00:00.000Z"),
      })),
      markFailed: vi.fn(async () => undefined),
    } as unknown as DataSubjectRequestRepository;

    const storage = {
      delete: vi.fn(async (key: string) => {
        events.push(`storage.delete:${key}`);
      }),
    } as unknown as StorageService;

    const standardManager = {
      getProvider: vi.fn(() => ({
        sign: vi.fn(async () => ({
          identitySalt: "new-salt",
          signedPayloadJson: { proof: { type: "DataIntegrityProof" } },
          proofSummaryJson: { cryptosuite: "eddsa-jcs-2022" },
        })),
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
        getActiveSigningMaterial: vi.fn(async () => ({
          keyId: "key-active",
          issuerDid: "did:web:api.credify.test:orgs:acme",
          verificationMethodId: "did:web:api.credify.test:orgs:acme#key-1",
          publicKeyMultibase: "z6Mk...",
          privateKeyPkcs8Pem: "pem",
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
    expect(events.indexOf("tx.commit")).toBeLessThan(
      events.indexOf("storage.delete:private/cred-1.pdf"),
    );
    expect(events).toContain("storage.delete:private/cred-1-badge.png");
    expect(events).toContain("storage.delete:private/cred-1-badge.svg");
  });
});
