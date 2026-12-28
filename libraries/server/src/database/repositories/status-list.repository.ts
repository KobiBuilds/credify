import { Injectable } from "@nestjs/common";
import { Prisma, type StatusListPurpose } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const STATUS_LIST_SELECT = {
  id: true,
  organizationId: true,
  signingKeyId: true,
  shardNumber: true,
  purpose: true,
  bitLength: true,
  nextAvailableIndex: true,
  encodedList: true,
  signedListCredentialJson: true,
  isFull: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface StatusListRecord {
  id: string;
  organizationId: string;
  signingKeyId: string | null;
  shardNumber: number;
  purpose: StatusListPurpose;
  bitLength: number;
  nextAvailableIndex: number;
  encodedList: string;
  signedListCredentialJson: Prisma.JsonValue | null;
  isFull: boolean;
  createdAt: Date;
  updatedAt: Date;
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class StatusListRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string, db: DbClient = this.prisma): Promise<StatusListRecord | null> {
    return db.statusList.findUnique({
      where: { id },
      select: STATUS_LIST_SELECT,
    });
  }

  async findByIdInOrg(
    organizationId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<StatusListRecord | null> {
    return db.statusList.findFirst({
      where: { id, organizationId },
      select: STATUS_LIST_SELECT,
    });
  }

  async findActiveAvailableShard(
    organizationId: string,
    purpose: StatusListPurpose = "REVOCATION",
    db: DbClient = this.prisma,
  ): Promise<StatusListRecord | null> {
    return db.statusList.findFirst({
      where: { organizationId, purpose, isFull: false },
      select: STATUS_LIST_SELECT,
      orderBy: { shardNumber: "asc" },
    });
  }

  async findLatestShardNumber(
    organizationId: string,
    purpose: StatusListPurpose = "REVOCATION",
    db: DbClient = this.prisma,
  ): Promise<number> {
    const latest = await db.statusList.findFirst({
      where: { organizationId, purpose },
      select: { shardNumber: true },
      orderBy: { shardNumber: "desc" },
    });
    return latest?.shardNumber ?? 0;
  }

  async listByOrganization(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<StatusListRecord[]> {
    return db.statusList.findMany({
      where: { organizationId },
      select: STATUS_LIST_SELECT,
      orderBy: { shardNumber: "asc" },
    });
  }

  async create(
    data: {
      id: string;
      organizationId: string;
      signingKeyId: string | null;
      shardNumber: number;
      purpose: StatusListPurpose;
      bitLength: number;
      nextAvailableIndex: number;
      encodedList: string;
      signedListCredentialJson: Prisma.InputJsonValue;
      isFull: boolean;
    },
    db: DbClient = this.prisma,
  ): Promise<StatusListRecord> {
    return db.statusList.create({
      data,
      select: STATUS_LIST_SELECT,
    });
  }

  async update(
    id: string,
    data: {
      signingKeyId?: string | null;
      nextAvailableIndex?: number;
      encodedList?: string;
      signedListCredentialJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      isFull?: boolean;
    },
    db: DbClient = this.prisma,
  ): Promise<StatusListRecord> {
    return db.statusList.update({
      where: { id },
      data,
      select: STATUS_LIST_SELECT,
    });
  }

  async invalidateCachesForOrganization(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.statusList.updateMany({
      where: { organizationId },
      data: {
        signingKeyId: null,
        signedListCredentialJson: Prisma.DbNull,
      },
    });
    return res.count;
  }
}
