import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService } from "../prisma.service.js";
import { USER_PUBLIC_SELECT, type PublicUser } from "./user.repository.js";

export interface OAuthIdentityWithUser {
  id: string;
  userId: string;
  provider: string;
  providerAccountId: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  user: PublicUser & { deletedAt: Date | null; suspendedAt: Date | null };
}

@Injectable()
export class OAuthIdentityRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByProviderAccount(
    provider: string,
    providerAccountId: string,
  ): Promise<OAuthIdentityWithUser | null> {
    return this.prisma.oAuthIdentity.findUnique({
      where: {
        provider_providerAccountId: {
          provider,
          providerAccountId,
        },
      },
      select: {
        id: true,
        userId: true,
        provider: true,
        providerAccountId: true,
        email: true,
        displayName: true,
        avatarUrl: true,
        user: {
          select: {
            ...USER_PUBLIC_SELECT,
            deletedAt: true,
            suspendedAt: true,
          },
        },
      },
    });
  }

  async create(input: {
    userId: string;
    provider: string;
    providerAccountId: string;
    email?: string | null;
    displayName?: string | null;
    avatarUrl?: string | null;
  }): Promise<{ id: string; userId: string; provider: string; providerAccountId: string }> {
    return this.prisma.oAuthIdentity.create({
      data: {
        id: generatePrefixedId("oai"),
        userId: input.userId,
        provider: input.provider,
        providerAccountId: input.providerAccountId,
        email: input.email ?? null,
        displayName: input.displayName ?? null,
        avatarUrl: input.avatarUrl ?? null,
      },
      select: {
        id: true,
        userId: true,
        provider: true,
        providerAccountId: true,
      },
    });
  }

  async listPublicByUserId(userId: string): Promise<
    Array<{
      id: string;
      provider: string;
      email: string | null;
      displayName: string | null;
      avatarUrl: string | null;
      createdAt: Date;
    }>
  > {
    return this.prisma.oAuthIdentity.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        provider: true,
        email: true,
        displayName: true,
        avatarUrl: true,
        createdAt: true,
      },
    });
  }
}
