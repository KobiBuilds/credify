import { Injectable } from "@nestjs/common";
import type { OrgKeyOrigin, OrgKeyStatus, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const ORGANIZATION_KEY_PUBLIC_SELECT = {
  id: true,
  organizationId: true,
  keyFragment: true,
  algorithm: true,
  origin: true,
  status: true,
  publicKeyMultibase: true,
  publicKeyJwkJson: true,
  fingerprint: true,
  rotatedAt: true,
  revokedAt: true,
  revocationReason: true,
  createdAt: true,
  updatedAt: true,
} as const;

const ORGANIZATION_KEY_SIGNING_SELECT = {
  id: true,
  organizationId: true,
  keyFragment: true,
  algorithm: true,
  status: true,
  publicKeyMultibase: true,
  encryptedPrivateKey: true,
} as const;

export interface OrganizationKeyPublicRecord {
  id: string;
  organizationId: string;
  keyFragment: string;
  algorithm: string;
  origin: OrgKeyOrigin;
  status: OrgKeyStatus;
  publicKeyMultibase: string;
  publicKeyJwkJson: Prisma.JsonValue;
  fingerprint: string;
  rotatedAt: Date | null;
  revokedAt: Date | null;
  revocationReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrganizationKeySigningRecord {
  id: string;
  organizationId: string;
  keyFragment: string;
  algorithm: string;
  status: OrgKeyStatus;
  publicKeyMultibase: string;
  encryptedPrivateKey: string;
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class OrganizationKeyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listByOrganization(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<OrganizationKeyPublicRecord[]> {
    return db.organizationKey.findMany({
      where: { organizationId, deletedAt: null },
      select: ORGANIZATION_KEY_PUBLIC_SELECT,
      orderBy: { createdAt: "asc" },
    });
  }

  async findPublicByIdInOrg(
    organizationId: string,
    keyId: string,
    db: DbClient = this.prisma,
  ): Promise<OrganizationKeyPublicRecord | null> {
    return db.organizationKey.findFirst({
      where: { id: keyId, organizationId, deletedAt: null },
      select: ORGANIZATION_KEY_PUBLIC_SELECT,
    });
  }

  async findActivePublicByOrg(
    organizationId: string,
    db: DbClient = this.prisma,
    algorithm = "Ed25519",
  ): Promise<OrganizationKeyPublicRecord | null> {
    return db.organizationKey.findFirst({
      where: { organizationId, algorithm, status: "ACTIVE", deletedAt: null },
      select: ORGANIZATION_KEY_PUBLIC_SELECT,
    });
  }

  /**
   * Internal signing projection containing encryptedPrivateKey.
   * Consumed strictly inside SigningKeyService — never returned to controllers or HTTP DTOs.
   */
  async findActiveSigningKey(
    organizationId: string,
    db: DbClient = this.prisma,
    algorithm = "Ed25519",
  ): Promise<OrganizationKeySigningRecord | null> {
    return db.organizationKey.findFirst({
      where: { organizationId, algorithm, status: "ACTIVE", deletedAt: null },
      select: ORGANIZATION_KEY_SIGNING_SELECT,
    });
  }

  async findByFragmentInOrg(
    organizationId: string,
    keyFragment: string,
    db: DbClient = this.prisma,
  ): Promise<{ id: string } | null> {
    return db.organizationKey.findFirst({
      where: { organizationId, keyFragment },
      select: { id: true },
    });
  }

  async findByFingerprintInOrg(
    organizationId: string,
    fingerprint: string,
    db: DbClient = this.prisma,
  ): Promise<{ id: string } | null> {
    return db.organizationKey.findFirst({
      where: { organizationId, fingerprint, deletedAt: null },
      select: { id: true },
    });
  }

  async create(
    data: {
      id: string;
      organizationId: string;
      keyFragment: string;
      algorithm: string;
      origin: OrgKeyOrigin;
      status: OrgKeyStatus;
      publicKeyMultibase: string;
      publicKeyJwkJson: Prisma.InputJsonValue;
      encryptedPrivateKey: string;
      fingerprint: string;
    },
    db: DbClient = this.prisma,
  ): Promise<OrganizationKeyPublicRecord> {
    return db.organizationKey.create({
      data,
      select: ORGANIZATION_KEY_PUBLIC_SELECT,
    });
  }

  async retireActiveKeys(
    organizationId: string,
    rotatedAt: Date,
    db: DbClient = this.prisma,
    algorithm = "Ed25519",
  ): Promise<number> {
    const res = await db.organizationKey.updateMany({
      where: { organizationId, algorithm, status: "ACTIVE", deletedAt: null },
      data: { status: "RETIRED", rotatedAt },
    });
    return res.count;
  }

  async markRevoked(
    keyId: string,
    revokedAt: Date,
    revocationReason: string,
    db: DbClient = this.prisma,
  ): Promise<OrganizationKeyPublicRecord> {
    return db.organizationKey.update({
      where: { id: keyId },
      data: {
        status: "REVOKED",
        revokedAt,
        revocationReason,
      },
      select: ORGANIZATION_KEY_PUBLIC_SELECT,
    });
  }
}
