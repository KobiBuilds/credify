import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma.service.js";

export const SYSTEM_META_SELECT = {
  key: true,
  value: true,
  updatedAt: true,
} as const;

export interface SystemMetaRecord {
  key: string;
  value: string;
  updatedAt: Date;
}

@Injectable()
export class SystemMetaRepository {
  constructor(private readonly prisma: PrismaService) {}

  async ping(): Promise<void> {
    await this.prisma.systemMeta.findFirst({
      select: { key: true },
    });
  }

  async findByKeys(keys: readonly string[]): Promise<SystemMetaRecord[]> {
    if (keys.length === 0) {
      return [];
    }
    return this.prisma.systemMeta.findMany({
      where: {
        key: { in: [...keys] },
      },
      select: SYSTEM_META_SELECT,
    });
  }

  async upsertFlag(key: string, value: string): Promise<SystemMetaRecord> {
    return this.prisma.systemMeta.upsert({
      where: { key },
      update: { value },
      create: { key, value },
      select: SYSTEM_META_SELECT,
    });
  }

  async deleteFlag(key: string): Promise<void> {
    await this.prisma.systemMeta.deleteMany({
      where: { key },
    });
  }
}
