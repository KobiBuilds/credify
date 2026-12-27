import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService } from "../prisma.service.js";

export const REFRESH_TOKEN_SAFE_SELECT = {
  id: true,
  userId: true,
  familyId: true,
  expiresAt: true,
  revokedAt: true,
  replacedByTokenId: true,
  userAgent: true,
  ipAddress: true,
  createdAt: true,
} as const;

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  familyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedByTokenId: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
}

@Injectable()
export class RefreshTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: {
    userId: string;
    familyId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent?: string | null;
    ipAddress?: string | null;
  }): Promise<RefreshTokenRecord> {
    return this.prisma.refreshToken.create({
      data: {
        id: generatePrefixedId("rft"),
        userId: input.userId,
        familyId: input.familyId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        userAgent: input.userAgent ?? null,
        ipAddress: input.ipAddress ?? null,
      },
      select: REFRESH_TOKEN_SAFE_SELECT,
    });
  }

  async findByTokenHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    return this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      select: REFRESH_TOKEN_SAFE_SELECT,
    });
  }

  async rotateToken(input: {
    previousTokenId: string;
    userId: string;
    familyId: string;
    newTokenHash: string;
    expiresAt: Date;
    userAgent?: string | null;
    ipAddress?: string | null;
  }): Promise<RefreshTokenRecord | null> {
    const now = new Date();
    const nextTokenId = generatePrefixedId("rft");

    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.refreshToken.updateMany({
        where: {
          id: input.previousTokenId,
          userId: input.userId,
          familyId: input.familyId,
          revokedAt: null,
          replacedByTokenId: null,
          expiresAt: { gt: now },
        },
        data: {
          revokedAt: now,
          replacedByTokenId: nextTokenId,
        },
      });

      if (claimed.count !== 1) {
        return null;
      }

      return tx.refreshToken.create({
        data: {
          id: nextTokenId,
          userId: input.userId,
          familyId: input.familyId,
          tokenHash: input.newTokenHash,
          expiresAt: input.expiresAt,
          userAgent: input.userAgent ?? null,
          ipAddress: input.ipAddress ?? null,
        },
        select: REFRESH_TOKEN_SAFE_SELECT,
      });
    });
  }

  async revokeFamily(familyId: string): Promise<number> {
    const result = await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return result.count;
  }

  async revokeAllForUser(userId: string, now: Date = new Date()): Promise<number> {
    const result = await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    });
    return result.count;
  }

  async listActiveByUserId(
    userId: string,
    now: Date = new Date(),
    limit = 100,
  ): Promise<RefreshTokenRecord[]> {
    return this.prisma.refreshToken.findMany({
      where: {
        userId,
        revokedAt: null,
        replacedByTokenId: null,
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: REFRESH_TOKEN_SAFE_SELECT,
    });
  }

  async findActiveByIdForUser(
    userId: string,
    tokenId: string,
    now: Date = new Date(),
  ): Promise<RefreshTokenRecord | null> {
    return this.prisma.refreshToken.findFirst({
      where: {
        id: tokenId,
        userId,
        revokedAt: null,
        replacedByTokenId: null,
        expiresAt: { gt: now },
      },
      select: REFRESH_TOKEN_SAFE_SELECT,
    });
  }

  async revokeFamilyForUser(
    userId: string,
    familyId: string,
    now: Date = new Date(),
  ): Promise<number> {
    const result = await this.prisma.refreshToken.updateMany({
      where: { userId, familyId, revokedAt: null, expiresAt: { gt: now } },
      data: { revokedAt: now },
    });
    return result.count;
  }

  async revokeAllExceptFamilyForUser(
    userId: string,
    keepFamilyId: string,
    now: Date = new Date(),
  ): Promise<number> {
    const result = await this.prisma.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
        expiresAt: { gt: now },
        familyId: { not: keepFamilyId },
      },
      data: { revokedAt: now },
    });
    return result.count;
  }
}
