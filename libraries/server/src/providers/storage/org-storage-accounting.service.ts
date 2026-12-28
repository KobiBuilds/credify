import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import type { StorageObjectCategory } from "@credify/helpers";
import type { Prisma } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import {
  BILLING_STORAGE_QUOTA_PORT,
  type BillingStorageQuotaPort,
} from "../../domains/billing/billing.tokens.js";
import { StorageService } from "./storage.service.js";
import { canonicalizeStorageKey } from "./storage-validation.util.js";
import type { StorageObjectMetadata, StorageUploadInput } from "./storage-provider.interface.js";

export interface OrgStorageUploadInput extends StorageUploadInput {
  organizationId: string;
  category: StorageObjectCategory;
  /**
   * When true (default), enforces `storageMb` quota before writing bytes to object storage.
   * System background artifacts that must complete for already-reserved credentials may set false
   * while still accurately tracking bytes in `StorageObjectStat` and `Organization.storageUsedBytes`.
   */
  enforceQuota?: boolean;
  /** Optional key that will be replaced/deleted alongside this upload so net delta is checked fairly. */
  replacingKey?: string | null;
}

@Injectable()
export class OrgStorageAccountingService {
  private readonly logger = new Logger(OrgStorageAccountingService.name);

  constructor(
    private readonly storageService: StorageService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional()
    @Inject(BILLING_STORAGE_QUOTA_PORT)
    private readonly billingStorageQuotaPort?: BillingStorageQuotaPort,
  ) {}

  async uploadForOrg(input: OrgStorageUploadInput): Promise<StorageObjectMetadata> {
    const normalizedKey = canonicalizeStorageKey(input.key);
    const bodySize = Buffer.byteLength(input.body);
    const enforceQuota = input.enforceQuota !== false;

    let priorBytes = 0;
    if (this.hasStorageStatModel()) {
      const keysToCheck = [normalizedKey];
      if (input.replacingKey) {
        try {
          const normalizedReplace = canonicalizeStorageKey(input.replacingKey);
          if (normalizedReplace !== normalizedKey) {
            keysToCheck.push(normalizedReplace);
          }
        } catch {
          // Ignore invalid replacingKey format
        }
      }
      const existingRows = await this.prisma!.storageObjectStat.findMany({
        where: {
          storageKey: { in: keysToCheck },
          organizationId: input.organizationId,
        },
        select: { storageKey: true, sizeBytes: true },
      });
      for (const row of existingRows) {
        priorBytes += Number(row.sizeBytes);
      }
    }

    const netAdditionalBytes = Math.max(0, bodySize - priorBytes);
    if (enforceQuota && netAdditionalBytes > 0 && this.billingStorageQuotaPort) {
      await this.billingStorageQuotaPort.assertStorageQuota(
        input.organizationId,
        netAdditionalBytes,
      );
    }

    const meta = await this.storageService.upload({
      key: normalizedKey,
      body: input.body,
      contentType: input.contentType,
      cacheControl: input.cacheControl,
    });

    await this.recordUploadedStat(
      input.organizationId,
      normalizedKey,
      meta.sizeBytes,
      input.category,
    );
    return meta;
  }

  async recordBatchUploadsForOrg(
    organizationId: string,
    entries: ReadonlyArray<{
      key: string;
      sizeBytes: number;
      category: StorageObjectCategory;
    }>,
  ): Promise<void> {
    if (!this.hasStorageStatModel() || entries.length === 0) {
      return;
    }

    const deduped = new Map<string, { sizeBytes: bigint; category: StorageObjectCategory }>();
    for (const entry of entries) {
      const normalizedKey = canonicalizeStorageKey(entry.key);
      deduped.set(normalizedKey, {
        sizeBytes: BigInt(Math.max(0, Math.trunc(entry.sizeBytes))),
        category: entry.category,
      });
    }
    const keys = Array.from(deduped.keys());
    if (keys.length === 0) {
      return;
    }

    try {
      await this.runStorageStatTransaction(async (tx) => {
        const orgExists = await tx.organization.findFirst({
          where: { id: organizationId, deletedAt: null },
          select: { id: true },
        });
        if (!orgExists) {
          return;
        }

        const existingRows = await tx.storageObjectStat.findMany({
          where: { storageKey: { in: keys } },
          select: { storageKey: true, organizationId: true, sizeBytes: true },
        });
        const existingByKey = new Map(existingRows.map((row) => [row.storageKey, row]));

        const priorOwnerDecrements = new Map<string, bigint>();
        let orgDelta = 0n;

        for (const [storageKey, next] of deduped.entries()) {
          const existing = existingByKey.get(storageKey);
          await tx.storageObjectStat.upsert({
            where: { storageKey },
            create: {
              storageKey,
              organizationId,
              sizeBytes: next.sizeBytes,
              category: next.category,
            },
            update: {
              organizationId,
              sizeBytes: next.sizeBytes,
              category: next.category,
            },
            select: { storageKey: true },
          });

          if (existing && existing.organizationId !== organizationId && existing.sizeBytes > 0n) {
            priorOwnerDecrements.set(
              existing.organizationId,
              (priorOwnerDecrements.get(existing.organizationId) ?? 0n) + existing.sizeBytes,
            );
          }

          const oldSize =
            existing && existing.organizationId === organizationId ? existing.sizeBytes : 0n;
          orgDelta += next.sizeBytes - oldSize;
        }

        for (const [priorOrgId, decrementBytes] of priorOwnerDecrements.entries()) {
          const priorOrgExists = await tx.organization.findFirst({
            where: { id: priorOrgId, deletedAt: null },
            select: { id: true },
          });
          if (priorOrgExists && decrementBytes > 0n) {
            const updatedPrior = await tx.organization.update({
              where: { id: priorOrgId },
              data: { storageUsedBytes: { decrement: decrementBytes } },
              select: { storageUsedBytes: true },
            });
            if (updatedPrior.storageUsedBytes < 0n) {
              await tx.organization.update({
                where: { id: priorOrgId },
                data: { storageUsedBytes: 0n },
                select: { id: true },
              });
            }
          }
        }

        if (orgDelta !== 0n) {
          const updated = await tx.organization.update({
            where: { id: organizationId },
            data: {
              storageUsedBytes: orgDelta > 0n ? { increment: orgDelta } : { decrement: -orgDelta },
            },
            select: { storageUsedBytes: true },
          });
          if (updated.storageUsedBytes < 0n) {
            await tx.organization.update({
              where: { id: organizationId },
              data: { storageUsedBytes: 0n },
              select: { id: true },
            });
          }
        }
      });
    } catch (err) {
      this.logger.warn(
        `Failed to record batch storage stats (${keys.length} keys, org ${organizationId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async deleteForOrg(organizationId: string, key: string): Promise<void> {
    const normalizedKey = canonicalizeStorageKey(key);
    await this.storageService.delete(normalizedKey);
    await this.removeDeletedStat(organizationId, normalizedKey);
  }

  /**
   * Reconciles `Organization.storageUsedBytes` strictly from `StorageObjectStat` using
   * Prisma's typed `groupBy` API (zero raw SQL, Law #4), including resetting drifted
   * organizations with zero tracked objects back to `0n`.
   */
  async reconcileAllOrganizations(dryRun = false): Promise<number> {
    if (!this.hasStorageStatModel()) {
      return 0;
    }

    const grouped = await this.prisma!.storageObjectStat.groupBy({
      by: ["organizationId"],
      _sum: { sizeBytes: true },
    });

    const expectedByOrg = new Map<string, bigint>();
    for (const row of grouped) {
      expectedByOrg.set(row.organizationId, row._sum.sizeBytes ?? 0n);
    }

    const orgs = await this.prisma!.organization.findMany({
      where: { deletedAt: null },
      select: { id: true, storageUsedBytes: true },
    });

    let reconciledCount = 0;
    for (const org of orgs) {
      const expected = expectedByOrg.get(org.id) ?? 0n;
      if (org.storageUsedBytes !== expected) {
        reconciledCount += 1;
        if (!dryRun) {
          await this.prisma!.organization.update({
            where: { id: org.id },
            data: { storageUsedBytes: expected },
            select: { id: true },
          });
        }
      }
    }

    return reconciledCount;
  }

  private hasStorageStatModel(): boolean {
    return Boolean(
      this.prisma &&
      typeof this.prisma.$transaction === "function" &&
      this.prisma.storageObjectStat &&
      typeof this.prisma.storageObjectStat.findUnique === "function",
    );
  }

  private async recordUploadedStat(
    organizationId: string,
    storageKey: string,
    sizeBytes: number,
    category: StorageObjectCategory,
  ): Promise<void> {
    if (!this.hasStorageStatModel()) {
      return;
    }
    const nextSize = BigInt(Math.max(0, Math.trunc(sizeBytes)));

    try {
      await this.runStorageStatTransaction(async (tx) => {
        const orgExists = await tx.organization.findFirst({
          where: { id: organizationId, deletedAt: null },
          select: { id: true },
        });
        if (!orgExists) {
          return;
        }

        const existing = await tx.storageObjectStat.findUnique({
          where: { storageKey },
          select: { organizationId: true, sizeBytes: true },
        });

        await tx.storageObjectStat.upsert({
          where: { storageKey },
          create: {
            storageKey,
            organizationId,
            sizeBytes: nextSize,
            category,
          },
          update: {
            organizationId,
            sizeBytes: nextSize,
            category,
          },
          select: { storageKey: true },
        });

        // If a key ever changed owning org, atomically decrement the previous owner's byte counter
        if (existing && existing.organizationId !== organizationId && existing.sizeBytes > 0n) {
          const priorOrgExists = await tx.organization.findFirst({
            where: { id: existing.organizationId, deletedAt: null },
            select: { id: true },
          });
          if (priorOrgExists) {
            const updatedPrior = await tx.organization.update({
              where: { id: existing.organizationId },
              data: { storageUsedBytes: { decrement: existing.sizeBytes } },
              select: { storageUsedBytes: true },
            });
            if (updatedPrior.storageUsedBytes < 0n) {
              await tx.organization.update({
                where: { id: existing.organizationId },
                data: { storageUsedBytes: 0n },
                select: { id: true },
              });
            }
          }
        }

        const oldSize =
          existing && existing.organizationId === organizationId ? existing.sizeBytes : 0n;
        const delta = nextSize - oldSize;
        if (delta !== 0n) {
          const updated = await tx.organization.update({
            where: { id: organizationId },
            data: {
              storageUsedBytes: delta > 0n ? { increment: delta } : { decrement: -delta },
            },
            select: { storageUsedBytes: true },
          });
          if (updated.storageUsedBytes < 0n) {
            await tx.organization.update({
              where: { id: organizationId },
              data: { storageUsedBytes: 0n },
              select: { id: true },
            });
          }
        }
      });
    } catch (err) {
      this.logger.warn(
        `Failed to record storage stat for "${storageKey}" (org ${organizationId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async removeDeletedStat(organizationId: string, storageKey: string): Promise<void> {
    if (!this.hasStorageStatModel()) {
      return;
    }

    try {
      await this.runStorageStatTransaction(async (tx) => {
        const existing = await tx.storageObjectStat.findUnique({
          where: { storageKey },
          select: { organizationId: true, sizeBytes: true },
        });
        if (!existing) {
          return;
        }

        await tx.storageObjectStat.delete({
          where: { storageKey },
          select: { storageKey: true },
        });

        const ownerOrgId = existing.organizationId || organizationId;
        const orgExists = await tx.organization.findFirst({
          where: { id: ownerOrgId, deletedAt: null },
          select: { id: true },
        });
        if (!orgExists || existing.sizeBytes <= 0n) {
          return;
        }

        const updated = await tx.organization.update({
          where: { id: ownerOrgId },
          data: { storageUsedBytes: { decrement: existing.sizeBytes } },
          select: { storageUsedBytes: true },
        });
        if (updated.storageUsedBytes < 0n) {
          await tx.organization.update({
            where: { id: ownerOrgId },
            data: { storageUsedBytes: 0n },
            select: { id: true },
          });
        }
      });
    } catch (err) {
      this.logger.warn(
        `Failed to remove storage stat for "${storageKey}" (org ${organizationId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async runStorageStatTransaction(
    fn: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<void> {
    const txOptions = { maxWait: 10_000, timeout: 15_000 } as const;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this.prisma!.$transaction(fn, txOptions);
        return;
      } catch (err) {
        const isTransientP2028 =
          typeof err === "object" &&
          err !== null &&
          "code" in err &&
          (err as { code?: string }).code === "P2028";
        if (isTransientP2028 && attempt === 0) {
          continue;
        }
        throw err;
      }
    }
  }
}
