import { Injectable } from "@nestjs/common";
import type { CredentialStatus, EndorsedTargetType, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const ISSUED_ENDORSEMENT_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  signingKeyId: true,
  issuerDid: true,
  status: true,
  name: true,
  description: true,
  endorsedTargetId: true,
  endorsedTargetType: true,
  endorsementComment: true,
  signedPayloadJson: true,
  proofSummaryJson: true,
  statusListId: true,
  statusListIndex: true,
  issuedAt: true,
  expiresAt: true,
  revokedAt: true,
  revocationReason: true,
  externalId: true,
  isTest: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface IssuedEndorsementRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  signingKeyId: string | null;
  issuerDid: string;
  status: CredentialStatus;
  name: string;
  description: string | null;
  endorsedTargetId: string;
  endorsedTargetType: EndorsedTargetType;
  endorsementComment: string | null;
  signedPayloadJson: Prisma.JsonValue;
  proofSummaryJson: Prisma.JsonValue;
  statusListId: string;
  statusListIndex: number;
  issuedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  revocationReason: string | null;
  externalId: string | null;
  isTest: boolean;
  createdAt: Date;
  updatedAt: Date;
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class IssuedEndorsementRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    data: {
      id: string;
      organizationId: string;
      workspaceId: string;
      signingKeyId: string | null;
      issuerDid: string;
      status: CredentialStatus;
      name: string;
      description: string | null;
      endorsedTargetId: string;
      endorsedTargetType: EndorsedTargetType;
      endorsementComment: string | null;
      signedPayloadJson: Prisma.InputJsonValue;
      proofSummaryJson: Prisma.InputJsonValue;
      statusListId: string;
      statusListIndex: number;
      issuedAt: Date;
      expiresAt: Date | null;
      externalId?: string | null;
      isTest?: boolean;
    },
    db: DbClient = this.prisma,
  ): Promise<IssuedEndorsementRecord> {
    return db.issuedEndorsement.create({
      data,
      select: ISSUED_ENDORSEMENT_SELECT,
    });
  }

  async countActiveByIssuerDid(
    organizationId: string,
    issuerDid: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    return db.issuedEndorsement.count({
      where: {
        organizationId,
        issuerDid,
        deletedAt: null,
      },
    });
  }

  async findPublicById(
    id: string,
    db: DbClient = this.prisma,
  ): Promise<IssuedEndorsementRecord | null> {
    return db.issuedEndorsement.findFirst({
      where: {
        id,
        deletedAt: null,
        organization: { deletedAt: null },
      },
      select: ISSUED_ENDORSEMENT_SELECT,
    });
  }

  async findPublicByStatusListEntry(
    statusListId: string,
    statusListIndex: number,
    db: DbClient = this.prisma,
  ): Promise<IssuedEndorsementRecord | null> {
    return db.issuedEndorsement.findFirst({
      where: {
        statusListId,
        statusListIndex,
        deletedAt: null,
      },
      select: ISSUED_ENDORSEMENT_SELECT,
    });
  }

  async findByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
    isTestFilter?: boolean,
  ): Promise<IssuedEndorsementRecord | null> {
    return db.issuedEndorsement.findFirst({
      where: {
        id,
        organizationId,
        workspaceId,
        deletedAt: null,
        ...(isTestFilter !== undefined ? { isTest: isTestFilter } : {}),
      },
      select: ISSUED_ENDORSEMENT_SELECT,
    });
  }

  private buildWorkspaceListWhere(input: {
    organizationId: string;
    workspaceId: string;
    status?: CredentialStatus;
    isTest?: boolean;
    q?: string;
    cursor?: { createdAt: Date; id: string };
  }): Prisma.IssuedEndorsementWhereInput {
    const now = new Date();
    const andFilters: Prisma.IssuedEndorsementWhereInput[] = [
      {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        deletedAt: null,
        ...(input.isTest !== undefined ? { isTest: input.isTest } : {}),
      },
    ];

    if (input.status === "EXPIRED") {
      andFilters.push({
        OR: [{ status: "EXPIRED" }, { status: "ACTIVE", expiresAt: { lte: now } }],
      });
    } else if (input.status === "ACTIVE") {
      andFilters.push({
        status: "ACTIVE",
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      });
    } else if (input.status) {
      andFilters.push({ status: input.status });
    }

    if (input.q && input.q.trim().length > 0) {
      const term = input.q.trim();
      andFilters.push({
        OR: [
          { name: { contains: term, mode: "insensitive" } },
          { endorsedTargetId: { contains: term, mode: "insensitive" } },
          { endorsementComment: { contains: term, mode: "insensitive" } },
        ],
      });
    }

    if (input.cursor) {
      andFilters.push({
        OR: [
          { createdAt: { lt: input.cursor.createdAt } },
          { createdAt: input.cursor.createdAt, id: { lt: input.cursor.id } },
        ],
      });
    }

    return { AND: andFilters };
  }

  async listInWorkspace(
    input: {
      organizationId: string;
      workspaceId: string;
      page: number;
      limit: number;
      status?: CredentialStatus;
      isTest?: boolean;
      q?: string;
    },
    db: DbClient = this.prisma,
  ): Promise<{ items: IssuedEndorsementRecord[]; total: number }> {
    const where = this.buildWorkspaceListWhere(input);

    const [items, total] = await Promise.all([
      db.issuedEndorsement.findMany({
        where,
        select: ISSUED_ENDORSEMENT_SELECT,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.limit,
        take: input.limit,
      }),
      db.issuedEndorsement.count({ where }),
    ]);

    return { items, total };
  }

  async listInWorkspaceCursor(
    input: {
      organizationId: string;
      workspaceId: string;
      limit: number;
      cursor?: { createdAt: Date; id: string };
      status?: CredentialStatus;
      isTest?: boolean;
      q?: string;
    },
    db: DbClient = this.prisma,
  ): Promise<IssuedEndorsementRecord[]> {
    const where = this.buildWorkspaceListWhere(input);
    return db.issuedEndorsement.findMany({
      where,
      select: ISSUED_ENDORSEMENT_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
  }

  async markRevoked(
    id: string,
    revokedAt: Date,
    revocationReason: string,
    db: DbClient = this.prisma,
  ): Promise<IssuedEndorsementRecord> {
    // Law #5: NEVER set deletedAt when revoking!
    return db.issuedEndorsement.update({
      where: { id },
      data: {
        status: "REVOKED",
        revokedAt,
        revocationReason,
      },
      select: ISSUED_ENDORSEMENT_SELECT,
    });
  }
}
