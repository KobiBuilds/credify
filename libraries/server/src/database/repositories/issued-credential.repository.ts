import { Injectable } from "@nestjs/common";
import type { CredentialStandard, CredentialStatus, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

/**
 * Issuer-visible projection for authenticated workspace members.
 * Explicitly omits `identitySalt`.
 */
export const ISSUED_CREDENTIAL_ISSUER_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  signingKeyId: true,
  standardType: true,
  status: true,
  revision: true,
  recipientName: true,
  recipientEmail: true,
  achievementName: true,
  achievementDescription: true,
  achievementCriteriaNarrative: true,
  achievementImageUrl: true,
  evidenceJson: true,
  customFieldsJson: true,
  signedPayloadJson: true,
  proofSummaryJson: true,
  statusListId: true,
  statusListIndex: true,
  issuedAt: true,
  expiresAt: true,
  revokedAt: true,
  revocationReason: true,
  pdfKey: true,
  pngKey: true,
  svgKey: true,
  ogImageKey: true,
  templateId: true,
  batchId: true,
  isTest: true,
  sendRecipientEmail: true,
  temporalWorkflowId: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Unauthenticated public verification projection.
 * Strictly omits `recipientEmail` and `identitySalt`.
 */
export const ISSUED_CREDENTIAL_PUBLIC_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  standardType: true,
  status: true,
  revision: true,
  recipientName: true,
  achievementName: true,
  achievementDescription: true,
  achievementCriteriaNarrative: true,
  achievementImageUrl: true,
  evidenceJson: true,
  signedPayloadJson: true,
  proofSummaryJson: true,
  statusListId: true,
  statusListIndex: true,
  issuedAt: true,
  expiresAt: true,
  revokedAt: true,
  revocationReason: true,
  pdfKey: true,
  pngKey: true,
  svgKey: true,
  ogImageKey: true,
  isTest: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Internal projection used strictly inside CredentialsService during PATCH re-signing.
 * Never returned to HTTP controllers.
 */
const ISSUED_CREDENTIAL_INTERNAL_SIGN_SELECT = {
  ...ISSUED_CREDENTIAL_ISSUER_SELECT,
  identitySalt: true,
} as const;

export interface IssuedCredentialIssuerRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  signingKeyId: string | null;
  standardType: CredentialStandard;
  status: CredentialStatus;
  revision: number;
  recipientName: string;
  recipientEmail: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative: string | null;
  achievementImageUrl: string | null;
  evidenceJson: Prisma.JsonValue | null;
  customFieldsJson: Prisma.JsonValue | null;
  signedPayloadJson: Prisma.JsonValue;
  proofSummaryJson: Prisma.JsonValue;
  statusListId: string;
  statusListIndex: number;
  issuedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  revocationReason: string | null;
  pdfKey: string | null;
  pngKey: string | null;
  svgKey: string | null;
  ogImageKey: string | null;
  templateId: string | null;
  batchId: string | null;
  isTest: boolean;
  sendRecipientEmail: boolean;
  temporalWorkflowId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface IssuedCredentialPublicRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  standardType: CredentialStandard;
  status: CredentialStatus;
  revision: number;
  recipientName: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative: string | null;
  achievementImageUrl: string | null;
  evidenceJson: Prisma.JsonValue | null;
  signedPayloadJson: Prisma.JsonValue;
  proofSummaryJson: Prisma.JsonValue;
  statusListId: string;
  statusListIndex: number;
  issuedAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  revocationReason: string | null;
  pdfKey: string | null;
  pngKey: string | null;
  svgKey: string | null;
  ogImageKey: string | null;
  isTest: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface IssuedCredentialInternalSignRecord extends IssuedCredentialIssuerRecord {
  identitySalt: string;
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class IssuedCredentialRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    data: {
      id: string;
      organizationId: string;
      workspaceId: string;
      signingKeyId: string | null;
      standardType: CredentialStandard;
      status: CredentialStatus;
      revision: number;
      recipientName: string;
      recipientEmail: string;
      identitySalt: string;
      achievementName: string;
      achievementDescription: string;
      achievementCriteriaNarrative: string | null;
      achievementImageUrl: string | null;
      evidenceJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      customFieldsJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      signedPayloadJson: Prisma.InputJsonValue;
      proofSummaryJson: Prisma.InputJsonValue;
      statusListId: string;
      statusListIndex: number;
      issuedAt: Date;
      expiresAt: Date | null;
      templateId?: string | null;
      batchId?: string | null;
      isTest?: boolean;
      sendRecipientEmail?: boolean;
      temporalWorkflowId?: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialIssuerRecord> {
    return db.issuedCredential.create({
      data,
      select: ISSUED_CREDENTIAL_ISSUER_SELECT,
    });
  }

  async findIssuerByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
    isTestFilter?: boolean,
  ): Promise<IssuedCredentialIssuerRecord | null> {
    return db.issuedCredential.findFirst({
      where: {
        id,
        organizationId,
        workspaceId,
        deletedAt: null,
        ...(isTestFilter !== undefined ? { isTest: isTestFilter } : {}),
      },
      select: ISSUED_CREDENTIAL_ISSUER_SELECT,
    });
  }

  async findInternalForPatch(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
    isTestFilter?: boolean,
  ): Promise<IssuedCredentialInternalSignRecord | null> {
    return db.issuedCredential.findFirst({
      where: {
        id,
        organizationId,
        workspaceId,
        deletedAt: null,
        ...(isTestFilter !== undefined ? { isTest: isTestFilter } : {}),
      },
      select: ISSUED_CREDENTIAL_INTERNAL_SIGN_SELECT,
    });
  }

  async findPublicById(
    id: string,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialPublicRecord | null> {
    return db.issuedCredential.findFirst({
      where: { id, deletedAt: null },
      select: ISSUED_CREDENTIAL_PUBLIC_SELECT,
    });
  }

  async findPublicByStatusListEntry(
    statusListId: string,
    statusListIndex: number,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialPublicRecord | null> {
    return db.issuedCredential.findFirst({
      where: { statusListId, statusListIndex, deletedAt: null },
      select: ISSUED_CREDENTIAL_PUBLIC_SELECT,
    });
  }

  async listInWorkspace(
    input: {
      organizationId: string;
      workspaceId: string;
      page: number;
      limit: number;
      status?: CredentialStatus;
      q?: string;
      isTest?: boolean;
    },
    db: DbClient = this.prisma,
  ): Promise<{ items: IssuedCredentialIssuerRecord[]; total: number }> {
    const now = new Date();
    const andFilters: Prisma.IssuedCredentialWhereInput[] = [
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
          { recipientName: { contains: term, mode: "insensitive" } },
          { recipientEmail: { contains: term, mode: "insensitive" } },
          { achievementName: { contains: term, mode: "insensitive" } },
        ],
      });
    }

    const where: Prisma.IssuedCredentialWhereInput = { AND: andFilters };

    const [items, total] = await Promise.all([
      db.issuedCredential.findMany({
        where,
        select: ISSUED_CREDENTIAL_ISSUER_SELECT,
        orderBy: { createdAt: "desc" },
        skip: (input.page - 1) * input.limit,
        take: input.limit,
      }),
      db.issuedCredential.count({ where }),
    ]);

    return { items, total };
  }

  async updatePatched(
    id: string,
    data: {
      signingKeyId: string | null;
      revision: number;
      recipientName: string;
      recipientEmail: string;
      identitySalt: string;
      achievementName: string;
      achievementDescription: string;
      achievementCriteriaNarrative: string | null;
      achievementImageUrl: string | null;
      evidenceJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      customFieldsJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      signedPayloadJson: Prisma.InputJsonValue;
      proofSummaryJson: Prisma.InputJsonValue;
      expiresAt: Date | null;
    },
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialIssuerRecord> {
    return db.issuedCredential.update({
      where: { id },
      data,
      select: ISSUED_CREDENTIAL_ISSUER_SELECT,
    });
  }

  /**
   * Decoupled Revocation (CONSTITUTION.md Law #5):
   * Strictly sets status = "REVOKED", revokedAt, and revocationReason — NEVER touches deletedAt.
   */
  async markRevoked(
    id: string,
    revokedAt: Date,
    revocationReason: string,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialIssuerRecord> {
    return db.issuedCredential.update({
      where: { id },
      data: {
        status: "REVOKED",
        revokedAt,
        revocationReason,
      },
      select: ISSUED_CREDENTIAL_ISSUER_SELECT,
    });
  }

  async updateArtifactKeys(
    id: string,
    keys: {
      pdfKey?: string | null;
      pngKey?: string | null;
      svgKey?: string | null;
      ogImageKey?: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialIssuerRecord> {
    return db.issuedCredential.update({
      where: { id },
      data: keys,
      select: ISSUED_CREDENTIAL_ISSUER_SELECT,
    });
  }

  async updateTemporalWorkflowId(
    id: string,
    temporalWorkflowId: string,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialIssuerRecord> {
    return db.issuedCredential.update({
      where: { id },
      data: { temporalWorkflowId },
      select: ISSUED_CREDENTIAL_ISSUER_SELECT,
    });
  }
}
