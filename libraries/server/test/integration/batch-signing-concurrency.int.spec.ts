import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import { Prisma } from "../../src/database/generated/prisma/client.js";
import {
  AwsKmsProvider,
  CredentialStandardManager,
  CredentialsService,
  DidService,
  EncryptionProviderManager,
  EncryptionService,
  IssuedCredentialRepository,
  LocalAesGcmProvider,
  OpenBadgesV3Provider,
  OrgStorageAccountingService,
  OrganizationKeyRepository,
  OrganizationRepository,
  PrismaService,
  RoleRepository,
  RolesService,
  SigningKeyService,
  StatusListRepository,
  StatusListService,
} from "../../src/index.js";
import { assertSafeTestDatabaseUrl, resetTestDatabase } from "./helpers/live-stack.js";

/**
 * Wraps LocalAesGcmProvider with a simulated Cloud KMS network roundtrip delay on decrypt()
 * to reproduce GCP Stage 1 batch signing concurrency against live PostgreSQL 18.7.
 */
class DelayedLocalAesGcmProvider extends LocalAesGcmProvider {
  decryptDelayMs = 0;

  override async decrypt(ciphertext: string, aad?: string): Promise<string> {
    if (this.decryptDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.decryptDelayMs));
    }
    return super.decrypt(ciphertext, aad);
  }
}

describe("Concurrent batch signing & storage accounting (live PG 18.7 — P2028 regression)", () => {
  let prisma: PrismaService;
  let orgRepo: OrganizationRepository;
  let keyRepo: OrganizationKeyRepository;
  let statusListRepo: StatusListRepository;
  let issuedCredRepo: IssuedCredentialRepository;
  let rolesService: RolesService;
  let didService: DidService;
  let signingKeyService: SigningKeyService;
  let statusListService: StatusListService;
  let credentialsService: CredentialsService;
  let storageAccounting: OrgStorageAccountingService;
  let delayedProvider: DelayedLocalAesGcmProvider;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(process.env.DATABASE_URL);
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ISSUER_DID_BASE_URL = "http://localhost:4000";

    prisma = new PrismaService();
    await prisma.onModuleInit();

    orgRepo = new OrganizationRepository(prisma);
    keyRepo = new OrganizationKeyRepository(prisma);
    statusListRepo = new StatusListRepository(prisma);
    issuedCredRepo = new IssuedCredentialRepository(prisma);
    rolesService = new RolesService(new RoleRepository(prisma));

    delayedProvider = new DelayedLocalAesGcmProvider();
    const encryptionService = new EncryptionService(
      new EncryptionProviderManager(delayedProvider, new AwsKmsProvider()),
    );
    didService = new DidService(orgRepo, keyRepo);
    signingKeyService = new SigningKeyService(
      prisma,
      orgRepo,
      keyRepo,
      encryptionService,
      didService,
    );
    statusListService = new StatusListService(
      prisma,
      orgRepo,
      statusListRepo,
      didService,
      signingKeyService,
    );
    const standardManager = new CredentialStandardManager(new OpenBadgesV3Provider());
    credentialsService = new CredentialsService(
      prisma,
      orgRepo,
      issuedCredRepo,
      statusListService,
      signingKeyService,
      didService,
      standardManager,
      {} as never,
    );

    storageAccounting = new OrgStorageAccountingService(
      {
        upload: async ({ key, body }: { key: string; body: Buffer }) => ({
          key,
          sizeBytes: Buffer.byteLength(body),
        }),
        delete: async () => undefined,
      } as never,
      prisma,
      undefined,
    );
  });

  beforeEach(async () => {
    delayedProvider.decryptDelayMs = 0;
    await resetTestDatabase();
    await rolesService.ensureSystemRoles();
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.onModuleDestroy();
    }
  });

  async function seedOrgAndWorkspace(slug: string) {
    const ownerRole = await rolesService.getRequiredRoleByKey("OWNER");
    const user = await prisma.user.create({
      data: {
        id: generatePrefixedId("usr"),
        email: `${slug}@example.org`,
        name: `Owner ${slug}`,
      },
      select: { id: true },
    });
    const { organization, defaultWorkspace } = await orgRepo.createWithDefaultWorkspaceAndOwner({
      name: `Org ${slug}`,
      slug,
      ownerUserId: user.id,
      ownerRoleId: ownerRole.id,
    });
    await signingKeyService.ensureOrganizationHasActiveKey(organization.id);
    return { organization, workspace: defaultWorkspace };
  }

  it("signs 20 concurrent batch credentials with 350ms simulated KMS latency alongside 20 concurrent storage uploads with zero P2028 errors and unique status list indices", async () => {
    const { organization, workspace } = await seedOrgAndWorkspace("stress-batch-org");

    // Pre-seed the initial status list shard via 1 warmup issuance, then enable 350ms KMS latency
    await credentialsService.issueDirectCredentialWithMeta(
      organization.id,
      workspace.id,
      {
        recipientName: "Warmup Learner",
        recipientEmail: "warmup@example.org",
        achievementName: "Warmup",
        achievementDescription: "Initializes shard 1.",
      },
      { isTest: true, skipQuotaReservation: true },
    );

    delayedProvider.decryptDelayMs = 350;
    const count = 20;
    const artifactSize = 4096;
    const startedAt = Date.now();

    const [credentialResults] = await Promise.all([
      Promise.all(
        Array.from({ length: count }, (_, idx) =>
          credentialsService.issueDirectCredentialWithMeta(
            organization.id,
            workspace.id,
            {
              recipientName: `Concurrent Learner ${idx}`,
              recipientEmail: `learner-${idx}@example.org`,
              achievementName: "Concurrent Batch Cert",
              achievementDescription: "Stress-tests decoupled KMS decrypt and OBv3 signing.",
            },
            { isTest: true, skipQuotaReservation: true },
          ),
        ),
      ),
      Promise.all(
        Array.from({ length: count }, (_, idx) =>
          storageAccounting.uploadForOrg({
            organizationId: organization.id,
            key: `private/artifacts/${organization.id}/item-${idx}.png`,
            body: Buffer.alloc(artifactSize),
            contentType: "image/png",
            category: "artifact",
            enforceQuota: false,
          }),
        ),
      ),
    ]);

    const elapsedMs = Date.now() - startedAt;

    // Under serialized 5s transactions, 20 * 350ms = 7000ms would explode with P2028.
    expect(credentialResults).toHaveLength(count);
    expect(elapsedMs).toBeLessThan(4_500);

    const rows = await prisma.issuedCredential.findMany({
      where: { organizationId: organization.id },
      select: { id: true, statusListId: true, statusListIndex: true },
    });
    expect(rows).toHaveLength(count + 1);

    const uniqueSlots = new Set(rows.map((r) => `${r.statusListId}#${r.statusListIndex}`));
    expect(uniqueSlots.size).toBe(count + 1);

    const orgRow = await prisma.organization.findUnique({
      where: { id: organization.id },
      select: { storageUsedBytes: true },
    });
    expect(orgRow?.storageUsedBytes).toBe(BigInt(count * artifactSize));
  });

  it("handles concurrent status list shard rollover (bitLength=8 across 24 parallel allocations) alongside concurrent storage uploads with zero deadlocks or duplicate slots", async () => {
    const { organization } = await seedOrgAndWorkspace("rollover-org");
    const signingMaterial = await signingKeyService.getActiveSigningMaterial(organization.id);
    const artifactSize = 1024;

    const [allocations] = await Promise.all([
      Promise.all(
        Array.from({ length: 24 }, () =>
          statusListService.allocateSlot(organization.id, "REVOCATION", 8, signingMaterial),
        ),
      ),
      Promise.all(
        Array.from({ length: 12 }, (_, idx) =>
          storageAccounting.uploadForOrg({
            organizationId: organization.id,
            key: `private/artifacts/${organization.id}/rollover-${idx}.png`,
            body: Buffer.alloc(artifactSize),
            contentType: "image/png",
            category: "artifact",
            enforceQuota: false,
          }),
        ),
      ),
    ]);

    const uniqueSlots = new Set(allocations.map((s) => `${s.statusListId}#${s.statusListIndex}`));
    expect(uniqueSlots.size).toBe(24);

    const shards = await prisma.statusList.findMany({
      where: { organizationId: organization.id, purpose: "REVOCATION" },
      orderBy: { shardNumber: "asc" },
      select: { shardNumber: true, bitLength: true, nextAvailableIndex: true, isFull: true },
    });

    expect(shards).toHaveLength(3);
    expect(shards.map((s) => s.shardNumber)).toEqual([1, 2, 3]);
    for (const shard of shards) {
      expect(shard.nextAvailableIndex).toBe(8);
      expect(shard.isFull).toBe(true);
    }

    const orgRow = await prisma.organization.findUnique({
      where: { id: organization.id },
      select: { storageUsedBytes: true },
    });
    expect(orgRow?.storageUsedBytes).toBe(BigInt(12 * artifactSize));
  });

  it("preserves concurrent setBit revocations during getSignedStatusListCredential re-sign and avoids deadlocks across org-locked quota, pre-revoked setBit, rollover, and storage accounting", async () => {
    const { organization, workspace } = await seedOrgAndWorkspace("revocation-race-org");
    const signingMaterial = await signingKeyService.getActiveSigningMaterial(organization.id);
    const { getBitstringBit } = await import("../../src/domains/credentials/bitstring.util.js");

    // 1. Seed a shard with stale signingKeyId so getSignedStatusListCredential must re-sign via KMS
    const slot0 = await statusListService.allocateSlot(
      organization.id,
      "REVOCATION",
      8,
      signingMaterial,
    );
    await prisma.statusList.update({
      where: { id: slot0.statusListId },
      data: { signingKeyId: null, signedListCredentialJson: Prisma.DbNull },
      select: { id: true },
    });

    // Race delayed KMS getSignedStatusListCredential against an immediate setBit(0, true) revocation
    delayedProvider.decryptDelayMs = 200;
    const [signedDoc] = await Promise.all([
      statusListService.getSignedStatusListCredential(organization.id, slot0.statusListId),
      (async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        await prisma.$transaction(
          (tx) =>
            statusListService.setBit(
              tx,
              slot0.statusListId,
              slot0.statusListIndex,
              true,
              organization.id,
              signingMaterial,
            ),
          { maxWait: 10_000, timeout: 15_000 },
        );
      })(),
    ]);

    const subject = signedDoc.credentialSubject as { encodedList: string };
    expect(getBitstringBit(subject.encodedList, slot0.statusListIndex)).toBe(true);

    const persistedShard = await prisma.statusList.findUnique({
      where: { id: slot0.statusListId },
      select: { encodedList: true, signedListCredentialJson: true },
    });
    expect(getBitstringBit(persistedShard!.encodedList, slot0.statusListIndex)).toBe(true);
    const cachedSubject = (
      persistedShard!.signedListCredentialJson as { credentialSubject: { encodedList: string } }
    ).credentialSubject;
    expect(getBitstringBit(cachedSubject.encodedList, slot0.statusListIndex)).toBe(true);

    // 2. Race real org-locked quota updates + pre-revoked setBit + shard rollover + storage uploads
    delayedProvider.decryptDelayMs = 50;
    const orgLockedBillingStub = {
      preflightCredentialsQuota: async () => undefined,
      reserveCredentialsQuota: async (
        tx: {
          organization: {
            update: (args: {
              where: { id: string };
              data: { periodCredentialsIssued: { increment: number } };
              select: { id: true };
            }) => Promise<{ id: string }>;
          };
        },
        orgId: string,
        count: number,
      ) => {
        await tx.organization.update({
          where: { id: orgId },
          data: { periodCredentialsIssued: { increment: count } },
          select: { id: true },
        });
        return { meterQueued: false, graceAlert: null };
      },
    };
    const quotaCredentialsService = new CredentialsService(
      prisma,
      orgRepo,
      issuedCredRepo,
      statusListService,
      signingKeyService,
      didService,
      new CredentialStandardManager(new OpenBadgesV3Provider()),
      orgLockedBillingStub as never,
    );

    const artifactSize = 512;
    const [issuedPreRevoked, rolloverSlots] = await Promise.all([
      Promise.all(
        Array.from({ length: 6 }, (_, idx) =>
          quotaCredentialsService.issueDirectCredentialWithMeta(
            organization.id,
            workspace.id,
            {
              recipientName: `Revoked ${idx}`,
              recipientEmail: `revoked-${idx}@example.org`,
              achievementName: "DAG Lock Safety",
              achievementDescription: "Pre-revoked issuance under concurrent rollover + storage.",
            },
            {
              issuedAt: new Date(Date.now() - 60_000).toISOString(),
              revokedAt: new Date().toISOString(),
              revocationReason: "Pre-revoked concurrency check",
            },
          ),
        ),
      ),
      Promise.all(
        Array.from({ length: 16 }, () =>
          statusListService.allocateSlot(organization.id, "REVOCATION", 8, signingMaterial),
        ),
      ),
      Promise.all(
        Array.from({ length: 8 }, (_, idx) =>
          storageAccounting.uploadForOrg({
            organizationId: organization.id,
            key: `private/artifacts/${organization.id}/dag-${idx}.png`,
            body: Buffer.alloc(artifactSize),
            contentType: "image/png",
            category: "artifact",
            enforceQuota: false,
          }),
        ),
      ),
    ]);

    expect(issuedPreRevoked).toHaveLength(6);
    expect(rolloverSlots).toHaveLength(16);

    const updatedOrg = await prisma.organization.findUnique({
      where: { id: organization.id },
      select: { periodCredentialsIssued: true, storageUsedBytes: true },
    });
    expect(updatedOrg?.periodCredentialsIssued).toBe(6);
    expect(updatedOrg?.storageUsedBytes).toBe(BigInt(8 * artifactSize));
  });
});
