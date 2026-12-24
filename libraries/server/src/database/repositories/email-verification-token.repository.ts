import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService } from "../prisma.service.js";

export const EMAIL_VERIFICATION_TOKEN_SAFE_SELECT = {
  id: true,
  userId: true,
  email: true,
  expiresAt: true,
  usedAt: true,
  createdAt: true,
} as const;

export interface EmailVerificationTokenRecord {
  id: string;
  userId: string;
  email: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

class InactiveVerificationUserError extends Error {
  constructor() {
    super("User is inactive, deleted, or suspended.");
  }
}

@Injectable()
export class EmailVerificationTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(input: {
    userId: string;
    email: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<EmailVerificationTokenRecord> {
    return this.prisma.emailVerificationToken.create({
      data: {
        id: generatePrefixedId("evt"),
        userId: input.userId,
        email: input.email.trim().toLowerCase(),
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
      },
      select: EMAIL_VERIFICATION_TOKEN_SAFE_SELECT,
    });
  }

  async findByTokenHash(tokenHash: string): Promise<EmailVerificationTokenRecord | null> {
    return this.prisma.emailVerificationToken.findUnique({
      where: { tokenHash },
      select: EMAIL_VERIFICATION_TOKEN_SAFE_SELECT,
    });
  }

  async invalidateUnusedForUser(userId: string, now: Date = new Date()): Promise<number> {
    const result = await this.prisma.emailVerificationToken.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: now },
    });
    return result.count;
  }

  async consumeAndVerifyEmail(input: {
    tokenId: string;
    userId: string;
    email: string;
    now?: Date;
  }): Promise<"verified" | "invalid" | "suspended"> {
    const now = input.now ?? new Date();
    const expectedEmail = input.email.trim().toLowerCase();

    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.findUnique({
          where: { id: input.userId },
          select: {
            id: true,
            email: true,
            deletedAt: true,
            suspendedAt: true,
          },
        });

        if (!user || user.deletedAt !== null) {
          return "invalid";
        }
        if (user.suspendedAt !== null) {
          return "suspended";
        }
        if (user.email.trim().toLowerCase() !== expectedEmail) {
          return "invalid";
        }

        const claimed = await tx.emailVerificationToken.updateMany({
          where: {
            id: input.tokenId,
            userId: input.userId,
            usedAt: null,
            expiresAt: { gt: now },
          },
          data: { usedAt: now },
        });
        if (claimed.count !== 1) {
          return "invalid";
        }

        await tx.emailVerificationToken.updateMany({
          where: { userId: input.userId, usedAt: null },
          data: { usedAt: now },
        });

        const updatedUser = await tx.user.updateMany({
          where: { id: input.userId, deletedAt: null, suspendedAt: null },
          data: { emailVerifiedAt: now },
        });
        if (updatedUser.count !== 1) {
          throw new InactiveVerificationUserError();
        }

        return "verified";
      });
    } catch (err) {
      if (err instanceof InactiveVerificationUserError) {
        return "invalid";
      }
      throw err;
    }
  }
}
