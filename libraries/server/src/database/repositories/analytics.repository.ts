import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export interface DailyAnalyticsIncrementInput {
  organizationId: string;
  workspaceId: string;
  achievementId: string | null;
  credentialId: string;
  dateUtc: Date;
  viewsCount?: number;
  uniqueViewsCount?: number;
  claimsCount?: number;
  downloadsPdfCount?: number;
  downloadsPngCount?: number;
  downloadsSvgCount?: number;
  downloadsJsonLdCount?: number;
  sharesLinkedinCount?: number;
  sharesLinkedinProfileCount?: number;
  sharesLinkedinFeedCount?: number;
  sharesCopyLinkCount?: number;
  sharesXCount?: number;
  sharesEmailCount?: number;
  sharesWalletCount?: number;
  sharesEmbedCount?: number;
  sharesOtherCount?: number;
  ctaClicksCount?: number;
  verifiesCount?: number;
}

export interface AnalyticsDailyRowWithCredential {
  credentialId: string;
  achievementId: string | null;
  date: Date;
  viewsCount: number;
  uniqueViewsCount: number;
  claimsCount: number;
  downloadsPdfCount: number;
  downloadsPngCount: number;
  downloadsSvgCount: number;
  downloadsJsonLdCount: number;
  sharesLinkedinCount: number;
  sharesLinkedinProfileCount: number;
  sharesLinkedinFeedCount: number;
  sharesCopyLinkCount: number;
  sharesXCount: number;
  sharesEmailCount: number;
  sharesWalletCount: number;
  sharesEmbedCount: number;
  sharesOtherCount: number;
  ctaClicksCount: number;
  verifiesCount: number;
  credential: {
    recipientName: string;
    achievementName: string;
    claimedAt: Date | null;
  };
}

@Injectable()
export class AnalyticsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async incrementDailyCounters(input: DailyAnalyticsIncrementInput): Promise<void> {
    const update: Prisma.CredentialAnalyticsDailyUpdateInput = {};
    if (input.viewsCount) update.viewsCount = { increment: input.viewsCount };
    if (input.uniqueViewsCount) update.uniqueViewsCount = { increment: input.uniqueViewsCount };
    if (input.claimsCount) update.claimsCount = { increment: input.claimsCount };
    if (input.downloadsPdfCount) update.downloadsPdfCount = { increment: input.downloadsPdfCount };
    if (input.downloadsPngCount) update.downloadsPngCount = { increment: input.downloadsPngCount };
    if (input.downloadsSvgCount) update.downloadsSvgCount = { increment: input.downloadsSvgCount };
    if (input.downloadsJsonLdCount) {
      update.downloadsJsonLdCount = { increment: input.downloadsJsonLdCount };
    }
    if (input.sharesLinkedinCount) {
      update.sharesLinkedinCount = { increment: input.sharesLinkedinCount };
    }
    if (input.sharesLinkedinProfileCount) {
      update.sharesLinkedinProfileCount = { increment: input.sharesLinkedinProfileCount };
    }
    if (input.sharesLinkedinFeedCount) {
      update.sharesLinkedinFeedCount = { increment: input.sharesLinkedinFeedCount };
    }
    if (input.sharesCopyLinkCount) {
      update.sharesCopyLinkCount = { increment: input.sharesCopyLinkCount };
    }
    if (input.sharesXCount) {
      update.sharesXCount = { increment: input.sharesXCount };
    }
    if (input.sharesEmailCount) {
      update.sharesEmailCount = { increment: input.sharesEmailCount };
    }
    if (input.sharesWalletCount) {
      update.sharesWalletCount = { increment: input.sharesWalletCount };
    }
    if (input.sharesEmbedCount) {
      update.sharesEmbedCount = { increment: input.sharesEmbedCount };
    }
    if (input.sharesOtherCount) update.sharesOtherCount = { increment: input.sharesOtherCount };
    if (input.ctaClicksCount) update.ctaClicksCount = { increment: input.ctaClicksCount };
    if (input.verifiesCount) update.verifiesCount = { increment: input.verifiesCount };

    await this.prisma.credentialAnalyticsDaily.upsert({
      where: {
        credentialId_date: {
          credentialId: input.credentialId,
          date: input.dateUtc,
        },
      },
      create: {
        id: generatePrefixedId("cad"),
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        achievementId: input.achievementId,
        credentialId: input.credentialId,
        date: input.dateUtc,
        viewsCount: input.viewsCount ?? 0,
        uniqueViewsCount: input.uniqueViewsCount ?? 0,
        claimsCount: input.claimsCount ?? 0,
        downloadsPdfCount: input.downloadsPdfCount ?? 0,
        downloadsPngCount: input.downloadsPngCount ?? 0,
        downloadsSvgCount: input.downloadsSvgCount ?? 0,
        downloadsJsonLdCount: input.downloadsJsonLdCount ?? 0,
        sharesLinkedinCount: input.sharesLinkedinCount ?? 0,
        sharesLinkedinProfileCount: input.sharesLinkedinProfileCount ?? 0,
        sharesLinkedinFeedCount: input.sharesLinkedinFeedCount ?? 0,
        sharesCopyLinkCount: input.sharesCopyLinkCount ?? 0,
        sharesXCount: input.sharesXCount ?? 0,
        sharesEmailCount: input.sharesEmailCount ?? 0,
        sharesWalletCount: input.sharesWalletCount ?? 0,
        sharesEmbedCount: input.sharesEmbedCount ?? 0,
        sharesOtherCount: input.sharesOtherCount ?? 0,
        ctaClicksCount: input.ctaClicksCount ?? 0,
        verifiesCount: input.verifiesCount ?? 0,
      },
      update,
    });
  }

  async listWorkspaceDailyRows(input: {
    organizationId: string;
    workspaceId: string;
    achievementId?: string | null;
    fromDateUtc: Date;
    toDateUtc: Date;
  }): Promise<AnalyticsDailyRowWithCredential[]> {
    return this.prisma.credentialAnalyticsDaily.findMany({
      where: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        ...(input.achievementId ? { achievementId: input.achievementId } : {}),
        date: {
          gte: input.fromDateUtc,
          lte: input.toDateUtc,
        },
        credential: {
          deletedAt: null,
          isTest: false,
        },
      },
      orderBy: [{ date: "asc" }, { credentialId: "asc" }],
      select: {
        credentialId: true,
        achievementId: true,
        date: true,
        viewsCount: true,
        uniqueViewsCount: true,
        claimsCount: true,
        downloadsPdfCount: true,
        downloadsPngCount: true,
        downloadsSvgCount: true,
        downloadsJsonLdCount: true,
        sharesLinkedinCount: true,
        sharesLinkedinProfileCount: true,
        sharesLinkedinFeedCount: true,
        sharesCopyLinkCount: true,
        sharesXCount: true,
        sharesEmailCount: true,
        sharesWalletCount: true,
        sharesEmbedCount: true,
        sharesOtherCount: true,
        ctaClicksCount: true,
        verifiesCount: true,
        credential: {
          select: {
            recipientName: true,
            achievementName: true,
            claimedAt: true,
          },
        },
      },
    });
  }

  async listCredentialDailyRows(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    fromDateUtc: Date;
    toDateUtc: Date;
  }): Promise<
    Array<{
      date: Date;
      viewsCount: number;
      uniqueViewsCount: number;
      claimsCount: number;
      downloadsPdfCount: number;
      downloadsPngCount: number;
      downloadsSvgCount: number;
      downloadsJsonLdCount: number;
      sharesLinkedinCount: number;
      sharesLinkedinProfileCount: number;
      sharesLinkedinFeedCount: number;
      sharesCopyLinkCount: number;
      sharesXCount: number;
      sharesEmailCount: number;
      sharesWalletCount: number;
      sharesEmbedCount: number;
      sharesOtherCount: number;
      ctaClicksCount: number;
      verifiesCount: number;
    }>
  > {
    return this.prisma.credentialAnalyticsDaily.findMany({
      where: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        credentialId: input.credentialId,
        date: {
          gte: input.fromDateUtc,
          lte: input.toDateUtc,
        },
      },
      orderBy: { date: "asc" },
      select: {
        date: true,
        viewsCount: true,
        uniqueViewsCount: true,
        claimsCount: true,
        downloadsPdfCount: true,
        downloadsPngCount: true,
        downloadsSvgCount: true,
        downloadsJsonLdCount: true,
        sharesLinkedinCount: true,
        sharesLinkedinProfileCount: true,
        sharesLinkedinFeedCount: true,
        sharesCopyLinkCount: true,
        sharesXCount: true,
        sharesEmailCount: true,
        sharesWalletCount: true,
        sharesEmbedCount: true,
        sharesOtherCount: true,
        ctaClicksCount: true,
        verifiesCount: true,
      },
    });
  }

  async aggregateWorkspaceDailyTotals(input: {
    organizationId: string;
    workspaceId: string;
    achievementId?: string | null;
    fromDateUtc: Date;
    toDateUtc: Date;
  }): Promise<{
    totalViews: number;
    totalUniqueViews: number;
    totalDownloads: number;
    totalShares: number;
    totalVerifies: number;
    totalCtaClicks: number;
  }> {
    const agg = await this.prisma.credentialAnalyticsDaily.aggregate({
      where: {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        ...(input.achievementId ? { achievementId: input.achievementId } : {}),
        date: {
          gte: input.fromDateUtc,
          lte: input.toDateUtc,
        },
        credential: {
          deletedAt: null,
          isTest: false,
        },
      },
      _sum: {
        viewsCount: true,
        uniqueViewsCount: true,
        downloadsPdfCount: true,
        downloadsPngCount: true,
        downloadsSvgCount: true,
        downloadsJsonLdCount: true,
        sharesLinkedinCount: true,
        sharesCopyLinkCount: true,
        sharesOtherCount: true,
        verifiesCount: true,
        ctaClicksCount: true,
      },
    });

    const sums = agg._sum;
    const totalDownloads =
      (sums.downloadsPdfCount ?? 0) +
      (sums.downloadsPngCount ?? 0) +
      (sums.downloadsSvgCount ?? 0) +
      (sums.downloadsJsonLdCount ?? 0);
    const totalShares =
      (sums.sharesLinkedinCount ?? 0) +
      (sums.sharesCopyLinkCount ?? 0) +
      (sums.sharesOtherCount ?? 0);

    return {
      totalViews: sums.viewsCount ?? 0,
      totalUniqueViews: sums.uniqueViewsCount ?? 0,
      totalDownloads,
      totalShares,
      totalVerifies: sums.verifiesCount ?? 0,
      totalCtaClicks: sums.ctaClicksCount ?? 0,
    };
  }
}
