import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { CredentialStatus, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

const LEARNER_VISIBILITY_SELECT = {
  id: true,
  learnerProfileId: true,
  credentialId: true,
  isVisible: true,
  sortOrder: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface LearnerVisibilityRecord {
  id: string;
  learnerProfileId: string;
  credentialId: string;
  isVisible: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicVisibleCredentialRow {
  sortOrder: number;
  credential: {
    id: string;
    publicCode: string;
    organizationId: string;
    workspaceId: string;
    achievementName: string;
    achievementDescription: string;
    status: CredentialStatus;
    revision: number;
    issuedAt: Date;
    validFrom: Date;
    expiresAt: Date | null;
    certificatePngKey: string | null;
    badgePngKey: string | null;
    certificateDesign: {
      widthPx: number;
      heightPx: number;
    } | null;
    organization: {
      id: string;
      name: string;
      logoUrl: string | null;
    };
  };
}

@Injectable()
export class LearnerVisibilityRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listByLearnerProfileId(
    learnerProfileId: string,
    db: DbClient = this.prisma,
  ): Promise<LearnerVisibilityRecord[]> {
    return db.learnerCredentialVisibility.findMany({
      where: { learnerProfileId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: LEARNER_VISIBILITY_SELECT,
    });
  }

  async upsertVisibility(
    input: {
      learnerProfileId: string;
      credentialId: string;
      isVisible: boolean;
      sortOrder?: number;
    },
    db: DbClient = this.prisma,
  ): Promise<LearnerVisibilityRecord> {
    return db.learnerCredentialVisibility.upsert({
      where: {
        learnerProfileId_credentialId: {
          learnerProfileId: input.learnerProfileId,
          credentialId: input.credentialId,
        },
      },
      create: {
        id: generatePrefixedId("lcv"),
        learnerProfileId: input.learnerProfileId,
        credentialId: input.credentialId,
        isVisible: input.isVisible,
        sortOrder: input.sortOrder ?? 0,
      },
      update: {
        isVisible: input.isVisible,
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      },
      select: LEARNER_VISIBILITY_SELECT,
    });
  }

  async ensureVisibilityRow(
    learnerProfileId: string,
    credentialId: string,
    db: DbClient = this.prisma,
  ): Promise<void> {
    await db.learnerCredentialVisibility.upsert({
      where: {
        learnerProfileId_credentialId: {
          learnerProfileId,
          credentialId,
        },
      },
      create: {
        id: generatePrefixedId("lcv"),
        learnerProfileId,
        credentialId,
        isVisible: false,
        sortOrder: 0,
      },
      update: {},
      select: { id: true },
    });
  }

  async deleteAllForProfile(learnerProfileId: string, db: DbClient = this.prisma): Promise<void> {
    await db.learnerCredentialVisibility.deleteMany({
      where: { learnerProfileId },
    });
  }

  async deleteAllForCredential(credentialId: string, db: DbClient = this.prisma): Promise<void> {
    await db.learnerCredentialVisibility.deleteMany({
      where: { credentialId },
    });
  }

  /**
   * Lists explicitly opted-in, non-deleted, non-test, non-revoked, non-OWNER_OTP_ONLY credentials
   * for /p/[username] using strict nested explicit `select` projections (omitting recipientEmail & identitySalt).
   */
  async listPublicVisibleForProfile(input: {
    learnerProfileId: string;
    verifiedEmail: string;
    scopedOrganizationId?: string | null;
    scopedWorkspaceId?: string | null;
    now?: Date;
  }): Promise<PublicVisibleCredentialRow[]> {
    const now = input.now ?? new Date();
    return this.prisma.learnerCredentialVisibility.findMany({
      where: {
        learnerProfileId: input.learnerProfileId,
        isVisible: true,
        credential: {
          recipientEmail: input.verifiedEmail,
          deletedAt: null,
          isTest: false,
          visibility: { not: "OWNER_OTP_ONLY" },
          status: { notIn: ["REVOKED", "SUSPENDED"] },
          validFrom: { lte: now },
          organization: { deletedAt: null },
          ...(input.scopedOrganizationId ? { organizationId: input.scopedOrganizationId } : {}),
          ...(input.scopedWorkspaceId ? { workspaceId: input.scopedWorkspaceId } : {}),
        },
      },
      orderBy: [{ sortOrder: "asc" }, { credential: { issuedAt: "desc" } }],
      select: {
        sortOrder: true,
        credential: {
          select: {
            id: true,
            publicCode: true,
            organizationId: true,
            workspaceId: true,
            achievementName: true,
            achievementDescription: true,
            status: true,
            revision: true,
            issuedAt: true,
            validFrom: true,
            expiresAt: true,
            certificatePngKey: true,
            badgePngKey: true,
            certificateDesign: {
              select: {
                widthPx: true,
                heightPx: true,
              },
            },
            organization: {
              select: {
                id: true,
                name: true,
                logoUrl: true,
              },
            },
          },
        },
      },
    });
  }
}
