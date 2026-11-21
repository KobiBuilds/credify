import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma.service.js";

export const PASSWORD_RESET_TOKEN_SAFE_SELECT = {
  id: true,
  userId: true,
  expiresAt: true,
  usedAt: true,
  createdAt: true,
} as const;

export interface PasswordResetTokenRecord {
  id: string;
  userId: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

@Injectable()
export class PasswordResetTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<PasswordResetTokenRecord> {
    return this.prisma.passwordResetToken.create({
      data: {
        userId: input.userId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
      },
      select: PASSWORD_RESET_TOKEN_SAFE_SELECT,
    });
  }

  async findByTokenHash(tokenHash: string): Promise<PasswordResetTokenRecord | null> {
    return this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      select: PASSWORD_RESET_TOKEN_SAFE_SELECT,
    });
  }

  async consumeAndResetPassword(input: {
    tokenId: string;
    userId: string;
    newPasswordHash: string;
  }): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.update({
        where: { id: input.tokenId },
        data: { usedAt: now },
        select: { id: true },
      });

      await tx.user.update({
        where: { id: input.userId },
        data: { passwordHash: input.newPasswordHash },
        select: { id: true },
      });

      await tx.refreshToken.updateMany({
        where: { userId: input.userId, revokedAt: null },
        data: { revokedAt: now },
      });
    });
  }
}
