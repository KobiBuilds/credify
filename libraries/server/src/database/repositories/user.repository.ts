import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService } from "../prisma.service.js";

export const USER_PUBLIC_SELECT = {
  id: true,
  email: true,
  name: true,
  avatarUrl: true,
  emailVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  emailVerifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthUserCredentials {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  passwordHash: string | null;
  emailVerifiedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class UserRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findPublicById(id: string): Promise<PublicUser | null> {
    return this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: USER_PUBLIC_SELECT,
    });
  }

  async findPublicByEmail(email: string): Promise<PublicUser | null> {
    return this.prisma.user.findFirst({
      where: { email, deletedAt: null },
      select: USER_PUBLIC_SELECT,
    });
  }

  /**
   * Internal-only credential lookup for AuthService password verification.
   * Return value must NEVER be exposed outside AuthService.
   */
  async findAuthCredentialsByEmail(email: string): Promise<AuthUserCredentials | null> {
    return this.prisma.user.findFirst({
      where: { email, deletedAt: null },
      select: {
        ...USER_PUBLIC_SELECT,
        passwordHash: true,
        deletedAt: true,
      },
    });
  }

  async countActiveUsers(): Promise<number> {
    return this.prisma.user.count({
      where: { deletedAt: null },
    });
  }

  async createUser(input: {
    id?: string;
    email: string;
    name: string;
    passwordHash: string | null;
    avatarUrl?: string | null;
    emailVerifiedAt?: Date | null;
  }): Promise<PublicUser> {
    return this.prisma.user.create({
      data: {
        id: input.id ?? generatePrefixedId("usr"),
        email: input.email,
        name: input.name,
        passwordHash: input.passwordHash,
        avatarUrl: input.avatarUrl ?? null,
        emailVerifiedAt: input.emailVerifiedAt ?? null,
      },
      select: USER_PUBLIC_SELECT,
    });
  }

  async markEmailVerified(userId: string, verifiedAt: Date): Promise<PublicUser> {
    return this.prisma.user.update({
      where: { id: userId },
      data: { emailVerifiedAt: verifiedAt },
      select: USER_PUBLIC_SELECT,
    });
  }

  async updatePasswordHash(userId: string, passwordHash: string): Promise<PublicUser> {
    return this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
      select: USER_PUBLIC_SELECT,
    });
  }

  /**
   * Operational soft-delete (F031 §3.3): atomically marks user deleted, revokes all active
   * refresh tokens, removes OAuth identities, and invalidates unused password reset tokens
   * so the email can cleanly re-register as a fresh usr_... account with zero inherited state.
   */
  async softDeleteUser(userId: string, now: Date = new Date()): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: { id: userId, deletedAt: null },
        data: { deletedAt: now },
      });
      if (updated.count === 0) {
        return false;
      }

      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });

      await tx.oAuthIdentity.deleteMany({
        where: { userId },
      });

      await tx.passwordResetToken.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: now },
      });

      return true;
    });
  }
}
