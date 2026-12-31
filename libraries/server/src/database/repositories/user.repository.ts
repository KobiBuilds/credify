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

export const USER_AUTH_STATE_SELECT = {
  ...USER_PUBLIC_SELECT,
  suspendedAt: true,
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

export interface AuthStateUser extends PublicUser {
  suspendedAt: Date | null;
}

export interface AuthUserCredentials {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  passwordHash: string | null;
  emailVerifiedAt: Date | null;
  suspendedAt: Date | null;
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

  async findAuthStateById(id: string): Promise<AuthStateUser | null> {
    return this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      select: USER_AUTH_STATE_SELECT,
    });
  }

  async findPublicByEmail(email: string): Promise<PublicUser | null> {
    return this.prisma.user.findFirst({
      where: { email, deletedAt: null },
      select: USER_PUBLIC_SELECT,
    });
  }

  async findNamesByIds(ids: readonly string[]): Promise<Map<string, string>> {
    const uniqueIds = [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0))];
    if (uniqueIds.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.user.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true, name: true },
    });
    const map = new Map<string, string>();
    for (const row of rows) {
      if (row.name) {
        map.set(row.id, row.name);
      }
    }
    return map;
  }

  async findAuthStateByEmail(email: string): Promise<AuthStateUser | null> {
    return this.prisma.user.findFirst({
      where: { email, deletedAt: null },
      select: USER_AUTH_STATE_SELECT,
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
        suspendedAt: true,
        deletedAt: true,
      },
    });
  }

  /**
   * Internal-only credential lookup by ID for AuthService password rotation.
   * Return value must NEVER be exposed outside AuthService.
   */
  async findAuthCredentialsById(userId: string): Promise<AuthUserCredentials | null> {
    return this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: {
        ...USER_PUBLIC_SELECT,
        passwordHash: true,
        suspendedAt: true,
        deletedAt: true,
      },
    });
  }

  async hasPasswordById(userId: string): Promise<boolean> {
    const row = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { passwordHash: true },
    });
    return Boolean(row?.passwordHash);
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

  async updateProfile(
    userId: string,
    data: { name?: string; avatarUrl?: string | null },
  ): Promise<PublicUser> {
    return this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.avatarUrl !== undefined ? { avatarUrl: data.avatarUrl } : {}),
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
   * Operator abuse kill-switch (F035 §4.6): atomically suspends the user,
   * revokes all active refresh tokens and MCP OAuth tokens, and returns the
   * revoked MCP token family IDs so live Redis MCP sessions can be terminated.
   */
  async suspendUser(
    userId: string,
    reason: string,
    now: Date = new Date(),
  ): Promise<{
    found: boolean;
    revokedRefreshTokens: number;
    revokedMcpTokens: number;
    revokedMcpFamilyIds: string[];
    organizationIds: string[];
  }> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.user.findFirst({
        where: { id: userId, deletedAt: null },
        select: { id: true },
      });
      if (!existing) {
        return {
          found: false,
          revokedRefreshTokens: 0,
          revokedMcpTokens: 0,
          revokedMcpFamilyIds: [],
          organizationIds: [],
        };
      }

      await tx.user.update({
        where: { id: userId },
        data: {
          suspendedAt: now,
          suspensionReason: reason,
        },
        select: { id: true },
      });

      const refreshRes = await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });

      const activeMcpTokens = await tx.mcpOAuthToken.findMany({
        where: { userId, revokedAt: null },
        select: { familyId: true },
      });
      const revokedMcpFamilyIds = Array.from(new Set(activeMcpTokens.map((t) => t.familyId)));

      const mcpRes = await tx.mcpOAuthToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });

      const memberships = await tx.orgMember.findMany({
        where: { userId, organization: { deletedAt: null } },
        select: { organizationId: true },
      });

      return {
        found: true,
        revokedRefreshTokens: refreshRes.count,
        revokedMcpTokens: mcpRes.count,
        revokedMcpFamilyIds,
        organizationIds: memberships.map((m) => m.organizationId),
      };
    });
  }

  async unsuspendUser(userId: string): Promise<{ found: boolean; organizationIds: string[] }> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.user.findFirst({
        where: { id: userId, deletedAt: null },
        select: { id: true },
      });
      if (!existing) {
        return { found: false, organizationIds: [] };
      }

      await tx.user.update({
        where: { id: userId },
        data: {
          suspendedAt: null,
          suspensionReason: null,
        },
        select: { id: true },
      });

      const memberships = await tx.orgMember.findMany({
        where: { userId, organization: { deletedAt: null } },
        select: { organizationId: true },
      });

      return {
        found: true,
        organizationIds: memberships.map((m) => m.organizationId),
      };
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
