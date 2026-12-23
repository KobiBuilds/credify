import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

/**
 * Self-authenticated LearnerProfile projection.
 */
export const LEARNER_PROFILE_SELF_SELECT = {
  id: true,
  email: true,
  username: true,
  displayName: true,
  headline: true,
  bio: true,
  avatarUrl: true,
  linkedinUrl: true,
  websiteUrl: true,
  learnerDid: true,
  isPublic: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Unauthenticated public portfolio projection (/p/[username]).
 * Strictly omits `email`, `emailVerifiedAt`, and `learnerDid` (CONSTITUTION.md Law #4).
 */
export const LEARNER_PROFILE_PUBLIC_SELECT = {
  id: true,
  username: true,
  displayName: true,
  headline: true,
  bio: true,
  avatarUrl: true,
  linkedinUrl: true,
  websiteUrl: true,
  isPublic: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Internal projection used strictly inside LearnerBackpackService to verify
 * credential ownership (`recipientEmail === profile.email`) while keeping email out of DTOs.
 */
const LEARNER_PROFILE_PUBLIC_LOOKUP_SELECT = {
  ...LEARNER_PROFILE_PUBLIC_SELECT,
  email: true,
} as const;

export interface LearnerProfileSelfRecord {
  id: string;
  email: string;
  username: string | null;
  displayName: string;
  headline: string | null;
  bio: string | null;
  avatarUrl: string | null;
  linkedinUrl: string | null;
  websiteUrl: string | null;
  learnerDid: string | null;
  isPublic: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface LearnerProfilePublicLookupRecord {
  id: string;
  email: string;
  username: string | null;
  displayName: string;
  headline: string | null;
  bio: string | null;
  avatarUrl: string | null;
  linkedinUrl: string | null;
  websiteUrl: string | null;
  isPublic: boolean;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class LearnerProfileRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findActiveById(
    id: string,
    db: DbClient = this.prisma,
  ): Promise<LearnerProfileSelfRecord | null> {
    return db.learnerProfile.findFirst({
      where: { id, deletedAt: null },
      select: LEARNER_PROFILE_SELF_SELECT,
    });
  }

  async findActiveByEmail(
    normalizedEmail: string,
    db: DbClient = this.prisma,
  ): Promise<LearnerProfileSelfRecord | null> {
    return db.learnerProfile.findFirst({
      where: { email: normalizedEmail, deletedAt: null },
      select: LEARNER_PROFILE_SELF_SELECT,
    });
  }

  async findActiveByUsername(
    normalizedUsername: string,
    db: DbClient = this.prisma,
  ): Promise<{ id: string } | null> {
    return db.learnerProfile.findFirst({
      where: { username: normalizedUsername, deletedAt: null },
      select: { id: true },
    });
  }

  async findActivePublicByUsernameForLookup(
    normalizedUsername: string,
    db: DbClient = this.prisma,
  ): Promise<LearnerProfilePublicLookupRecord | null> {
    return db.learnerProfile.findFirst({
      where: {
        username: normalizedUsername,
        isPublic: true,
        deletedAt: null,
      },
      select: LEARNER_PROFILE_PUBLIC_LOOKUP_SELECT,
    });
  }

  async createFreshProfile(
    input: {
      email: string;
      displayName: string;
      emailVerifiedAt: Date;
    },
    db: DbClient = this.prisma,
  ): Promise<LearnerProfileSelfRecord> {
    return db.learnerProfile.create({
      data: {
        id: generatePrefixedId("lrn"),
        email: input.email,
        displayName: input.displayName,
        isPublic: true,
        emailVerifiedAt: input.emailVerifiedAt,
      },
      select: LEARNER_PROFILE_SELF_SELECT,
    });
  }

  async updateActiveProfile(
    id: string,
    data: {
      username?: string | null;
      displayName?: string;
      headline?: string | null;
      bio?: string | null;
      avatarUrl?: string | null;
      linkedinUrl?: string | null;
      websiteUrl?: string | null;
      learnerDid?: string | null;
      isPublic?: boolean;
    },
    db: DbClient = this.prisma,
  ): Promise<LearnerProfileSelfRecord> {
    return db.learnerProfile.update({
      where: { id },
      data,
      select: LEARNER_PROFILE_SELF_SELECT,
    });
  }

  async softDeleteAndScrub(id: string, now: Date, db: DbClient = this.prisma): Promise<void> {
    await db.learnerProfile.update({
      where: { id },
      data: {
        deletedAt: now,
        isPublic: false,
        username: null,
        headline: null,
        bio: null,
        avatarUrl: null,
        linkedinUrl: null,
        websiteUrl: null,
        learnerDid: null,
      },
      select: { id: true },
    });
  }
}
