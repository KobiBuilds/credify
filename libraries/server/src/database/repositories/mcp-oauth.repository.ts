import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { ApiKeyMode, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

export const MCP_OAUTH_CLIENT_PUBLIC_SELECT = {
  id: true,
  clientId: true,
  clientName: true,
  clientUri: true,
  logoUri: true,
  redirectUris: true,
  grantTypes: true,
  responseTypes: true,
  tokenEndpointAuthMethod: true,
  scope: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.McpOAuthClientSelect;

export const MCP_OAUTH_CLIENT_AUTH_SELECT = {
  ...MCP_OAUTH_CLIENT_PUBLIC_SELECT,
  clientSecretHash: true,
} as const satisfies Prisma.McpOAuthClientSelect;

export const MCP_OAUTH_CODE_EXCHANGE_SELECT = {
  id: true,
  clientId: true,
  userId: true,
  organizationId: true,
  workspaceId: true,
  mode: true,
  scopes: true,
  redirectUri: true,
  codeChallenge: true,
  codeChallengeMethod: true,
  resource: true,
  tokenFamilyId: true,
  expiresAt: true,
  usedAt: true,
  createdAt: true,
} as const satisfies Prisma.McpOAuthAuthorizationCodeSelect;

export const MCP_OAUTH_TOKEN_AUTH_SELECT = {
  id: true,
  familyId: true,
  clientId: true,
  userId: true,
  organizationId: true,
  workspaceId: true,
  mode: true,
  scopes: true,
  accessTokenPrefix: true,
  accessExpiresAt: true,
  refreshExpiresAt: true,
  lastUsedAt: true,
  revokedAt: true,
  replacedByTokenId: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.McpOAuthTokenSelect;

export const MCP_OAUTH_GRANT_ISSUER_SELECT = {
  id: true,
  familyId: true,
  clientId: true,
  organizationId: true,
  workspaceId: true,
  userId: true,
  mode: true,
  scopes: true,
  accessTokenPrefix: true,
  lastUsedAt: true,
  accessExpiresAt: true,
  refreshExpiresAt: true,
  createdAt: true,
  client: {
    select: {
      clientName: true,
      clientUri: true,
    },
  },
  user: {
    select: {
      email: true,
    },
  },
} as const satisfies Prisma.McpOAuthTokenSelect;

export type McpOAuthClientPublicRecord = Prisma.McpOAuthClientGetPayload<{
  select: typeof MCP_OAUTH_CLIENT_PUBLIC_SELECT;
}>;

export type McpOAuthClientAuthRecord = Prisma.McpOAuthClientGetPayload<{
  select: typeof MCP_OAUTH_CLIENT_AUTH_SELECT;
}>;

export type McpOAuthCodeExchangeRecord = Prisma.McpOAuthAuthorizationCodeGetPayload<{
  select: typeof MCP_OAUTH_CODE_EXCHANGE_SELECT;
}>;

export type McpOAuthTokenAuthRecord = Prisma.McpOAuthTokenGetPayload<{
  select: typeof MCP_OAUTH_TOKEN_AUTH_SELECT;
}>;

export type McpOAuthGrantIssuerRecord = Prisma.McpOAuthTokenGetPayload<{
  select: typeof MCP_OAUTH_GRANT_ISSUER_SELECT;
}>;

@Injectable()
export class McpOAuthRepository {
  constructor(private readonly prisma: PrismaService) {}

  async createClient(
    data: {
      clientId: string;
      clientSecretHash: string | null;
      clientName: string;
      clientUri: string | null;
      logoUri: string | null;
      redirectUris: string[];
      grantTypes: string[];
      responseTypes: string[];
      tokenEndpointAuthMethod: string;
      scope: string | null;
      registrationIpHash: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<McpOAuthClientPublicRecord> {
    return db.mcpOAuthClient.create({
      data: {
        id: generatePrefixedId("moc"),
        ...data,
      },
      select: MCP_OAUTH_CLIENT_PUBLIC_SELECT,
    });
  }

  async findActiveClientPublicByClientId(
    clientId: string,
    db: DbClient = this.prisma,
  ): Promise<McpOAuthClientPublicRecord | null> {
    return db.mcpOAuthClient.findFirst({
      where: { clientId, revokedAt: null },
      select: MCP_OAUTH_CLIENT_PUBLIC_SELECT,
    });
  }

  async findActiveClientForAuthByClientId(
    clientId: string,
    db: DbClient = this.prisma,
  ): Promise<McpOAuthClientAuthRecord | null> {
    return db.mcpOAuthClient.findFirst({
      where: { clientId, revokedAt: null },
      select: MCP_OAUTH_CLIENT_AUTH_SELECT,
    });
  }

  async createAuthorizationCode(
    data: {
      codeHash: string;
      clientId: string;
      userId: string;
      organizationId: string;
      workspaceId: string;
      mode: ApiKeyMode;
      scopes: string[];
      redirectUri: string;
      codeChallenge: string;
      codeChallengeMethod: string;
      resource: string | null;
      expiresAt: Date;
    },
    db: DbClient = this.prisma,
  ): Promise<{ id: string }> {
    return db.mcpOAuthAuthorizationCode.create({
      data: {
        id: generatePrefixedId("moa"),
        ...data,
      },
      select: { id: true },
    });
  }

  async findAuthorizationCodeByHash(
    codeHash: string,
    db: DbClient = this.prisma,
  ): Promise<McpOAuthCodeExchangeRecord | null> {
    return db.mcpOAuthAuthorizationCode.findUnique({
      where: { codeHash },
      select: MCP_OAUTH_CODE_EXCHANGE_SELECT,
    });
  }

  async claimAuthorizationCode(
    id: string,
    now: Date,
    tokenFamilyId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.mcpOAuthAuthorizationCode.updateMany({
      where: {
        id,
        usedAt: null,
        expiresAt: { gt: now },
      },
      data: {
        usedAt: now,
        tokenFamilyId,
      },
    });
    return res.count;
  }

  async createToken(
    data: {
      id?: string;
      familyId: string;
      clientId: string;
      userId: string;
      organizationId: string;
      workspaceId: string;
      mode: ApiKeyMode;
      scopes: string[];
      accessTokenPrefix: string;
      accessTokenHash: string;
      refreshTokenHash: string;
      accessExpiresAt: Date;
      refreshExpiresAt: Date;
    },
    db: DbClient = this.prisma,
  ): Promise<McpOAuthTokenAuthRecord> {
    return db.mcpOAuthToken.create({
      data: {
        ...data,
        id: data.id ?? generatePrefixedId("mot"),
      },
      select: MCP_OAUTH_TOKEN_AUTH_SELECT,
    });
  }

  async findTokenByAccessHash(
    accessTokenHash: string,
    db: DbClient = this.prisma,
  ): Promise<McpOAuthTokenAuthRecord | null> {
    return db.mcpOAuthToken.findUnique({
      where: { accessTokenHash },
      select: MCP_OAUTH_TOKEN_AUTH_SELECT,
    });
  }

  async findTokenByRefreshHash(
    refreshTokenHash: string,
    db: DbClient = this.prisma,
  ): Promise<McpOAuthTokenAuthRecord | null> {
    return db.mcpOAuthToken.findUnique({
      where: { refreshTokenHash },
      select: MCP_OAUTH_TOKEN_AUTH_SELECT,
    });
  }

  async markTokenReplaced(
    tokenId: string,
    replacedByTokenId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.mcpOAuthToken.updateMany({
      where: {
        id: tokenId,
        revokedAt: null,
        replacedByTokenId: null,
      },
      data: {
        replacedByTokenId,
      },
    });
    return res.count;
  }

  async touchTokenLastUsed(tokenId: string, db: DbClient = this.prisma): Promise<void> {
    await db.mcpOAuthToken.updateMany({
      where: { id: tokenId },
      data: { lastUsedAt: new Date() },
    });
  }

  async revokeFamily(familyId: string, db: DbClient = this.prisma): Promise<number> {
    const res = await db.mcpOAuthToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return res.count;
  }

  async revokeFamilyInWorkspace(
    organizationId: string,
    workspaceId: string,
    familyId: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.mcpOAuthToken.updateMany({
      where: {
        organizationId,
        workspaceId,
        familyId,
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });
    return res.count;
  }

  async listActiveHeadGrantsInWorkspace(
    organizationId: string,
    workspaceId: string,
    now = new Date(),
    db: DbClient = this.prisma,
  ): Promise<McpOAuthGrantIssuerRecord[]> {
    return db.mcpOAuthToken.findMany({
      where: {
        organizationId,
        workspaceId,
        revokedAt: null,
        replacedByTokenId: null,
        refreshExpiresAt: { gt: now },
        client: { revokedAt: null },
      },
      orderBy: { createdAt: "desc" },
      select: MCP_OAUTH_GRANT_ISSUER_SELECT,
    });
  }
}
