import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

const LEARNER_MAGIC_LINK_METADATA_SELECT = {
  id: true,
  email: true,
  contextCredentialId: true,
  expiresAt: true,
  usedAt: true,
  createdAt: true,
} as const;

export interface LearnerMagicLinkMetadataRecord {
  id: string;
  email: string;
  contextCredentialId: string | null;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

@Injectable()
export class LearnerMagicLinkRepository {
  constructor(private readonly prisma: PrismaService) {}

  async createToken(
    input: {
      email: string;
      tokenHash: string;
      contextCredentialId: string | null;
      expiresAt: Date;
    },
    db: DbClient = this.prisma,
  ): Promise<LearnerMagicLinkMetadataRecord> {
    return db.learnerMagicLinkToken.create({
      data: {
        id: generatePrefixedId("lml"),
        email: input.email,
        tokenHash: input.tokenHash,
        contextCredentialId: input.contextCredentialId,
        expiresAt: input.expiresAt,
      },
      select: LEARNER_MAGIC_LINK_METADATA_SELECT,
    });
  }

  /**
   * Atomically consumes a single-use magic link token (prevents replay race conditions).
   */
  async consumeByTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<LearnerMagicLinkMetadataRecord | null> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.learnerMagicLinkToken.updateMany({
        where: {
          tokenHash,
          usedAt: null,
          expiresAt: { gt: now },
        },
        data: { usedAt: now },
      });
      if (updated.count !== 1) {
        return null;
      }

      return tx.learnerMagicLinkToken.findUnique({
        where: { tokenHash },
        select: LEARNER_MAGIC_LINK_METADATA_SELECT,
      });
    });
  }
}
