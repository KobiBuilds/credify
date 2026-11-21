import { Injectable } from "@nestjs/common";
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

  async findAnyByEmailIncludingDeleted(email: string): Promise<{
    id: string;
    email: string;
    name: string;
    avatarUrl: string | null;
    emailVerifiedAt: Date | null;
    deletedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  } | null> {
    return this.prisma.user.findUnique({
      where: { email },
      select: {
        ...USER_PUBLIC_SELECT,
        deletedAt: true,
      },
    });
  }

  /**
   * Internal-only credential lookup for AuthService password verification.
   * Return value must NEVER be exposed outside AuthService.
   */
  async findAuthCredentialsByEmail(email: string): Promise<AuthUserCredentials | null> {
    return this.prisma.user.findUnique({
      where: { email },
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
    email: string;
    name: string;
    passwordHash: string | null;
    avatarUrl?: string | null;
    emailVerifiedAt?: Date | null;
  }): Promise<PublicUser> {
    return this.prisma.user.create({
      data: {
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
}
