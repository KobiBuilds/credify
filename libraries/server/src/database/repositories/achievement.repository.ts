import { Injectable } from "@nestjs/common";
import type {
  CredentialStatusMode,
  CredentialVisibility,
  Prisma,
} from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";
import {
  DESIGN_SUMMARY_SELECT,
  DESIGN_TEMPLATE_PUBLIC_SELECT,
  type DesignSummaryRecord,
  type DesignTemplatePublicRecord,
} from "./design-template.repository.js";

export const ACHIEVEMENT_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  name: true,
  description: true,
  criteriaNarrative: true,
  certificateDesignId: true,
  badgeDesignId: true,
  certificateDesign: {
    select: DESIGN_SUMMARY_SELECT,
  },
  badgeDesign: {
    select: DESIGN_SUMMARY_SELECT,
  },
  achievementType: true,
  achievementMetadataJson: true,
  attachedEndorsementsJson: true,
  defaultCryptosuite: true,
  defaultMandatoryPointersJson: true,
  defaultStatusMode: true,
  defaultExpiresInDays: true,
  defaultLocale: true,
  searchEngineIndexing: true,
  defaultVisibility: true,
  preventDuplicateRecipientEmail: true,
  isPublicCatalog: true,
  enrollUrl: true,
  emailSubjectTemplate: true,
  emailIntroText: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const ACHIEVEMENT_PUBLIC_SELECT = {
  ...ACHIEVEMENT_SELECT,
  badgeDesign: {
    select: DESIGN_TEMPLATE_PUBLIC_SELECT,
  },
  deletedAt: true,
} as const;

export interface AchievementRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  description: string;
  criteriaNarrative: string | null;
  certificateDesignId: string | null;
  badgeDesignId: string | null;
  certificateDesign: DesignSummaryRecord | null;
  badgeDesign: DesignSummaryRecord | null;
  achievementType: string | null;
  achievementMetadataJson: Prisma.JsonValue | null;
  attachedEndorsementsJson: Prisma.JsonValue | null;
  defaultCryptosuite: string;
  defaultMandatoryPointersJson: Prisma.JsonValue | null;
  defaultStatusMode: CredentialStatusMode;
  defaultExpiresInDays: number | null;
  defaultLocale?: string | null;
  searchEngineIndexing?: boolean | null;
  defaultVisibility?: CredentialVisibility;
  preventDuplicateRecipientEmail?: boolean;
  isPublicCatalog?: boolean;
  enrollUrl?: string | null;
  emailSubjectTemplate: string | null;
  emailIntroText: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AchievementPublicRecord extends Omit<AchievementRecord, "badgeDesign"> {
  badgeDesign: DesignTemplatePublicRecord | null;
  deletedAt: Date | null;
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class AchievementRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listInWorkspace(
    organizationId: string,
    workspaceId: string,
    db: DbClient = this.prisma,
  ): Promise<AchievementRecord[]> {
    return db.achievement.findMany({
      where: { organizationId, workspaceId, deletedAt: null },
      select: ACHIEVEMENT_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  }

  async listInWorkspaceCursor(
    input: {
      organizationId: string;
      workspaceId: string;
      limit: number;
      cursor?: { createdAt: Date; id: string };
    },
    db: DbClient = this.prisma,
  ): Promise<AchievementRecord[]> {
    const andFilters: Prisma.AchievementWhereInput[] = [
      {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        deletedAt: null,
      },
    ];
    if (input.cursor) {
      andFilters.push({
        OR: [
          { createdAt: { lt: input.cursor.createdAt } },
          { createdAt: input.cursor.createdAt, id: { lt: input.cursor.id } },
        ],
      });
    }
    return db.achievement.findMany({
      where: { AND: andFilters },
      select: ACHIEVEMENT_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
  }

  async findActiveByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<AchievementRecord | null> {
    return db.achievement.findFirst({
      where: { id, organizationId, workspaceId, deletedAt: null },
      select: ACHIEVEMENT_SELECT,
    });
  }

  async findByIdInWorkspaceIncludingDeleted(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<AchievementPublicRecord | null> {
    return db.achievement.findFirst({
      where: { id, organizationId, workspaceId },
      select: ACHIEVEMENT_PUBLIC_SELECT,
    });
  }

  async findPublicById(
    id: string,
    db: DbClient = this.prisma,
  ): Promise<AchievementPublicRecord | null> {
    return db.achievement.findFirst({
      where: {
        id,
        organization: { deletedAt: null },
      },
      select: ACHIEVEMENT_PUBLIC_SELECT,
    });
  }

  async hasAnyActiveForBadgeDesign(
    badgeDesignId: string,
    db: DbClient = this.prisma,
  ): Promise<boolean> {
    const row = await db.achievement.findFirst({
      where: {
        badgeDesignId,
        deletedAt: null,
        organization: { deletedAt: null },
      },
      select: { id: true },
    });
    return Boolean(row);
  }

  async hasActiveLmsRule(achievementId: string, db: DbClient = this.prisma): Promise<boolean> {
    const row = await db.lmsCourseRule.findFirst({
      where: {
        achievementId,
        deletedAt: null,
      },
      select: { id: true },
    });
    return Boolean(row);
  }

  async create(
    data: {
      id: string;
      organizationId: string;
      workspaceId: string;
      name: string;
      description: string;
      criteriaNarrative: string | null;
      certificateDesignId: string | null;
      badgeDesignId: string | null;
      achievementType?: string | null;
      achievementMetadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      attachedEndorsementsJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      defaultCryptosuite?: string;
      defaultMandatoryPointersJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      defaultStatusMode?: CredentialStatusMode;
      defaultExpiresInDays?: number | null;
      defaultLocale?: string | null;
      searchEngineIndexing?: boolean | null;
      defaultVisibility?: CredentialVisibility;
      preventDuplicateRecipientEmail?: boolean;
      isPublicCatalog?: boolean;
      enrollUrl?: string | null;
      emailSubjectTemplate?: string | null;
      emailIntroText?: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<AchievementRecord> {
    return db.achievement.create({
      data,
      select: ACHIEVEMENT_SELECT,
    });
  }

  async update(
    id: string,
    data: {
      name?: string;
      description?: string;
      criteriaNarrative?: string | null;
      certificateDesignId?: string | null;
      badgeDesignId?: string | null;
      achievementType?: string | null;
      achievementMetadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      attachedEndorsementsJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      defaultCryptosuite?: string;
      defaultMandatoryPointersJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      defaultStatusMode?: CredentialStatusMode;
      defaultExpiresInDays?: number | null;
      defaultLocale?: string | null;
      searchEngineIndexing?: boolean | null;
      defaultVisibility?: CredentialVisibility;
      preventDuplicateRecipientEmail?: boolean;
      isPublicCatalog?: boolean;
      enrollUrl?: string | null;
      emailSubjectTemplate?: string | null;
      emailIntroText?: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<AchievementRecord> {
    return db.achievement.update({
      where: { id },
      data,
      select: ACHIEVEMENT_SELECT,
    });
  }

  async updateAttachedEndorsements(
    id: string,
    attachedEndorsementsJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput,
    db: DbClient = this.prisma,
  ): Promise<AchievementRecord> {
    return db.achievement.update({
      where: { id },
      data: { attachedEndorsementsJson },
      select: ACHIEVEMENT_SELECT,
    });
  }

  async softDelete(id: string, deletedAt: Date, db: DbClient = this.prisma): Promise<void> {
    await db.achievement.update({
      where: { id },
      data: { deletedAt },
      select: { id: true },
    });
  }
}
