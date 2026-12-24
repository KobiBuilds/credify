import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

export const OBV3_OAUTH_CLIENT_PUBLIC_SELECT = {
  id: true,
  clientId: true,
  clientName: true,
  clientUri: true,
  logoUri: true,
  tosUri: true,
  policyUri: true,
  softwareId: true,
  softwareVersion: true,
  contacts: true,
  redirectUris: true,
  grantTypes: true,
  responseTypes: true,
  tokenEndpointAuthMethod: true,
  scope: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const OBV3_OAUTH_CLIENT_AUTH_SELECT = {
  ...OBV3_OAUTH_CLIENT_PUBLIC_SELECT,
  clientSecretHash: true,
} as const;

export const OBV3_OAUTH_AUTH_CODE_SELECT = {
  id: true,
  codeHash: true,
  clientId: true,
  learnerProfileId: true,
  scopes: true,
  redirectUri: true,
  codeChallenge: true,
  codeChallengeMethod: true,
  state: true,
  tokenFamilyId: true,
  expiresAt: true,
  usedAt: true,
  createdAt: true,
} as const;

export const OBV3_OAUTH_TOKEN_SELECT = {
  id: true,
  familyId: true,
  clientId: true,
  learnerProfileId: true,
  scopes: true,
  accessTokenPrefix: true,
  accessExpiresAt: true,
  refreshExpiresAt: true,
  lastUsedAt: true,
  revokedAt: true,
  replacedByTokenId: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const OBV3_OAUTH_TOKEN_WITH_CLIENT_SELECT = {
  ...OBV3_OAUTH_TOKEN_SELECT,
  client: {
    select: {
      clientId: true,
      clientName: true,
      clientUri: true,
      logoUri: true,
    },
  },
} as const;

const OBV3_OAUTH_TOKEN_AUTH_SELECT = {
  ...OBV3_OAUTH_TOKEN_SELECT,
  client: {
    select: {
      clientId: true,
      revokedAt: true,
    },
  },
  learnerProfile: {
    select: {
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
      deletedAt: true,
    },
  },
} as const;

export interface Obv3OAuthClientPublicRecord {
  id: string;
  clientId: string;
  clientName: string;
  clientUri: string;
  logoUri: string | null;
  tosUri: string | null;
  policyUri: string | null;
  softwareId: string | null;
  softwareVersion: string | null;
  contacts: string[];
  redirectUris: string[];
  grantTypes: string[];
  responseTypes: string[];
  tokenEndpointAuthMethod: string;
  scope: string | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Obv3OAuthClientAuthRecord extends Obv3OAuthClientPublicRecord {
  clientSecretHash: string | null;
}

export interface Obv3OAuthAuthorizationCodeRecord {
  id: string;
  codeHash: string;
  clientId: string;
  learnerProfileId: string;
  scopes: string[];
  redirectUri: string;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  state: string | null;
  tokenFamilyId: string | null;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

export interface Obv3OAuthTokenRecord {
  id: string;
  familyId: string;
  clientId: string;
  learnerProfileId: string;
  scopes: string[];
  accessTokenPrefix: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  replacedByTokenId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Obv3OAuthTokenWithClientRecord extends Obv3OAuthTokenRecord {
  client: {
    clientId: string;
    clientName: string;
    clientUri: string;
    logoUri: string | null;
  };
}

export interface Obv3OAuthTokenAuthRecord extends Obv3OAuthTokenRecord {
  client: {
    clientId: string;
    revokedAt: Date | null;
  };
  learnerProfile: {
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
    deletedAt: Date | null;
  };
}

@Injectable()
export class Obv3OAuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  async createClient(
    data: {
      clientId: string;
      clientSecretHash: string | null;
      clientName: string;
      clientUri: string;
      logoUri: string | null;
      tosUri: string | null;
      policyUri: string | null;
      softwareId: string | null;
      softwareVersion: string | null;
      contacts: string[];
      redirectUris: string[];
      grantTypes: string[];
      responseTypes: string[];
      tokenEndpointAuthMethod: string;
      scope: string | null;
      registrationIpHash: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<Obv3OAuthClientPublicRecord> {
    return db.obv3OAuthClient.create({
      data: {
        id: generatePrefixedId("ooc"),
        ...data,
      },
      select: OBV3_OAUTH_CLIENT_PUBLIC_SELECT,
    });
  }

  async findActiveClientPublicByClientId(
    clientId: string,
    db: DbClient = this.prisma,
  ): Promise<Obv3OAuthClientPublicRecord | null> {
    return db.obv3OAuthClient.findFirst({
      where: { clientId, revokedAt: null },
      select: OBV3_OAUTH_CLIENT_PUBLIC_SELECT,
    });
  }

  /**
   * Internal authentication projection including `clientSecretHash`.
   * Strictly for Obv3OAuthService token/revocation client authentication.
   */
  async findActiveClientForAuthByClientId(
    clientId: string,
    db: DbClient = this.prisma,
  ): Promise<Obv3OAuthClientAuthRecord | null> {
    return db.obv3OAuthClient.findFirst({
      where: { clientId, revokedAt: null },
      select: OBV3_OAUTH_CLIENT_AUTH_SELECT,
    });
  }

  async createAuthorizationCode(
    data: {
      codeHash: string;
      clientId: string;
      learnerProfileId: string;
      scopes: string[];
      redirectUri: string;
      codeChallenge: string | null;
      codeChallengeMethod: string | null;
      state: string | null;
      expiresAt: Date;
    },
    db: DbClient = this.prisma,
  ): Promise<Obv3OAuthAuthorizationCodeRecord> {
    return db.obv3OAuthAuthorizationCode.create({
      data: {
        id: generatePrefixedId("ooa"),
        ...data,
      },
      select: OBV3_OAUTH_AUTH_CODE_SELECT,
    });
  }

  async findAuthorizationCodeByHash(
    codeHash: string,
    db: DbClient = this.prisma,
  ): Promise<Obv3OAuthAuthorizationCodeRecord | null> {
    return db.obv3OAuthAuthorizationCode.findUnique({
      where: { codeHash },
      select: OBV3_OAUTH_AUTH_CODE_SELECT,
    });
  }

  async consumeAuthorizationCodeAtomically(
    id: string,
    usedAt: Date,
    tokenFamilyId: string,
    db: DbClient = this.prisma,
  ): Promise<boolean> {
    const res = await db.obv3OAuthAuthorizationCode.updateMany({
      where: { id, usedAt: null },
      data: { usedAt, tokenFamilyId },
    });
    return res.count === 1;
  }

  async createToken(
    data: {
      id?: string;
      familyId: string;
      clientId: string;
      learnerProfileId: string;
      scopes: string[];
      accessTokenPrefix: string;
      accessTokenHash: string;
      refreshTokenHash: string;
      accessExpiresAt: Date;
      refreshExpiresAt: Date;
    },
    db: DbClient = this.prisma,
  ): Promise<Obv3OAuthTokenRecord> {
    return db.obv3OAuthToken.create({
      data: {
        ...data,
        id: data.id ?? generatePrefixedId("oot"),
      },
      select: OBV3_OAUTH_TOKEN_SELECT,
    });
  }

  async findTokenByAccessHash(
    accessTokenHash: string,
    db: DbClient = this.prisma,
  ): Promise<Obv3OAuthTokenAuthRecord | null> {
    return db.obv3OAuthToken.findUnique({
      where: { accessTokenHash },
      select: OBV3_OAUTH_TOKEN_AUTH_SELECT,
    });
  }

  async findTokenByRefreshHash(
    refreshTokenHash: string,
    db: DbClient = this.prisma,
  ): Promise<Obv3OAuthTokenAuthRecord | null> {
    return db.obv3OAuthToken.findUnique({
      where: { refreshTokenHash },
      select: OBV3_OAUTH_TOKEN_AUTH_SELECT,
    });
  }

  async markTokenReplacedAtomically(
    id: string,
    replacedByTokenId: string,
    now: Date,
    db: DbClient = this.prisma,
  ): Promise<boolean> {
    const res = await db.obv3OAuthToken.updateMany({
      where: { id, revokedAt: null, replacedByTokenId: null },
      data: { replacedByTokenId, lastUsedAt: now },
    });
    return res.count === 1;
  }

  async touchTokenLastUsed(id: string, now: Date, db: DbClient = this.prisma): Promise<void> {
    await db.obv3OAuthToken.update({
      where: { id },
      data: { lastUsedAt: now },
      select: { id: true },
    });
  }

  async revokeTokenFamily(
    familyId: string,
    now: Date,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.obv3OAuthToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: now },
    });
    return res.count;
  }

  async revokeTokenFamilyForLearner(
    learnerProfileId: string,
    familyId: string,
    now: Date,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.obv3OAuthToken.updateMany({
      where: { learnerProfileId, familyId, revokedAt: null },
      data: { revokedAt: now },
    });
    return res.count;
  }

  async revokeAllForLearner(
    learnerProfileId: string,
    now: Date,
    db: DbClient = this.prisma,
  ): Promise<void> {
    await db.obv3OAuthToken.updateMany({
      where: { learnerProfileId, revokedAt: null },
      data: { revokedAt: now },
    });
    await db.obv3OAuthAuthorizationCode.updateMany({
      where: { learnerProfileId, usedAt: null },
      data: { usedAt: now },
    });
  }

  async listActiveGrantsForLearner(
    learnerProfileId: string,
    now: Date,
    db: DbClient = this.prisma,
  ): Promise<Obv3OAuthTokenWithClientRecord[]> {
    return db.obv3OAuthToken.findMany({
      where: {
        learnerProfileId,
        revokedAt: null,
        replacedByTokenId: null,
        refreshExpiresAt: { gt: now },
      },
      select: OBV3_OAUTH_TOKEN_WITH_CLIENT_SELECT,
      orderBy: { createdAt: "desc" },
    });
  }
}
