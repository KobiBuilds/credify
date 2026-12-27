import {
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { generatePrefixedId, isPrefixedId } from "@credify/helpers";
import type { Prisma, StatusListPurpose } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import {
  StatusListRepository,
  type StatusListRecord,
} from "../../database/repositories/status-list.repository.js";
import { signDocumentEddsaRdfc2022 } from "../../providers/credentials/data-integrity-eddsa.util.js";
import type { SigningKeyMaterial } from "../../providers/credentials/credential-standard-provider.interface.js";
import { W3C_VC_V2_CONTEXT_URL } from "../../providers/credentials/offline-context-loader.js";
import { DidService } from "../keys/did.service.js";
import type { KeyLifecyclePort } from "../keys/key-lifecycle.port.js";
import { SigningKeyService } from "../keys/signing-key.service.js";
import {
  DEFAULT_BITSTRING_LENGTH,
  createEmptyEncodedBitstring,
  getBitstringBit,
  setBitstringBit,
} from "./bitstring.util.js";

function isRecordNotFoundError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "P2025"
  );
}

export interface AllocatedStatusListSlot {
  statusListId: string;
  shardNumber: number;
  purpose: StatusListPurpose;
  statusListIndex: number;
  statusListUrl: string;
}

@Injectable()
export class StatusListService implements KeyLifecyclePort {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly statusListRepository: StatusListRepository,
    private readonly didService: DidService,
    @Inject(forwardRef(() => SigningKeyService))
    private readonly signingKeyService: SigningKeyService,
  ) {}

  buildStatusListUrl(orgId: string, statusListId: string): string {
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    return `${baseOrigin}/orgs/${encodeURIComponent(orgId)}/status-lists/${encodeURIComponent(statusListId)}`;
  }

  /**
   * Concurrency-safe, deadlock-free index allocation (Law #4 zero raw SQL).
   *
   * Fast path (99.999% of issuances): executes a single auto-committed conditional UPDATE on the
   * active `status_lists` shard row (`isFull: false` and `nextAvailableIndex < bitLength`),
   * acquiring ZERO write lock on `organizations`. Because the fast path runs outside any outer
   * transaction, if a concurrent worker wins the final slot and triggers PostgreSQL EvalPlanQual
   * (`P2025`, 0 rows matched), PostgreSQL immediately releases the EPQ tuple lock at statement
   * completion before the slow path opens a fresh transaction — mathematically preventing AB-BA
   * deadlocks between `status_lists` and `organizations`.
   *
   * Slow path (first shard or rare 131,072-slot rollover): opens a fresh transaction and delegates
   * to `allocateIndex(tx, ...)` which acquires locks in strict global DAG order
   * (`organizations` -> `status_lists`).
   */
  async allocateSlot(
    organizationId: string,
    purpose: StatusListPurpose = "REVOCATION",
    bitLengthOverride?: number,
    preloadedSigningMaterial?: SigningKeyMaterial,
  ): Promise<AllocatedStatusListSlot> {
    const org = await this.prisma.organization.findFirst({
      where: { id: organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const candidateShard = await this.statusListRepository.findActiveAvailableShard(
      organizationId,
      purpose,
    );

    if (candidateShard && candidateShard.nextAvailableIndex < candidateShard.bitLength) {
      const fastClaim = await this.tryClaimIndexOnShard(this.prisma, org.id, candidateShard, true);
      if (fastClaim) {
        return fastClaim;
      }
    }

    return this.prisma.$transaction(
      (tx) =>
        this.allocateIndex(
          tx,
          organizationId,
          purpose,
          bitLengthOverride,
          preloadedSigningMaterial,
        ),
      { maxWait: 10_000, timeout: 15_000 },
    );
  }

  /**
   * Transactional index allocation inside a caller-owned Prisma transaction (Law #4 zero raw SQL).
   * Strictly acquires locks in canonical DAG order (`organizations` -> `status_lists`) so callers
   * that require transactional composition can never deadlock against `allocateSlot` or
   * `OrgStorageAccountingService`.
   */
  async allocateIndex(
    tx: Prisma.TransactionClient,
    organizationId: string,
    purpose: StatusListPurpose = "REVOCATION",
    bitLengthOverride?: number,
    preloadedSigningMaterial?: SigningKeyMaterial,
  ): Promise<AllocatedStatusListSlot> {
    let lockedOrg: { id: string; deletedAt: Date | null };
    try {
      lockedOrg = await tx.organization.update({
        where: { id: organizationId },
        data: { updatedAt: new Date() },
        select: { id: true, deletedAt: true },
      });
    } catch (err) {
      if (isRecordNotFoundError(err)) {
        throw new NotFoundException("Organization not found.");
      }
      throw err;
    }
    if (lockedOrg.deletedAt !== null) {
      throw new NotFoundException("Organization not found.");
    }

    const shardAfterLock = await this.statusListRepository.findActiveAvailableShard(
      organizationId,
      purpose,
      tx,
    );

    if (shardAfterLock && shardAfterLock.nextAvailableIndex < shardAfterLock.bitLength) {
      const claimedAfterLock = await this.tryClaimIndexOnShard(
        tx,
        lockedOrg.id,
        shardAfterLock,
        false,
      );
      if (claimedAfterLock) {
        return claimedAfterLock;
      }
    }

    if (shardAfterLock && !shardAfterLock.isFull) {
      await this.statusListRepository.update(shardAfterLock.id, { isFull: true }, tx);
    }

    const latestShard = await this.statusListRepository.findLatestShardNumber(
      organizationId,
      purpose,
      tx,
    );
    const nextShardNumber = latestShard + 1;
    const newListId = generatePrefixedId("stl");
    const bitLength = bitLengthOverride ?? DEFAULT_BITSTRING_LENGTH;
    const encodedList = createEmptyEncodedBitstring(bitLength);
    const { signedDocument, signingKeyId } = await this.signStatusListDocumentTx(
      tx,
      organizationId,
      newListId,
      encodedList,
      purpose,
      preloadedSigningMaterial,
    );

    const createdShard = await this.statusListRepository.create(
      {
        id: newListId,
        organizationId,
        signingKeyId,
        shardNumber: nextShardNumber,
        purpose,
        bitLength,
        nextAvailableIndex: 1,
        encodedList,
        signedListCredentialJson: signedDocument as Prisma.InputJsonValue,
        isFull: 1 >= bitLength,
      },
      tx,
    );

    return {
      statusListId: createdShard.id,
      shardNumber: createdShard.shardNumber,
      purpose,
      statusListIndex: 0,
      statusListUrl: this.buildStatusListUrl(lockedOrg.id, createdShard.id),
    };
  }

  private async tryClaimIndexOnShard(
    db: PrismaService | Prisma.TransactionClient,
    organizationId: string,
    shard: StatusListRecord,
    useAutoCommitMarkFull: boolean,
  ): Promise<AllocatedStatusListSlot | null> {
    try {
      const updated = await db.statusList.update({
        where: {
          id: shard.id,
          isFull: false,
          nextAvailableIndex: { lt: shard.bitLength },
        },
        data: {
          nextAvailableIndex: { increment: 1 },
        },
        select: {
          id: true,
          shardNumber: true,
          purpose: true,
          bitLength: true,
          nextAvailableIndex: true,
          isFull: true,
        },
      });

      const claimedIndex = updated.nextAvailableIndex - 1;
      if (updated.nextAvailableIndex >= updated.bitLength && !updated.isFull) {
        if (useAutoCommitMarkFull) {
          await db.statusList.updateMany({
            where: {
              id: updated.id,
              isFull: false,
              nextAvailableIndex: { gte: updated.bitLength },
            },
            data: { isFull: true },
          });
        } else {
          await this.statusListRepository.update(
            updated.id,
            { isFull: true },
            db as Prisma.TransactionClient,
          );
        }
      }

      return {
        statusListId: updated.id,
        shardNumber: updated.shardNumber,
        purpose: updated.purpose,
        statusListIndex: claimedIndex,
        statusListUrl: this.buildStatusListUrl(organizationId, updated.id),
      };
    } catch (err) {
      if (isRecordNotFoundError(err)) {
        // Another concurrent worker claimed the final slot and marked this shard full.
        return null;
      }
      throw err;
    }
  }

  /**
   * Atomically flips a bit on a StatusList shard and re-signs signedListCredentialJson inside `tx`.
   * Enforces irreversible `false -> true` transitions on `REVOCATION` lists while allowing
   * reversible `false <-> true` transitions on `SUSPENSION` lists (F032 §4.1, §5).
   */
  async setBit(
    tx: Prisma.TransactionClient,
    statusListId: string,
    index: number,
    value: boolean,
    organizationId?: string,
    preloadedSigningMaterial?: SigningKeyMaterial,
  ): Promise<StatusListRecord> {
    // Law #4 zero-raw-SQL concurrency-safe row lock via Prisma update
    const locked = await tx.statusList.update({
      where: { id: statusListId },
      data: { updatedAt: new Date() },
      select: {
        id: true,
        organizationId: true,
        purpose: true,
        bitLength: true,
        encodedList: true,
      },
    });

    if (organizationId && locked.organizationId !== organizationId) {
      throw new NotFoundException(`Status list "${statusListId}" not found.`);
    }

    const org = await tx.organization.findFirst({
      where: { id: locked.organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!org) {
      throw new NotFoundException("Organization not found for status list.");
    }

    if (locked.purpose === "REVOCATION" && !value && getBitstringBit(locked.encodedList, index)) {
      throw new ConflictException({
        code: "REVOCATION_IRREVERSIBLE",
        message: "Revocation status list bits are permanent and cannot be unset.",
      });
    }

    const updatedEncodedList = setBitstringBit(locked.encodedList, index, value, locked.bitLength);
    const { signedDocument, signingKeyId } = await this.signStatusListDocumentTx(
      tx,
      org.id,
      locked.id,
      updatedEncodedList,
      locked.purpose,
      preloadedSigningMaterial,
    );

    return this.statusListRepository.update(
      locked.id,
      {
        signingKeyId,
        encodedList: updatedEncodedList,
        signedListCredentialJson: signedDocument as Prisma.InputJsonValue,
      },
      tx,
    );
  }

  private readonly inflightResigns = new Map<string, Promise<Record<string, unknown>>>();

  private extractCachedIssuerDid(doc: Prisma.JsonValue | null): string | null {
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
      return null;
    }
    const issuer = (doc as Record<string, unknown>).issuer;
    if (typeof issuer === "string" && issuer.trim().length > 0) {
      return issuer.trim();
    }
    if (issuer && typeof issuer === "object" && !Array.isArray(issuer)) {
      const id = (issuer as Record<string, unknown>).id;
      if (typeof id === "string" && id.trim().length > 0) {
        return id.trim();
      }
    }
    return null;
  }

  /**
   * KEY_LIFECYCLE_PORT callback invoked inside SigningKeyService rotation/revocation transactions.
   * Atomically invalidates cached StatusList documents via a single SQL UPDATE (zero KMS RPCs
   * or RDFC-1.0 signing inside the DB transaction — F039 §4.5).
   */
  async onSigningKeyChanged(tx: Prisma.TransactionClient, organizationId: string): Promise<void> {
    const org = await tx.organization.findFirst({
      where: { id: organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!org) {
      return;
    }

    await this.statusListRepository.invalidateCachesForOrganization(organizationId, tx);
  }

  /**
   * Post-commit best-effort pre-warm executed outside SigningKeyService's DB transaction using
   * a single preloaded platform signing material so key rotation never hits 5s P2028 timeouts.
   */
  async prewarmStatusListCaches(organizationId: string): Promise<void> {
    const shards = await this.statusListRepository.listByOrganization(organizationId);
    if (shards.length === 0) {
      return;
    }

    const platformSigningMaterial =
      await this.signingKeyService.getPlatformSigningMaterial(organizationId);

    for (const shard of shards) {
      await this.prisma.$transaction(
        async (tx) => {
          const locked = await tx.statusList.update({
            where: { id: shard.id },
            data: { updatedAt: new Date() },
            select: {
              id: true,
              purpose: true,
              encodedList: true,
              signingKeyId: true,
              signedListCredentialJson: true,
            },
          });
          if (
            locked.signedListCredentialJson &&
            locked.signingKeyId === platformSigningMaterial.keyId &&
            this.extractCachedIssuerDid(locked.signedListCredentialJson) ===
              platformSigningMaterial.issuerDid
          ) {
            return;
          }

          const { signedDocument, signingKeyId } = await this.signStatusListDocumentTx(
            tx,
            organizationId,
            locked.id,
            locked.encodedList,
            locked.purpose,
            platformSigningMaterial,
          );
          await this.statusListRepository.update(
            locked.id,
            {
              signingKeyId,
              signedListCredentialJson: signedDocument as Prisma.InputJsonValue,
            },
            tx,
          );
        },
        { maxWait: 10_000, timeout: 15_000 },
      );
    }
  }

  /**
   * Public read of a signed BitstringStatusListCredential JSON-LD document.
   * Lazily re-signs with in-process singleflight coalescing whenever the cached document is
   * missing, signed by a non-ACTIVE key, or signed by an issuer DID other than the immutable
   * platform DID (F039 §4.3).
   */
  async getSignedStatusListCredential(
    orgId: string,
    statusListId: string,
  ): Promise<Record<string, unknown>> {
    if (!isPrefixedId(orgId, "org") || !isPrefixedId(statusListId, "stl")) {
      throw new NotFoundException(`Status list "${statusListId}" not found.`);
    }

    const org = await this.organizationRepository.findActiveById(orgId);
    if (!org) {
      throw new NotFoundException(`Organization "${orgId}" not found.`);
    }

    const shard = await this.statusListRepository.findByIdInOrg(org.id, statusListId);
    if (!shard) {
      throw new NotFoundException(`Status list "${statusListId}" not found.`);
    }

    const [activeKey, platformDidUri] = await Promise.all([
      this.signingKeyService.ensureOrganizationHasActiveKey(org.id),
      this.didService.resolvePlatformIssuerDid(org.id),
    ]);
    if (
      shard.signedListCredentialJson &&
      shard.signingKeyId === activeKey.id &&
      this.extractCachedIssuerDid(shard.signedListCredentialJson) === platformDidUri
    ) {
      return shard.signedListCredentialJson as Record<string, unknown>;
    }

    const existingInflight = this.inflightResigns.get(shard.id);
    if (existingInflight) {
      return existingInflight;
    }

    const resignPromise = (async (): Promise<Record<string, unknown>> => {
      const preloadedSigningMaterial = await this.signingKeyService.getPlatformSigningMaterial(
        org.id,
      );

      return this.prisma.$transaction(
        async (tx) => {
          // Law #5 revocation integrity: acquire row lock and re-read fresh encodedList inside tx so
          // a concurrent setBit (revoke/suspend/reinstate) during the KMS RPC is never overwritten.
          const locked = await tx.statusList.update({
            where: { id: shard.id },
            data: { updatedAt: new Date() },
            select: {
              id: true,
              purpose: true,
              encodedList: true,
              signingKeyId: true,
              signedListCredentialJson: true,
            },
          });
          if (
            locked.signedListCredentialJson &&
            locked.signingKeyId === preloadedSigningMaterial.keyId &&
            this.extractCachedIssuerDid(locked.signedListCredentialJson) ===
              preloadedSigningMaterial.issuerDid
          ) {
            return locked.signedListCredentialJson as Record<string, unknown>;
          }

          const { signedDocument, signingKeyId } = await this.signStatusListDocumentTx(
            tx,
            org.id,
            locked.id,
            locked.encodedList,
            locked.purpose,
            preloadedSigningMaterial,
          );
          await this.statusListRepository.update(
            locked.id,
            {
              signingKeyId,
              signedListCredentialJson: signedDocument as Prisma.InputJsonValue,
            },
            tx,
          );
          return signedDocument;
        },
        { maxWait: 10_000, timeout: 15_000 },
      );
    })();

    this.inflightResigns.set(shard.id, resignPromise);
    try {
      return await resignPromise;
    } finally {
      this.inflightResigns.delete(shard.id);
    }
  }

  private async signStatusListDocumentTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    statusListId: string,
    encodedList: string,
    purpose: StatusListPurpose = "REVOCATION",
    preloadedSigningMaterial?: SigningKeyMaterial,
  ): Promise<{ signedDocument: Record<string, unknown>; signingKeyId: string }> {
    const platformDidUri = await this.didService.resolvePlatformIssuerDid(organizationId, tx);
    const signingMaterial =
      preloadedSigningMaterial &&
      preloadedSigningMaterial.issuerDid === platformDidUri &&
      (preloadedSigningMaterial.algorithm === "Ed25519" ||
        preloadedSigningMaterial.algorithm === undefined)
        ? preloadedSigningMaterial
        : await this.signingKeyService.getPlatformSigningMaterial(organizationId, tx);
    const listUrl = this.buildStatusListUrl(organizationId, statusListId);
    const nowIso = new Date().toISOString();
    const statusPurpose = purpose === "SUSPENSION" ? "suspension" : "revocation";

    const document: Record<string, unknown> = {
      "@context": [W3C_VC_V2_CONTEXT_URL],
      id: listUrl,
      type: ["VerifiableCredential", "BitstringStatusListCredential"],
      issuer: signingMaterial.issuerDid,
      validFrom: nowIso,
      credentialSubject: {
        id: `${listUrl}#list`,
        type: "BitstringStatusList",
        statusPurpose,
        encodedList,
      },
    };

    const { signedDocument } = await signDocumentEddsaRdfc2022({
      document,
      verificationMethodId: signingMaterial.verificationMethodId,
      signer: signingMaterial.signer,
    });

    return {
      signedDocument,
      signingKeyId: signingMaterial.keyId,
    };
  }
}
