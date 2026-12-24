import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

export const LEARNER_EXTERNAL_CREDENTIAL_SELECT = {
  id: true,
  learnerProfileId: true,
  credentialUri: true,
  issuerId: true,
  issuerName: true,
  achievementName: true,
  proofFormat: true,
  cryptosuite: true,
  rawPayloadJson: true,
  rawCompactJws: true,
  recipientVerified: true,
  validFrom: true,
  validUntil: true,
  isVisible: true,
  sourceClientId: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface LearnerExternalCredentialRecord {
  id: string;
  learnerProfileId: string;
  credentialUri: string;
  issuerId: string;
  issuerName: string | null;
  achievementName: string | null;
  proofFormat: string;
  cryptosuite: string | null;
  rawPayloadJson: Prisma.JsonValue | null;
  rawCompactJws: string | null;
  recipientVerified: boolean;
  validFrom: Date | null;
  validUntil: Date | null;
  isVisible: boolean;
  sourceClientId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class LearnerExternalCredentialRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listActiveByLearner(
    learnerProfileId: string,
    db: DbClient = this.prisma,
  ): Promise<LearnerExternalCredentialRecord[]> {
    return db.learnerExternalCredential.findMany({
      where: { learnerProfileId, deletedAt: null },
      select: LEARNER_EXTERNAL_CREDENTIAL_SELECT,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    });
  }

  async countActiveByLearner(
    learnerProfileId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    return db.learnerExternalCredential.count({
      where: { learnerProfileId, deletedAt: null },
    });
  }

  async findActiveByIdForLearner(
    id: string,
    learnerProfileId: string,
    db: DbClient = this.prisma,
  ): Promise<LearnerExternalCredentialRecord | null> {
    return db.learnerExternalCredential.findFirst({
      where: { id, learnerProfileId, deletedAt: null },
      select: LEARNER_EXTERNAL_CREDENTIAL_SELECT,
    });
  }

  async findActiveByKey(
    learnerProfileId: string,
    credentialUri: string,
    issuerId: string,
    db: DbClient = this.prisma,
  ): Promise<LearnerExternalCredentialRecord | null> {
    return db.learnerExternalCredential.findFirst({
      where: { learnerProfileId, credentialUri, issuerId, deletedAt: null },
      select: LEARNER_EXTERNAL_CREDENTIAL_SELECT,
    });
  }

  async create(
    data: {
      learnerProfileId: string;
      credentialUri: string;
      issuerId: string;
      issuerName?: string | null;
      achievementName?: string | null;
      proofFormat: string;
      cryptosuite?: string | null;
      rawPayloadJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      rawCompactJws?: string | null;
      recipientVerified: boolean;
      validFrom?: Date | null;
      validUntil?: Date | null;
      sourceClientId?: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<LearnerExternalCredentialRecord> {
    return db.learnerExternalCredential.create({
      data: {
        id: generatePrefixedId("lec"),
        ...data,
      },
      select: LEARNER_EXTERNAL_CREDENTIAL_SELECT,
    });
  }

  async updateExisting(
    id: string,
    data: {
      issuerName?: string | null;
      achievementName?: string | null;
      proofFormat: string;
      cryptosuite?: string | null;
      rawPayloadJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      rawCompactJws?: string | null;
      recipientVerified: boolean;
      validFrom?: Date | null;
      validUntil?: Date | null;
      sourceClientId?: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<LearnerExternalCredentialRecord> {
    return db.learnerExternalCredential.update({
      where: { id },
      data,
      select: LEARNER_EXTERNAL_CREDENTIAL_SELECT,
    });
  }

  async softDeleteAndScrubById(
    id: string,
    learnerProfileId: string,
    now: Date,
    db: DbClient = this.prisma,
  ): Promise<boolean> {
    const res = await db.learnerExternalCredential.updateMany({
      where: { id, learnerProfileId, deletedAt: null },
      data: {
        deletedAt: now,
        isVisible: false,
        rawPayloadJson: Prisma.JsonNull,
        rawCompactJws: null,
      },
    });
    return res.count > 0;
  }

  async softDeleteAndScrubAllForLearner(
    learnerProfileId: string,
    now: Date,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.learnerExternalCredential.updateMany({
      where: { learnerProfileId, deletedAt: null },
      data: {
        deletedAt: now,
        isVisible: false,
        rawPayloadJson: Prisma.JsonNull,
        rawCompactJws: null,
      },
    });
    return res.count;
  }
}
