import { Injectable } from "@nestjs/common";
import type { Prisma, TemplateFormat } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const CREDENTIAL_TEMPLATE_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  name: true,
  description: true,
  format: true,
  widthPx: true,
  heightPx: true,
  backgroundStorageKey: true,
  backgroundContentType: true,
  elementsJson: true,
  defaultAchievementName: true,
  defaultAchievementDescription: true,
  defaultCriteriaNarrative: true,
  defaultBadgeImageKey: true,
  achievementType: true,
  achievementMetadataJson: true,
  attachedEndorsementsJson: true,
  defaultCryptosuite: true,
  defaultMandatoryPointersJson: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const CREDENTIAL_TEMPLATE_PUBLIC_SELECT = {
  ...CREDENTIAL_TEMPLATE_SELECT,
  deletedAt: true,
} as const;

export interface CredentialTemplateRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  description: string | null;
  format: TemplateFormat;
  widthPx: number;
  heightPx: number;
  backgroundStorageKey: string | null;
  backgroundContentType: string | null;
  elementsJson: Prisma.JsonValue;
  defaultAchievementName: string;
  defaultAchievementDescription: string;
  defaultCriteriaNarrative: string | null;
  defaultBadgeImageKey: string | null;
  achievementType: string | null;
  achievementMetadataJson: Prisma.JsonValue | null;
  attachedEndorsementsJson: Prisma.JsonValue | null;
  defaultCryptosuite: string;
  defaultMandatoryPointersJson: Prisma.JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CredentialTemplatePublicRecord extends CredentialTemplateRecord {
  deletedAt: Date | null;
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class CredentialTemplateRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listInWorkspace(
    organizationId: string,
    workspaceId: string,
    db: DbClient = this.prisma,
  ): Promise<CredentialTemplateRecord[]> {
    return db.credentialTemplate.findMany({
      where: { organizationId, workspaceId, deletedAt: null },
      select: CREDENTIAL_TEMPLATE_SELECT,
      orderBy: { createdAt: "desc" },
    });
  }

  async findActiveByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<CredentialTemplateRecord | null> {
    return db.credentialTemplate.findFirst({
      where: { id, organizationId, workspaceId, deletedAt: null },
      select: CREDENTIAL_TEMPLATE_SELECT,
    });
  }

  async findPublicById(
    id: string,
    db: DbClient = this.prisma,
  ): Promise<CredentialTemplatePublicRecord | null> {
    return db.credentialTemplate.findFirst({
      where: {
        id,
        organization: { deletedAt: null },
      },
      select: CREDENTIAL_TEMPLATE_PUBLIC_SELECT,
    });
  }

  async create(
    data: {
      id: string;
      organizationId: string;
      workspaceId: string;
      name: string;
      description: string | null;
      format: TemplateFormat;
      widthPx: number;
      heightPx: number;
      backgroundStorageKey: string | null;
      backgroundContentType: string | null;
      elementsJson: Prisma.InputJsonValue;
      defaultAchievementName: string;
      defaultAchievementDescription: string;
      defaultCriteriaNarrative: string | null;
      defaultBadgeImageKey: string | null;
      achievementType?: string | null;
      achievementMetadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      attachedEndorsementsJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      defaultCryptosuite?: string;
      defaultMandatoryPointersJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
    },
    db: DbClient = this.prisma,
  ): Promise<CredentialTemplateRecord> {
    return db.credentialTemplate.create({
      data,
      select: CREDENTIAL_TEMPLATE_SELECT,
    });
  }

  async update(
    id: string,
    data: {
      name?: string;
      description?: string | null;
      format?: TemplateFormat;
      widthPx?: number;
      heightPx?: number;
      backgroundStorageKey?: string | null;
      backgroundContentType?: string | null;
      elementsJson?: Prisma.InputJsonValue;
      defaultAchievementName?: string;
      defaultAchievementDescription?: string;
      defaultCriteriaNarrative?: string | null;
      achievementType?: string | null;
      achievementMetadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      attachedEndorsementsJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      defaultCryptosuite?: string;
      defaultMandatoryPointersJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
    },
    db: DbClient = this.prisma,
  ): Promise<CredentialTemplateRecord> {
    return db.credentialTemplate.update({
      where: { id },
      data,
      select: CREDENTIAL_TEMPLATE_SELECT,
    });
  }

  async updateAttachedEndorsements(
    id: string,
    attachedEndorsementsJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput,
    db: DbClient = this.prisma,
  ): Promise<CredentialTemplateRecord> {
    return db.credentialTemplate.update({
      where: { id },
      data: { attachedEndorsementsJson },
      select: CREDENTIAL_TEMPLATE_SELECT,
    });
  }

  async softDelete(id: string, deletedAt: Date, db: DbClient = this.prisma): Promise<void> {
    await db.credentialTemplate.update({
      where: { id },
      data: { deletedAt },
      select: { id: true },
    });
  }
}
