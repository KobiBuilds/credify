import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type {
  ArtifactKind,
  CredentialVisibility,
  Prisma,
} from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const ACHIEVEMENT_DESIGN_ATTACHMENT_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  achievementId: true,
  designTemplateId: true,
  kind: true,
  label: true,
  locale: true,
  sortOrder: true,
  visibility: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface AchievementDesignAttachmentRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  achievementId: string;
  designTemplateId: string;
  kind: ArtifactKind;
  label: string;
  locale: string | null;
  sortOrder: number;
  visibility: CredentialVisibility;
  createdAt: Date;
  updatedAt: Date;
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class AchievementDesignAttachmentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listByAchievementId(
    organizationId: string,
    workspaceId: string,
    achievementId: string,
    db: DbClient = this.prisma,
  ): Promise<AchievementDesignAttachmentRecord[]> {
    return db.achievementDesignAttachment.findMany({
      where: { organizationId, workspaceId, achievementId },
      select: ACHIEVEMENT_DESIGN_ATTACHMENT_SELECT,
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });
  }

  async create(
    input: {
      id?: string;
      organizationId: string;
      workspaceId: string;
      achievementId: string;
      designTemplateId: string;
      kind: ArtifactKind;
      label: string;
      locale?: string | null;
      sortOrder?: number;
      visibility?: CredentialVisibility;
    },
    db: DbClient = this.prisma,
  ): Promise<AchievementDesignAttachmentRecord> {
    return db.achievementDesignAttachment.create({
      data: {
        id: input.id ?? generatePrefixedId("ada"),
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        achievementId: input.achievementId,
        designTemplateId: input.designTemplateId,
        kind: input.kind,
        label: input.label,
        locale: input.locale ?? null,
        sortOrder: input.sortOrder ?? 0,
        visibility: input.visibility ?? "PUBLIC",
      },
      select: ACHIEVEMENT_DESIGN_ATTACHMENT_SELECT,
    });
  }

  async deleteById(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<boolean> {
    const res = await db.achievementDesignAttachment.deleteMany({
      where: { id, organizationId, workspaceId },
    });
    return res.count > 0;
  }
}
