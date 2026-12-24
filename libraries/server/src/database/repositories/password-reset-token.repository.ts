import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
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

class InactiveUserResetError extends Error {
  constructor() {
    super("User is inactive or deleted.");
  }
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
        id: generatePrefixedId("prt"),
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
  }): Promise<boolean> {
    const now = new Date();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.passwordResetToken.updateMany({
          where: {
            id: input.tokenId,
            userId: input.userId,
            usedAt: null,
            expiresAt: { gt: now },
          },
          data: { usedAt: now },
        });

        if (claimed.count !== 1) {
          return false;
        }

        // Invalidate all other outstanding unused reset tokens for this user
        await tx.passwordResetToken.updateMany({
          where: { userId: input.userId, usedAt: null },
          data: { usedAt: now },
        });

        const updatedUser = await tx.user.updateMany({
          where: { id: input.userId, deletedAt: null },
          data: { passwordHash: input.newPasswordHash },
        });

        if (updatedUser.count !== 1) {
          throw new InactiveUserResetError();
        }

        // Completing a reset via an emailed token proves inbox ownership (SEC-H1 recovery path)
        await tx.user.updateMany({
          where: { id: input.userId, deletedAt: null, emailVerifiedAt: null },
          data: { emailVerifiedAt: now },
        });

        await tx.refreshToken.updateMany({
          where: { userId: input.userId, revokedAt: null },
          data: { revokedAt: now },
        });

        return true;
      });
    } catch (err) {
      if (err instanceof InactiveUserResetError) {
        return false;
      }
      throw err;
    }
  }
}
