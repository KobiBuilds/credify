import { Injectable } from "@nestjs/common";
import {
  generatePrefixedId,
  isPrefixedId,
  isPublicCode,
  type CredentialStatusFilter,
} from "@credify/helpers";
import type {
  CredentialStandard,
  CredentialStatus,
  CredentialStatusMode,
  CredentialVisibility,
  Prisma,
} from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

/**
 * Issuer-visible projection for authenticated workspace members.
 * Explicitly omits `identitySalt`, `recipientEmailHash`, and `designSnapshotJson`.
 */
export const ISSUED_CREDENTIAL_ISSUER_SELECT = {
  id: true,
  publicCode: true,
  organizationId: true,
  workspaceId: true,
  signingKeyId: true,
  issuerDid: true,
  standardType: true,
  proofFormat: true,
  status: true,
  statusMode: true,
  visibility: true,
  revision: true,
  recipientName: true,
  recipientEmail: true,
  achievementName: true,
  achievementDescription: true,
  achievementCriteriaNarrative: true,
  achievementImageUrl: true,
  achievementType: true,
  achievementMetadataJson: true,
  subjectMetadataJson: true,
  evidenceJson: true,
  customFieldsJson: true,
  cryptosuite: true,
  mandatoryPointersJson: true,
  signedPayloadJson: true,
  signedPayloadCompact: true,
  publicSignedPayloadJson: true,
  proofSummaryJson: true,
  statusListId: true,
  statusListIndex: true,
  suspensionStatusListId: true,
  suspensionStatusListIndex: true,
  issuedAt: true,
  validFrom: true,
  expiresAt: true,
  suspendedAt: true,
  suspensionReason: true,
  revokedAt: true,
  revocationReason: true,
  certificatePdfKey: true,
  certificatePngKey: true,
  certificateSvgKey: true,
  badgePngKey: true,
  badgeSvgKey: true,
  ogImageKey: true,
  achievementId: true,
  certificateDesignId: true,
  badgeDesignId: true,
  batchId: true,
  externalId: true,
  isTest: true,
  sendRecipientEmail: true,
  temporalWorkflowId: true,
  firstViewedAt: true,
  claimedAt: true,
  erasedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Unauthenticated public verification projection.
 * Strictly omits `recipientEmail`, `recipientEmailHash`, `identitySalt`, `designSnapshotJson`,
 * `firstViewedAt`, and `claimedAt`.
 */
export const ISSUED_CREDENTIAL_PUBLIC_SELECT = {
  id: true,
  publicCode: true,
  organizationId: true,
  workspaceId: true,
  issuerDid: true,
  standardType: true,
  proofFormat: true,
  status: true,
  statusMode: true,
  visibility: true,
  revision: true,
  recipientName: true,
  achievementName: true,
  achievementDescription: true,
  achievementCriteriaNarrative: true,
  achievementImageUrl: true,
  achievementType: true,
  achievementMetadataJson: true,
  subjectMetadataJson: true,
  evidenceJson: true,
  cryptosuite: true,
  mandatoryPointersJson: true,
  signedPayloadJson: true,
  signedPayloadCompact: true,
  publicSignedPayloadJson: true,
  proofSummaryJson: true,
  statusListId: true,
  statusListIndex: true,
  suspensionStatusListId: true,
  suspensionStatusListIndex: true,
  issuedAt: true,
  validFrom: true,
  expiresAt: true,
  suspendedAt: true,
  suspensionReason: true,
  revokedAt: true,
  revocationReason: true,
  certificatePdfKey: true,
  certificatePngKey: true,
  certificateSvgKey: true,
  badgePngKey: true,
  badgeSvgKey: true,
  ogImageKey: true,
  achievementId: true,
  certificateDesignId: true,
  badgeDesignId: true,
  isTest: true,
  erasedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Internal projection used strictly inside CredentialsService / CredentialArtifactService
 * during PATCH re-signing and dual-artifact rendering/re-rendering.
 * Never returned to HTTP controllers.
 */
const ISSUED_CREDENTIAL_INTERNAL_SIGN_SELECT = {
  ...ISSUED_CREDENTIAL_ISSUER_SELECT,
  identitySalt: true,
  designSnapshotJson: true,
} as const;

const ISSUED_CREDENTIAL_CLAIM_EMAIL_SELECT = {
  id: true,
  publicCode: true,
  organizationId: true,
  workspaceId: true,
  status: true,
  visibility: true,
  validFrom: true,
  expiresAt: true,
  erasedAt: true,
  recipientName: true,
  recipientEmail: true,
  achievementName: true,
  achievementId: true,
  certificatePngKey: true,
  badgePngKey: true,
  identitySalt: true,
  isTest: true,
  sendRecipientEmail: true,
} as const;

const ISSUED_CREDENTIAL_ANALYTICS_INTERNAL_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  achievementId: true,
  identitySalt: true,
  status: true,
  validFrom: true,
  expiresAt: true,
  isTest: true,
  deletedAt: true,
  firstViewedAt: true,
  claimedAt: true,
} as const;

export const ISSUED_CREDENTIAL_LEARNER_SELECT = {
  id: true,
  publicCode: true,
  organizationId: true,
  workspaceId: true,
  recipientName: true,
  recipientEmail: true,
  achievementName: true,
  achievementDescription: true,
  status: true,
  statusMode: true,
  visibility: true,
  revision: true,
  cryptosuite: true,
  signedPayloadJson: true,
  issuedAt: true,
  validFrom: true,
  expiresAt: true,
  suspendedAt: true,
  suspensionReason: true,
  updatedAt: true,
  certificatePngKey: true,
  badgePngKey: true,
  certificateDesign: {
    select: {
      widthPx: true,
      heightPx: true,
    },
  },
  isTest: true,
  organization: {
    select: {
      id: true,
      name: true,
      logoUrl: true,
    },
  },
} as const;

export interface IssuedCredentialClaimEmailRecord {
  id: string;
  publicCode: string;
  organizationId: string;
  workspaceId: string;
  status: CredentialStatus;
  visibility?: CredentialVisibility;
  validFrom: Date;
  expiresAt: Date | null;
  erasedAt: Date | null;
  recipientName: string;
  recipientEmail: string;
  achievementName: string;
  achievementId: string | null;
  certificatePngKey: string | null;
  badgePngKey: string | null;
  identitySalt: string;
  isTest: boolean;
  sendRecipientEmail: boolean;
}

export interface IssuedCredentialAnalyticsInternalRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  achievementId: string | null;
  identitySalt: string;
  status: CredentialStatus;
  validFrom: Date;
  expiresAt: Date | null;
  isTest: boolean;
  deletedAt: Date | null;
  firstViewedAt: Date | null;
  claimedAt: Date | null;
}

export interface IssuedCredentialLearnerRecord {
  id: string;
  publicCode: string;
  organizationId: string;
  workspaceId: string;
  recipientName: string;
  recipientEmail: string;
  achievementName: string;
  achievementDescription: string;
  status: CredentialStatus;
  statusMode: CredentialStatusMode;
  visibility?: CredentialVisibility;
  revision: number;
  cryptosuite: string;
  signedPayloadJson: Prisma.JsonValue | null;
  issuedAt: Date;
  validFrom: Date;
  expiresAt: Date | null;
  suspendedAt: Date | null;
  suspensionReason: string | null;
  updatedAt: Date;
  certificatePngKey: string | null;
  badgePngKey: string | null;
  certificateDesign: {
    widthPx: number;
    heightPx: number;
  } | null;
  isTest: boolean;
  organization: {
    id: string;
    name: string;
    logoUrl: string | null;
  };
}

export interface IssuedCredentialIssuerRecord {
  id: string;
  publicCode: string;
  organizationId: string;
  workspaceId: string;
  signingKeyId: string | null;
  issuerDid: string;
  standardType: CredentialStandard;
  proofFormat: string;
  status: CredentialStatus;
  statusMode: CredentialStatusMode;
  visibility?: CredentialVisibility;
  revision: number;
  recipientName: string;
  recipientEmail: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative: string | null;
  achievementImageUrl: string | null;
  achievementType: string | null;
  achievementMetadataJson: Prisma.JsonValue | null;
  subjectMetadataJson: Prisma.JsonValue | null;
  evidenceJson: Prisma.JsonValue | null;
  customFieldsJson: Prisma.JsonValue | null;
  cryptosuite: string;
  mandatoryPointersJson: Prisma.JsonValue | null;
  signedPayloadJson: Prisma.JsonValue | null;
  signedPayloadCompact: string | null;
  publicSignedPayloadJson: Prisma.JsonValue | null;
  proofSummaryJson: Prisma.JsonValue;
  statusListId: string | null;
  statusListIndex: number | null;
  suspensionStatusListId: string | null;
  suspensionStatusListIndex: number | null;
  issuedAt: Date;
  validFrom: Date;
  expiresAt: Date | null;
  suspendedAt: Date | null;
  suspensionReason: string | null;
  revokedAt: Date | null;
  revocationReason: string | null;
  certificatePdfKey: string | null;
  certificatePngKey: string | null;
  certificateSvgKey: string | null;
  badgePngKey: string | null;
  badgeSvgKey: string | null;
  ogImageKey: string | null;
  achievementId: string | null;
  certificateDesignId: string | null;
  badgeDesignId: string | null;
  batchId: string | null;
  externalId: string | null;
  isTest: boolean;
  sendRecipientEmail: boolean;
  temporalWorkflowId: string | null;
  firstViewedAt: Date | null;
  claimedAt: Date | null;
  erasedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface IssuedCredentialPublicRecord {
  id: string;
  publicCode: string;
  organizationId: string;
  workspaceId: string;
  issuerDid: string;
  standardType: CredentialStandard;
  proofFormat: string;
  status: CredentialStatus;
  statusMode: CredentialStatusMode;
  visibility?: CredentialVisibility;
  revision: number;
  recipientName: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative: string | null;
  achievementImageUrl: string | null;
  achievementType: string | null;
  achievementMetadataJson: Prisma.JsonValue | null;
  subjectMetadataJson: Prisma.JsonValue | null;
  evidenceJson: Prisma.JsonValue | null;
  cryptosuite: string;
  mandatoryPointersJson: Prisma.JsonValue | null;
  signedPayloadJson: Prisma.JsonValue | null;
  signedPayloadCompact: string | null;
  publicSignedPayloadJson: Prisma.JsonValue | null;
  proofSummaryJson: Prisma.JsonValue;
  statusListId: string | null;
  statusListIndex: number | null;
  suspensionStatusListId: string | null;
  suspensionStatusListIndex: number | null;
  issuedAt: Date;
  validFrom: Date;
  expiresAt: Date | null;
  suspendedAt: Date | null;
  suspensionReason: string | null;
  revokedAt: Date | null;
  revocationReason: string | null;
  certificatePdfKey: string | null;
  certificatePngKey: string | null;
  certificateSvgKey: string | null;
  badgePngKey: string | null;
  badgeSvgKey: string | null;
  ogImageKey: string | null;
  achievementId: string | null;
  certificateDesignId: string | null;
  badgeDesignId: string | null;
  isTest: boolean;
  erasedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface IssuedCredentialInternalSignRecord extends IssuedCredentialIssuerRecord {
  identitySalt: string;
  designSnapshotJson: Prisma.JsonValue | null;
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class IssuedCredentialRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    data: {
      id?: string;
      publicCode: string;
      organizationId: string;
      workspaceId: string;
      signingKeyId: string | null;
      issuerDid: string;
      standardType: CredentialStandard;
      proofFormat?: string;
      status: CredentialStatus;
      statusMode?: CredentialStatusMode;
      visibility?: CredentialVisibility;
      revision: number;
      recipientName: string;
      recipientEmail: string;
      recipientEmailHash: string;
      identitySalt: string;
      achievementName: string;
      achievementDescription: string;
      achievementCriteriaNarrative: string | null;
      achievementImageUrl: string | null;
      achievementType?: string | null;
      achievementMetadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      subjectMetadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      evidenceJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      customFieldsJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      cryptosuite?: string;
      mandatoryPointersJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      signedPayloadJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      signedPayloadCompact?: string | null;
      publicSignedPayloadJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      proofSummaryJson: Prisma.InputJsonValue;
      statusListId: string | null;
      statusListIndex: number | null;
      suspensionStatusListId?: string | null;
      suspensionStatusListIndex?: number | null;
      issuedAt: Date;
      validFrom?: Date;
      expiresAt: Date | null;
      suspendedAt?: Date | null;
      suspensionReason?: string | null;
      revokedAt?: Date | null;
      revocationReason?: string | null;
      designSnapshotJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      achievementId?: string | null;
      certificateDesignId?: string | null;
      badgeDesignId?: string | null;
      batchId?: string | null;
      externalId?: string | null;
      isTest?: boolean;
      sendRecipientEmail?: boolean;
      temporalWorkflowId?: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialIssuerRecord> {
    return db.issuedCredential.create({
      data: {
        ...data,
        id: data.id ?? generatePrefixedId("crd"),
        proofFormat: data.proofFormat ?? "DATA_INTEGRITY",
        validFrom: data.validFrom ?? data.issuedAt,
      },
      select: ISSUED_CREDENTIAL_ISSUER_SELECT,
    });
  }

  async countActiveByIssuerDid(
    organizationId: string,
    issuerDid: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    return db.issuedCredential.count({
      where: {
        organizationId,
        issuerDid,
        deletedAt: null,
      },
    });
  }

  async findActiveByExternalIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    externalId: string,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialIssuerRecord | null> {
    return db.issuedCredential.findFirst({
      where: {
        organizationId,
        workspaceId,
        externalId,
        deletedAt: null,
      },
      select: ISSUED_CREDENTIAL_ISSUER_SELECT,
    });
  }

  async findExistingExternalIdsInWorkspace(
    organizationId: string,
    workspaceId: string,
    externalIds: string[],
    db: DbClient = this.prisma,
  ): Promise<Array<{ id: string; externalId: string | null; isTest: boolean }>> {
    if (externalIds.length === 0) {
      return [];
    }
    return db.issuedCredential.findMany({
      where: {
        organizationId,
        workspaceId,
        externalId: { in: externalIds },
        deletedAt: null,
      },
      select: {
        id: true,
        externalId: true,
        isTest: true,
      },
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

  async findInternalForRender(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialInternalSignRecord | null> {
    return db.issuedCredential.findFirst({
      where: {
        id,
        organizationId,
        workspaceId,
        deletedAt: null,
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

  /**
   * Resolves a public credential by either its 12-char Base58 `publicCode` or its prefixed
   * `crd_...` entity ID (F031 §4.2). Returns `null` immediately for unrecognized formats.
   */
  async findPublicByIdOrCode(
    idOrCode: string,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialPublicRecord | null> {
    const trimmed = idOrCode.trim();
    if (isPublicCode(trimmed)) {
      return db.issuedCredential.findFirst({
        where: { publicCode: trimmed, deletedAt: null },
        select: ISSUED_CREDENTIAL_PUBLIC_SELECT,
      });
    }
    if (isPrefixedId(trimmed, "crd")) {
      return db.issuedCredential.findFirst({
        where: { id: trimmed, deletedAt: null },
        select: ISSUED_CREDENTIAL_PUBLIC_SELECT,
      });
    }
    return null;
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

  async findPublicBySuspensionStatusListEntry(
    suspensionStatusListId: string,
    suspensionStatusListIndex: number,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialPublicRecord | null> {
    return db.issuedCredential.findFirst({
      where: { suspensionStatusListId, suspensionStatusListIndex, deletedAt: null },
      select: ISSUED_CREDENTIAL_PUBLIC_SELECT,
    });
  }

  async hasAnyActiveForAchievement(
    achievementId: string,
    db: DbClient = this.prisma,
  ): Promise<boolean> {
    const row = await db.issuedCredential.findFirst({
      where: { achievementId, deletedAt: null },
      select: { id: true },
    });
    return Boolean(row);
  }

  async hasAnyActiveForBadgeDesign(
    badgeDesignId: string,
    db: DbClient = this.prisma,
  ): Promise<boolean> {
    const row = await db.issuedCredential.findFirst({
      where: { badgeDesignId, deletedAt: null },
      select: { id: true },
    });
    return Boolean(row);
  }

  async countIssuedByAchievementIds(
    organizationId: string,
    workspaceId: string,
    achievementIds: string[],
    db: DbClient = this.prisma,
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (achievementIds.length === 0) {
      return counts;
    }
    const grouped = await db.issuedCredential.groupBy({
      by: ["achievementId"],
      where: {
        organizationId,
        workspaceId,
        deletedAt: null,
        achievementId: { in: achievementIds },
      },
      _count: { id: true },
    });
    for (const row of grouped) {
      if (row.achievementId) {
        counts.set(row.achievementId, row._count.id);
      }
    }
    return counts;
  }

  private buildWorkspaceListWhere(input: {
    organizationId: string;
    workspaceId: string;
    status?: CredentialStatusFilter;
    q?: string;
    isTest?: boolean;
    achievementId?: string;
    batchId?: string;
    externalId?: string;
    hasExternalId?: boolean;
    cursor?: { createdAt: Date; id: string };
  }): Prisma.IssuedCredentialWhereInput {
    const now = new Date();
    const andFilters: Prisma.IssuedCredentialWhereInput[] = [
      {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        deletedAt: null,
        ...(input.isTest !== undefined ? { isTest: input.isTest } : {}),
        ...(input.achievementId ? { achievementId: input.achievementId } : {}),
        ...(input.batchId ? { batchId: input.batchId } : {}),
        ...(input.externalId ? { externalId: input.externalId } : {}),
        ...(input.hasExternalId === true
          ? { externalId: { not: null } }
          : input.hasExternalId === false
            ? { externalId: null }
            : {}),
      },
    ];

    if (input.status === "EXPIRED") {
      andFilters.push({
        OR: [
          { status: "EXPIRED" },
          { status: "ACTIVE", validFrom: { lte: now }, expiresAt: { lte: now } },
        ],
      });
    } else if (input.status === "ACTIVE") {
      andFilters.push({
        status: "ACTIVE",
        validFrom: { lte: now },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      });
    } else if (input.status === "NOT_YET_VALID") {
      andFilters.push({
        status: "ACTIVE",
        validFrom: { gt: now },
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
      status?: CredentialStatusFilter;
      q?: string;
      isTest?: boolean;
      achievementId?: string;
      batchId?: string;
      externalId?: string;
      hasExternalId?: boolean;
    },
    db: DbClient = this.prisma,
  ): Promise<{ items: IssuedCredentialIssuerRecord[]; total: number }> {
    const where = this.buildWorkspaceListWhere(input);

    const [items, total] = await Promise.all([
      db.issuedCredential.findMany({
        where,
        select: ISSUED_CREDENTIAL_ISSUER_SELECT,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.limit,
        take: input.limit,
      }),
      db.issuedCredential.count({ where }),
    ]);

    return { items, total };
  }

  async listInWorkspaceCursor(
    input: {
      organizationId: string;
      workspaceId: string;
      limit: number;
      cursor?: { createdAt: Date; id: string };
      status?: CredentialStatusFilter;
      q?: string;
      isTest?: boolean;
      achievementId?: string;
      batchId?: string;
      externalId?: string;
      hasExternalId?: boolean;
    },
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialIssuerRecord[]> {
    const where = this.buildWorkspaceListWhere(input);
    return db.issuedCredential.findMany({
      where,
      select: ISSUED_CREDENTIAL_ISSUER_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
  }

  async existsActiveLiveForRecipient(
    organizationId: string,
    workspaceId: string,
    achievementId: string,
    recipientEmailHash: string,
    db: DbClient = this.prisma,
  ): Promise<boolean> {
    const existing = await db.issuedCredential.findFirst({
      where: {
        organizationId,
        workspaceId,
        achievementId,
        recipientEmailHash,
        isTest: false,
        deletedAt: null,
        status: { notIn: ["REVOKED", "FAILED"] },
      },
      select: { id: true },
    });
    return Boolean(existing);
  }

  async updatePatched(
    id: string,
    data: {
      signingKeyId: string | null;
      issuerDid?: string;
      proofFormat?: string;
      visibility?: CredentialVisibility;
      revision: number;
      recipientName: string;
      recipientEmail: string;
      recipientEmailHash?: string;
      identitySalt: string;
      achievementName: string;
      achievementDescription: string;
      achievementCriteriaNarrative: string | null;
      achievementImageUrl: string | null;
      achievementType?: string | null;
      achievementMetadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      subjectMetadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      evidenceJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      customFieldsJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      cryptosuite?: string;
      mandatoryPointersJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      signedPayloadJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      signedPayloadCompact?: string | null;
      publicSignedPayloadJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      proofSummaryJson: Prisma.InputJsonValue;
      validFrom?: Date;
      expiresAt: Date | null;
      claimedAt?: Date | null;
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
   * Optimistic CAS patch update (F039 §4.5): atomically verifies expected revision,
   * ACTIVE status, non-erased, and non-deleted state before writing, preventing lost updates,
   * Temporal re-render ID collisions, and GDPR PII resurrection.
   */
  async updatePatchedCas(
    guard: {
      id: string;
      organizationId: string;
      workspaceId: string;
      expectedRevision: number;
    },
    data: {
      signingKeyId: string | null;
      issuerDid?: string;
      proofFormat?: string;
      visibility?: CredentialVisibility;
      revision: number;
      recipientName: string;
      recipientEmail: string;
      recipientEmailHash?: string;
      identitySalt: string;
      achievementName: string;
      achievementDescription: string;
      achievementCriteriaNarrative: string | null;
      achievementImageUrl: string | null;
      achievementType?: string | null;
      achievementMetadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      subjectMetadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      evidenceJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      customFieldsJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      cryptosuite?: string;
      mandatoryPointersJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      signedPayloadJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      signedPayloadCompact?: string | null;
      publicSignedPayloadJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      proofSummaryJson: Prisma.InputJsonValue;
      validFrom?: Date;
      expiresAt: Date | null;
      claimedAt?: Date | null;
    },
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialIssuerRecord | null> {
    const res = await db.issuedCredential.updateMany({
      where: {
        id: guard.id,
        organizationId: guard.organizationId,
        workspaceId: guard.workspaceId,
        revision: guard.expectedRevision,
        status: "ACTIVE",
        erasedAt: null,
        deletedAt: null,
      },
      data,
    });
    if (res.count === 0) {
      return null;
    }
    return db.issuedCredential.findUnique({
      where: { id: guard.id },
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

  /**
   * Decoupled Reversible Suspension (F032 §4.2, CONSTITUTION.md Law #5):
   * Strictly sets status = "SUSPENDED", suspendedAt, suspensionReason, and bumps updatedAt
   * (for pull-based Apple PassKit refresh) — NEVER touches deletedAt.
   */
  async markSuspended(
    id: string,
    suspendedAt: Date,
    suspensionReason: string | null,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialIssuerRecord> {
    return db.issuedCredential.update({
      where: { id },
      data: {
        status: "SUSPENDED",
        suspendedAt,
        suspensionReason,
        updatedAt: suspendedAt,
      },
      select: ISSUED_CREDENTIAL_ISSUER_SELECT,
    });
  }

  /**
   * Reinstates a previously suspended credential back to ACTIVE (F032 §4.2).
   * Bumps updatedAt for pull-based Apple PassKit refresh and never touches deletedAt.
   */
  async markReinstated(
    id: string,
    reinstatedAt: Date,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialIssuerRecord> {
    return db.issuedCredential.update({
      where: { id },
      data: {
        status: "ACTIVE",
        suspendedAt: null,
        suspensionReason: null,
        updatedAt: reinstatedAt,
      },
      select: ISSUED_CREDENTIAL_ISSUER_SELECT,
    });
  }

  async updateArtifactKeys(
    id: string,
    keys: {
      certificatePdfKey?: string | null;
      certificatePngKey?: string | null;
      certificateSvgKey?: string | null;
      badgePngKey?: string | null;
      badgeSvgKey?: string | null;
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

  async findInternalForClaimEmail(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialClaimEmailRecord | null> {
    return db.issuedCredential.findFirst({
      where: {
        id: credentialId,
        organizationId,
        workspaceId,
        deletedAt: null,
      },
      select: ISSUED_CREDENTIAL_CLAIM_EMAIL_SELECT,
    });
  }

  async findInternalForAnalytics(
    credentialId: string,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialAnalyticsInternalRecord | null> {
    return db.issuedCredential.findFirst({
      where: { id: credentialId },
      select: ISSUED_CREDENTIAL_ANALYTICS_INTERNAL_SELECT,
    });
  }

  async markFirstViewedIfUnset(
    credentialId: string,
    now: Date,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.issuedCredential.updateMany({
      where: { id: credentialId, firstViewedAt: null, deletedAt: null },
      data: { firstViewedAt: now },
    });
    return res.count;
  }

  async markClaimedIfUnset(
    credentialId: string,
    now: Date,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.issuedCredential.updateMany({
      where: { id: credentialId, claimedAt: null, deletedAt: null },
      data: { claimedAt: now },
    });
    return res.count;
  }

  async countCohortInWorkspace(input: {
    organizationId: string;
    workspaceId: string;
    achievementId?: string | null;
    fromUtc: Date;
    toUtc: Date;
  }): Promise<{ totalIssued: number; totalClaimed: number }> {
    const baseWhere: Prisma.IssuedCredentialWhereInput = {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      deletedAt: null,
      isTest: false,
      issuedAt: {
        gte: input.fromUtc,
        lte: input.toUtc,
      },
      ...(input.achievementId ? { achievementId: input.achievementId } : {}),
    };

    const [totalIssued, totalClaimed] = await Promise.all([
      this.prisma.issuedCredential.count({ where: baseWhere }),
      this.prisma.issuedCredential.count({
        where: {
          ...baseWhere,
          claimedAt: { not: null },
        },
      }),
    ]);

    return { totalIssued, totalClaimed };
  }

  async hasNonTestForRecipientEmail(
    normalizedEmail: string,
    db: DbClient = this.prisma,
  ): Promise<boolean> {
    const row = await db.issuedCredential.findFirst({
      where: {
        recipientEmail: normalizedEmail,
        deletedAt: null,
        isTest: false,
        organization: { deletedAt: null },
      },
      select: { id: true },
    });
    return Boolean(row);
  }

  async findLatestRecipientNameForEmail(
    normalizedEmail: string,
    db: DbClient = this.prisma,
  ): Promise<string | null> {
    const row = await db.issuedCredential.findFirst({
      where: {
        recipientEmail: normalizedEmail,
        deletedAt: null,
        isTest: false,
        organization: { deletedAt: null },
      },
      orderBy: { issuedAt: "desc" },
      select: { recipientName: true },
    });
    return row?.recipientName ?? null;
  }

  async listNonTestForRecipientEmail(
    normalizedEmail: string,
    db: DbClient = this.prisma,
    options?: {
      standardType?: CredentialStandard;
      excludeFutureValidFrom?: boolean;
      excludeOwnerOtpOnly?: boolean;
    },
  ): Promise<IssuedCredentialLearnerRecord[]> {
    return db.issuedCredential.findMany({
      where: {
        recipientEmail: normalizedEmail,
        deletedAt: null,
        isTest: false,
        organization: { deletedAt: null },
        ...(options?.standardType ? { standardType: options.standardType } : {}),
        ...(options?.excludeFutureValidFrom ? { validFrom: { lte: new Date() } } : {}),
        ...(options?.excludeOwnerOtpOnly ? { visibility: { not: "OWNER_OTP_ONLY" } } : {}),
      },
      orderBy: { issuedAt: "desc" },
      select: ISSUED_CREDENTIAL_LEARNER_SELECT,
    });
  }

  async findNonTestByIdForRecipientEmail(
    credentialId: string,
    normalizedEmail: string,
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialLearnerRecord | null> {
    return db.issuedCredential.findFirst({
      where: {
        id: credentialId,
        recipientEmail: normalizedEmail,
        deletedAt: null,
        isTest: false,
        organization: { deletedAt: null },
      },
      select: ISSUED_CREDENTIAL_LEARNER_SELECT,
    });
  }
}
