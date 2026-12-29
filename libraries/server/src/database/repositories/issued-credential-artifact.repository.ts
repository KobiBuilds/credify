import { Injectable } from "@nestjs/common";
import {
  generatePrefixedId,
  type ArtifactKind as HelperArtifactKind,
  type CredentialVisibility as HelperCredentialVisibility,
  type IssuedCredentialArtifactDto,
} from "@credify/helpers";
import {
  Prisma,
  type ArtifactKind,
  type CredentialVisibility,
} from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const ISSUED_CREDENTIAL_ARTIFACT_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  credentialId: true,
  designTemplateId: true,
  kind: true,
  label: true,
  locale: true,
  sortOrder: true,
  visibility: true,
  pdfStorageKey: true,
  pngStorageKey: true,
  svgStorageKey: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface IssuedCredentialArtifactRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  designTemplateId: string | null;
  kind: ArtifactKind;
  label: string;
  locale: string | null;
  sortOrder: number;
  visibility: CredentialVisibility;
  pdfStorageKey: string | null;
  pngStorageKey: string | null;
  svgStorageKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toIssuedCredentialArtifactDto(
  row: IssuedCredentialArtifactRecord,
): IssuedCredentialArtifactDto {
  return {
    id: row.id,
    kind: row.kind as HelperArtifactKind,
    label: row.label,
    locale: row.locale,
    sortOrder: row.sortOrder,
    visibility: row.visibility as HelperCredentialVisibility,
    hasPdf: row.pdfStorageKey !== null,
    hasPng: row.pngStorageKey !== null,
    hasSvg: row.svgStorageKey !== null,
    createdAt: row.createdAt.toISOString(),
  };
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class IssuedCredentialArtifactRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    input: {
      id?: string;
      organizationId: string;
      workspaceId: string;
      credentialId: string;
      designTemplateId?: string | null;
      kind: ArtifactKind;
      label: string;
      locale?: string | null;
      sortOrder?: number;
      visibility?: CredentialVisibility;
      pdfStorageKey?: string | null;
      pngStorageKey?: string | null;
      svgStorageKey?: string | null;
      designSnapshotJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
    },
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialArtifactRecord> {
    return db.issuedCredentialArtifact.create({
      data: {
        id: input.id ?? generatePrefixedId("art"),
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        credentialId: input.credentialId,
        designTemplateId: input.designTemplateId ?? null,
        kind: input.kind,
        label: input.label,
        locale: input.locale ?? null,
        sortOrder: input.sortOrder ?? 0,
        visibility: input.visibility ?? "PUBLIC",
        pdfStorageKey: input.pdfStorageKey ?? null,
        pngStorageKey: input.pngStorageKey ?? null,
        svgStorageKey: input.svgStorageKey ?? null,
        ...(input.designSnapshotJson !== undefined
          ? { designSnapshotJson: input.designSnapshotJson }
          : {}),
      },
      select: ISSUED_CREDENTIAL_ARTIFACT_SELECT,
    });
  }

  async listByCredentialId(
    organizationId: string,
    credentialId: string,
    options?: { workspaceId?: string; excludeOwnerOnly?: boolean },
    db: DbClient = this.prisma,
  ): Promise<IssuedCredentialArtifactRecord[]> {
    return db.issuedCredentialArtifact.findMany({
      where: {
        organizationId,
        credentialId,
        ...(options?.workspaceId ? { workspaceId: options.workspaceId } : {}),
        ...(options?.excludeOwnerOnly ? { visibility: { not: "OWNER_OTP_ONLY" } } : {}),
      },
      select: ISSUED_CREDENTIAL_ARTIFACT_SELECT,
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });
  }

  async listByCredentialIds(
    organizationId: string,
    credentialIds: string[],
    options?: { workspaceId?: string; excludeOwnerOnly?: boolean },
    db: DbClient = this.prisma,
  ): Promise<Map<string, IssuedCredentialArtifactRecord[]>> {
    const grouped = new Map<string, IssuedCredentialArtifactRecord[]>();
    if (credentialIds.length === 0) {
      return grouped;
    }

    const rows = await db.issuedCredentialArtifact.findMany({
      where: {
        organizationId,
        credentialId: { in: credentialIds },
        ...(options?.workspaceId ? { workspaceId: options.workspaceId } : {}),
        ...(options?.excludeOwnerOnly ? { visibility: { not: "OWNER_OTP_ONLY" } } : {}),
      },
      select: ISSUED_CREDENTIAL_ARTIFACT_SELECT,
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });

    for (const row of rows) {
      const list = grouped.get(row.credentialId) ?? [];
      list.push(row);
      grouped.set(row.credentialId, list);
    }
    return grouped;
  }

  async collectStorageKeysByCredentialIds(
    organizationId: string,
    credentialIds: string[],
    db: DbClient = this.prisma,
  ): Promise<string[]> {
    if (credentialIds.length === 0) {
      return [];
    }
    const rows = await db.issuedCredentialArtifact.findMany({
      where: {
        organizationId,
        credentialId: { in: credentialIds },
      },
      select: {
        pdfStorageKey: true,
        pngStorageKey: true,
        svgStorageKey: true,
      },
    });
    const keys: string[] = [];
    for (const row of rows) {
      if (row.pdfStorageKey) keys.push(row.pdfStorageKey);
      if (row.pngStorageKey) keys.push(row.pngStorageKey);
      if (row.svgStorageKey) keys.push(row.svgStorageKey);
    }
    return keys;
  }

  async collectAndClearStorageKeysByCredentialIds(
    organizationId: string,
    credentialIds: string[],
    db: DbClient = this.prisma,
  ): Promise<string[]> {
    if (credentialIds.length === 0) {
      return [];
    }
    const keys = await this.collectStorageKeysByCredentialIds(organizationId, credentialIds, db);
    await db.issuedCredentialArtifact.updateMany({
      where: {
        organizationId,
        credentialId: { in: credentialIds },
      },
      data: {
        pdfStorageKey: null,
        pngStorageKey: null,
        svgStorageKey: null,
      },
    });
    return keys;
  }

  async listDesignSnapshotsByOrganizationId(
    organizationId: string,
    db: DbClient = this.prisma,
  ): Promise<Array<{ designSnapshotJson: Prisma.JsonValue }>> {
    return db.issuedCredentialArtifact.findMany({
      where: {
        organizationId,
        designSnapshotJson: { not: Prisma.DbNull },
      },
      select: {
        designSnapshotJson: true,
      },
    });
  }
}
