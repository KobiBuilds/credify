import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { ApiKeyMode, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

/**
 * Public API key projection (CONSTITUTION.md Law #4 & scripts/repo-check.mjs).
 * Strictly omits `keyHash`.
 */
export const API_KEY_PUBLIC_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  name: true,
  mode: true,
  keyPrefix: true,
  scopes: true,
  apiVersion: true,
  createdByUserId: true,
  lastUsedAt: true,
  expiresAt: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface ApiKeyPublicRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  mode: ApiKeyMode;
  keyPrefix: string;
  scopes: string[];
  apiVersion: string;
  createdByUserId: string | null;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class ApiKeyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    data: {
      id?: string;
      organizationId: string;
      workspaceId: string;
      name: string;
      mode: ApiKeyMode;
      keyPrefix: string;
      keyHash: string;
      scopes: string[];
      apiVersion: string;
      createdByUserId: string | null;
      expiresAt: Date | null;
    },
    db: DbClient = this.prisma,
  ): Promise<ApiKeyPublicRecord> {
    return db.apiKey.create({
      data: {
        ...data,
        id: data.id ?? generatePrefixedId("apk"),
      },
      select: API_KEY_PUBLIC_SELECT,
    });
  }

  async listInWorkspace(
    organizationId: string,
    workspaceId: string,
    db: DbClient = this.prisma,
  ): Promise<ApiKeyPublicRecord[]> {
    return db.apiKey.findMany({
      where: { organizationId, workspaceId },
      select: API_KEY_PUBLIC_SELECT,
      orderBy: { createdAt: "desc" },
    });
  }

  async findByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<ApiKeyPublicRecord | null> {
    return db.apiKey.findFirst({
      where: { id, organizationId, workspaceId },
      select: API_KEY_PUBLIC_SELECT,
    });
  }

  async findActiveByKeyHash(
    keyHash: string,
    now = new Date(),
    db: DbClient = this.prisma,
  ): Promise<ApiKeyPublicRecord | null> {
    return db.apiKey.findFirst({
      where: {
        keyHash,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: API_KEY_PUBLIC_SELECT,
    });
  }

  async touchLastUsed(id: string, now = new Date(), db: DbClient = this.prisma): Promise<void> {
    await db.apiKey.updateMany({
      where: { id },
      data: { lastUsedAt: now },
    });
  }

  async revoke(
    id: string,
    revokedAt = new Date(),
    db: DbClient = this.prisma,
  ): Promise<ApiKeyPublicRecord> {
    return db.apiKey.update({
      where: { id },
      data: { revokedAt },
      select: API_KEY_PUBLIC_SELECT,
    });
  }
}
