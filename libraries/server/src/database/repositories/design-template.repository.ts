import { Injectable } from "@nestjs/common";
import type {
  DesignKind,
  DesignPreset,
  DesignTintMode,
  Prisma,
} from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const DESIGN_TEMPLATE_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  name: true,
  description: true,
  kind: true,
  preset: true,
  widthPx: true,
  heightPx: true,
  transparentBg: true,
  starterKey: true,
  tintMode: true,
  accentColorHex: true,
  backgroundStorageKey: true,
  backgroundContentType: true,
  elementsJson: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const DESIGN_TEMPLATE_PUBLIC_SELECT = {
  ...DESIGN_TEMPLATE_SELECT,
  deletedAt: true,
} as const;

export const DESIGN_SUMMARY_SELECT = {
  id: true,
  name: true,
  kind: true,
  preset: true,
  widthPx: true,
  heightPx: true,
  starterKey: true,
  tintMode: true,
  accentColorHex: true,
  backgroundStorageKey: true,
  deletedAt: true,
} as const;

export interface DesignTemplateRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  description: string | null;
  kind: DesignKind;
  preset: DesignPreset;
  widthPx: number;
  heightPx: number;
  transparentBg: boolean;
  starterKey: string | null;
  tintMode: DesignTintMode;
  accentColorHex: string | null;
  backgroundStorageKey: string | null;
  backgroundContentType: string | null;
  elementsJson: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
}

export interface DesignTemplatePublicRecord extends DesignTemplateRecord {
  deletedAt: Date | null;
}

export const DESIGN_DIMENSIONS_SELECT = {
  id: true,
  widthPx: true,
  heightPx: true,
} as const;

export interface DesignDimensionsRecord {
  id: string;
  widthPx: number;
  heightPx: number;
}

export interface DesignSummaryRecord {
  id: string;
  name: string;
  kind: DesignKind;
  preset: DesignPreset;
  widthPx: number;
  heightPx: number;
  starterKey: string | null;
  tintMode: DesignTintMode;
  accentColorHex: string | null;
  backgroundStorageKey: string | null;
  deletedAt: Date | null;
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class DesignTemplateRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listInWorkspace(
    organizationId: string,
    workspaceId: string,
    kind?: DesignKind,
    db: DbClient = this.prisma,
  ): Promise<DesignTemplateRecord[]> {
    return db.designTemplate.findMany({
      where: {
        organizationId,
        workspaceId,
        deletedAt: null,
        ...(kind ? { kind } : {}),
      },
      select: DESIGN_TEMPLATE_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  }

  async listInWorkspaceCursor(
    input: {
      organizationId: string;
      workspaceId: string;
      kind?: DesignKind;
      limit: number;
      cursor?: { createdAt: Date; id: string };
    },
    db: DbClient = this.prisma,
  ): Promise<DesignTemplateRecord[]> {
    const andFilters: Prisma.DesignTemplateWhereInput[] = [
      {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        deletedAt: null,
        ...(input.kind ? { kind: input.kind } : {}),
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
    return db.designTemplate.findMany({
      where: { AND: andFilters },
      select: DESIGN_TEMPLATE_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
  }

  async findActiveByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<DesignTemplateRecord | null> {
    return db.designTemplate.findFirst({
      where: { id, organizationId, workspaceId, deletedAt: null },
      select: DESIGN_TEMPLATE_SELECT,
    });
  }

  /**
   * Used during credential rendering / PATCH re-rendering so soft-deleting a DesignTemplate
   * never breaks historical IssuedCredentials belonging to the same org & workspace.
   */
  async findByIdInWorkspaceIncludingDeleted(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<DesignTemplatePublicRecord | null> {
    return db.designTemplate.findFirst({
      where: { id, organizationId, workspaceId },
      select: DESIGN_TEMPLATE_PUBLIC_SELECT,
    });
  }

  async findDimensionsByIdsInWorkspace(
    organizationId: string,
    workspaceId: string,
    ids: string[],
    db: DbClient = this.prisma,
  ): Promise<DesignDimensionsRecord[]> {
    const uniqueIds = Array.from(new Set(ids.filter((id) => id.trim().length > 0)));
    if (uniqueIds.length === 0) {
      return [];
    }
    return db.designTemplate.findMany({
      where: {
        organizationId,
        workspaceId,
        id: { in: uniqueIds },
      },
      select: DESIGN_DIMENSIONS_SELECT,
    });
  }

  async findPublicById(
    id: string,
    db: DbClient = this.prisma,
  ): Promise<DesignTemplatePublicRecord | null> {
    return db.designTemplate.findFirst({
      where: {
        id,
        organization: { deletedAt: null },
      },
      select: DESIGN_TEMPLATE_PUBLIC_SELECT,
    });
  }

  async create(
    data: {
      id: string;
      organizationId: string;
      workspaceId: string;
      name: string;
      description: string | null;
      kind: DesignKind;
      preset: DesignPreset;
      widthPx: number;
      heightPx: number;
      transparentBg: boolean;
      starterKey: string | null;
      tintMode: DesignTintMode;
      accentColorHex: string | null;
      backgroundStorageKey: string | null;
      backgroundContentType: string | null;
      elementsJson: Prisma.InputJsonValue;
    },
    db: DbClient = this.prisma,
  ): Promise<DesignTemplateRecord> {
    return db.designTemplate.create({
      data,
      select: DESIGN_TEMPLATE_SELECT,
    });
  }

  async update(
    id: string,
    data: {
      name?: string;
      description?: string | null;
      preset?: DesignPreset;
      widthPx?: number;
      heightPx?: number;
      transparentBg?: boolean;
      starterKey?: string | null;
      tintMode?: DesignTintMode;
      accentColorHex?: string | null;
      backgroundStorageKey?: string | null;
      backgroundContentType?: string | null;
      elementsJson?: Prisma.InputJsonValue;
    },
    db: DbClient = this.prisma,
  ): Promise<DesignTemplateRecord> {
    return db.designTemplate.update({
      where: { id },
      data,
      select: DESIGN_TEMPLATE_SELECT,
    });
  }

  async softDelete(id: string, deletedAt: Date, db: DbClient = this.prisma): Promise<void> {
    await db.designTemplate.update({
      where: { id },
      data: { deletedAt },
      select: { id: true },
    });
  }
}
