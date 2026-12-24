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
   * Concurrency-safe index allocation inside a Prisma transaction.
   * Locks the active organization row to serialize shard rollover and index claiming.
   */
  async allocateIndex(
    tx: Prisma.TransactionClient,
    organizationId: string,
    purpose: StatusListPurpose = "REVOCATION",
    bitLengthOverride?: number,
  ): Promise<AllocatedStatusListSlot> {
    const org = await tx.organization.update({
      where: { id: organizationId },
      data: { updatedAt: new Date() },
      select: { id: true, deletedAt: true },
    });
    if (org.deletedAt !== null) {
      throw new NotFoundException("Organization not found.");
    }

    let shard = await this.statusListRepository.findActiveAvailableShard(
      organizationId,
      purpose,
      tx,
    );

    if (!shard || shard.nextAvailableIndex >= shard.bitLength) {
      if (shard && !shard.isFull) {
        await this.statusListRepository.update(shard.id, { isFull: true }, tx);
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
      );

      shard = await this.statusListRepository.create(
        {
          id: newListId,
          organizationId,
          signingKeyId,
          shardNumber: nextShardNumber,
          purpose,
          bitLength,
          nextAvailableIndex: 0,
          encodedList,
          signedListCredentialJson: signedDocument as Prisma.InputJsonValue,
          isFull: false,
        },
        tx,
      );
    }

    const claimedIndex = shard.nextAvailableIndex;
    const nextIndex = claimedIndex + 1;
    const isNowFull = nextIndex >= shard.bitLength;

    await this.statusListRepository.update(
      shard.id,
      {
        nextAvailableIndex: nextIndex,
        isFull: isNowFull,
      },
      tx,
    );

    return {
      statusListId: shard.id,
      shardNumber: shard.shardNumber,
      purpose,
      statusListIndex: claimedIndex,
      statusListUrl: this.buildStatusListUrl(org.id, shard.id),
    };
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

  /**
   * KEY_LIFECYCLE_PORT callback invoked inside SigningKeyService rotation/revocation transactions.
   * Re-signs all StatusList documents belonging to the organization using the new ACTIVE key.
   */
  async onSigningKeyChanged(tx: Prisma.TransactionClient, organizationId: string): Promise<void> {
    const org = await tx.organization.findFirst({
      where: { id: organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!org) {
      return;
    }

    const shards = await this.statusListRepository.listByOrganization(organizationId, tx);
    for (const shard of shards) {
      const { signedDocument, signingKeyId } = await this.signStatusListDocumentTx(
        tx,
        org.id,
        shard.id,
        shard.encodedList,
        shard.purpose,
      );
      await this.statusListRepository.update(
        shard.id,
        {
          signingKeyId,
          signedListCredentialJson: signedDocument as Prisma.InputJsonValue,
        },
        tx,
      );
    }
  }

  /**
   * Public read of a signed BitstringStatusListCredential JSON-LD document.
   * Lazily re-signs if cached document is missing or signed by a non-ACTIVE key.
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

    const activeKey = await this.signingKeyService.ensureOrganizationHasActiveKey(org.id);
    if (shard.signedListCredentialJson && shard.signingKeyId === activeKey.id) {
      return shard.signedListCredentialJson as Record<string, unknown>;
    }

    return this.prisma.$transaction(async (tx) => {
      const { signedDocument, signingKeyId } = await this.signStatusListDocumentTx(
        tx,
        org.id,
        shard.id,
        shard.encodedList,
        shard.purpose,
      );
      await this.statusListRepository.update(
        shard.id,
        {
          signingKeyId,
          signedListCredentialJson: signedDocument as Prisma.InputJsonValue,
        },
        tx,
      );
      return signedDocument;
    });
  }

  private async signStatusListDocumentTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    statusListId: string,
    encodedList: string,
    purpose: StatusListPurpose = "REVOCATION",
  ): Promise<{ signedDocument: Record<string, unknown>; signingKeyId: string }> {
    const signingMaterial = await this.signingKeyService.getActiveSigningMaterial(
      organizationId,
      tx,
    );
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
      privateKeyPkcs8Pem: signingMaterial.privateKeyPkcs8Pem,
    });

    return {
      signedDocument,
      signingKeyId: signingMaterial.keyId,
    };
  }
}
