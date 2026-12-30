import { NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { AUDIT_ACTIONS } from "@credify/helpers";
import { Prisma } from "../database/generated/prisma/client.js";
import {
  EMAIL_DELIVERY_SUMMARY_SELECT,
  EmailDeliveryRepository,
} from "../database/repositories/email-delivery.repository.js";
import { AnalyticsRepository } from "../database/repositories/analytics.repository.js";
import { AchievementsService } from "./achievements/achievements.service.js";
import { AnalyticsService } from "./analytics/analytics.service.js";
import { CredentialsService } from "./credentials/credentials.service.js";
import { DesignsService } from "./designs/designs.service.js";

describe("F045 Unit: EmailDelivery projections, Analytics funnel/deltas & Clone services", () => {
  describe("EmailDeliveryRepository", () => {
    it("EMAIL_DELIVERY_SUMMARY_SELECT exposes only the 14 safe public fields and omits recipientEmailHash/providerMessageId", () => {
      const keys = Object.keys(EMAIL_DELIVERY_SUMMARY_SELECT).sort();
      expect(keys).toEqual(
        [
          "bounceReason",
          "bounceType",
          "bouncedAt",
          "clickedAt",
          "complainedAt",
          "createdAt",
          "deliveredAt",
          "errorSummary",
          "id",
          "kind",
          "openedAt",
          "provider",
          "sentAt",
          "status",
        ].sort(),
      );
      expect("recipientEmailHash" in EMAIL_DELIVERY_SUMMARY_SELECT).toBe(false);
      expect("providerMessageId" in EMAIL_DELIVERY_SUMMARY_SELECT).toBe(false);
      expect("organizationId" in EMAIL_DELIVERY_SUMMARY_SELECT).toBe(false);
      expect("workspaceId" in EMAIL_DELIVERY_SUMMARY_SELECT).toBe(false);
      expect("credentialId" in EMAIL_DELIVERY_SUMMARY_SELECT).toBe(false);
    });

    it("summarizeFunnelForWorkspace aggregates monotonic counts via Prisma groupBy and excludes TEST/deleted/isTest", async () => {
      const groupBy = vi.fn().mockResolvedValue([
        { status: "QUEUED", _count: { _all: 1 } },
        { status: "SENT", _count: { _all: 2 } },
        { status: "DELIVERED", _count: { _all: 3 } },
        { status: "OPENED", _count: { _all: 4 } },
        { status: "CLICKED", _count: { _all: 5 } },
        { status: "SOFT_BOUNCED", _count: { _all: 1 } },
        { status: "HARD_BOUNCED", _count: { _all: 1 } },
        { status: "COMPLAINED", _count: { _all: 1 } },
        { status: "SUPPRESSED", _count: { _all: 2 } },
        { status: "FAILED", _count: { _all: 1 } },
      ]);
      const repo = new EmailDeliveryRepository({
        emailDelivery: { groupBy },
      } as never);

      const fromUtc = new Date("2026-04-01T00:00:00.000Z");
      const toUtcExclusive = new Date("2026-04-11T00:00:00.000Z");
      const funnel = await repo.summarizeFunnelForWorkspace({
        organizationId: "org_1",
        workspaceId: "wsp_1",
        fromUtc,
        toUtcExclusive,
        achievementId: "ach_1",
      });

      expect(groupBy).toHaveBeenCalledWith({
        by: ["status"],
        _count: { _all: true },
        where: {
          organizationId: "org_1",
          workspaceId: "wsp_1",
          createdAt: { gte: fromUtc, lt: toUtcExclusive },
          kind: { not: "TEST" },
          credential: {
            is: {
              deletedAt: null,
              isTest: false,
              achievementId: "ach_1",
            },
          },
        },
      });

      expect(funnel).toEqual({
        total: 21,
        sent: 17, // SENT(2)+SOFT(1)+DELIVERED(3)+OPENED(4)+CLICKED(5)+HARD(1)+COMPLAINED(1)
        delivered: 12, // DELIVERED(3)+OPENED(4)+CLICKED(5)
        opened: 9, // OPENED(4)+CLICKED(5)
        clicked: 5,
        softBounced: 1,
        hardBounced: 1,
        complained: 1,
        suppressed: 2,
        failed: 1,
      });
    });
  });

  describe("AnalyticsRepository & AnalyticsService", () => {
    it("aggregateWorkspaceDailyTotals computes sums via Prisma aggregate excluding test/deleted", async () => {
      const aggregate = vi.fn().mockResolvedValue({
        _sum: {
          viewsCount: 25,
          uniqueViewsCount: 15,
          downloadsPdfCount: 3,
          downloadsPngCount: 2,
          downloadsSvgCount: 1,
          downloadsJsonLdCount: 4,
          sharesLinkedinCount: 5,
          sharesCopyLinkCount: 2,
          sharesOtherCount: 3,
          verifiesCount: 7,
          ctaClicksCount: 6,
        },
      });
      const repo = new AnalyticsRepository({
        credentialAnalyticsDaily: { aggregate },
      } as never);

      const totals = await repo.aggregateWorkspaceDailyTotals({
        organizationId: "org_1",
        workspaceId: "wsp_1",
        fromDateUtc: new Date("2026-04-01T00:00:00.000Z"),
        toDateUtc: new Date("2026-04-10T00:00:00.000Z"),
      });

      expect(totals).toEqual({
        totalViews: 25,
        totalUniqueViews: 15,
        totalDownloads: 10,
        totalShares: 10,
        totalVerifies: 7,
        totalCtaClicks: 6,
      });
    });

    it("getWorkspaceOverview computes previousPeriodKpis and emailFunnel for equal-length window", async () => {
      const countCohortInWorkspace = vi
        .fn()
        .mockResolvedValueOnce({ totalIssued: 10, totalClaimed: 5 })
        .mockResolvedValueOnce({ totalIssued: 4, totalClaimed: 1 });
      const listWorkspaceDailyRows = vi.fn().mockResolvedValue([]);
      const aggregateWorkspaceDailyTotals = vi.fn().mockResolvedValue({
        totalViews: 8,
        totalUniqueViews: 5,
        totalDownloads: 2,
        totalShares: 3,
        totalVerifies: 1,
        totalCtaClicks: 2,
      });
      const summarizeFunnelForWorkspace = vi.fn().mockResolvedValue({
        total: 10,
        sent: 10,
        delivered: 9,
        opened: 6,
        clicked: 4,
        softBounced: 1,
        hardBounced: 0,
        complained: 0,
        suppressed: 0,
        failed: 0,
      });

      const service = new AnalyticsService(
        { listWorkspaceDailyRows, aggregateWorkspaceDailyTotals } as never,
        { countCohortInWorkspace } as never,
        undefined,
        { summarizeFunnelForWorkspace } as never,
      );

      const overview = await service.getWorkspaceOverview("org_1", "wsp_1", {
        from: "2026-04-11",
        to: "2026-04-20",
      });

      expect(overview.emailFunnel?.opened).toBe(6);
      expect(overview.previousPeriodKpis).toEqual({
        totalIssued: 4,
        totalClaimed: 1,
        claimRatePct: 25,
        totalViews: 8,
        totalUniqueViews: 5,
        totalDownloads: 2,
        totalShares: 3,
        totalVerifies: 1,
        totalCtaClicks: 2,
      });
      expect(aggregateWorkspaceDailyTotals).toHaveBeenCalledWith(
        expect.objectContaining({
          fromDateUtc: new Date("2026-04-01T00:00:00.000Z"),
          toDateUtc: new Date("2026-04-10T00:00:00.000Z"),
        }),
      );
    });
  });

  describe("CredentialsService.listCredentialEmailDeliveries", () => {
    it("throws 404 when credential is absent in workspace and returns mapped summary DTOs when present", async () => {
      const findIssuerByIdInWorkspace = vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: "crd_abc" });
      const listSummaryByCredentialId = vi.fn().mockResolvedValue([
        {
          id: "emd_1",
          kind: "INITIAL_CLAIM",
          provider: "console",
          status: "OPENED",
          bounceType: null,
          bounceReason: null,
          errorSummary: null,
          sentAt: new Date("2026-04-10T10:00:00.000Z"),
          deliveredAt: new Date("2026-04-10T10:00:05.000Z"),
          openedAt: new Date("2026-04-10T10:05:00.000Z"),
          clickedAt: null,
          bouncedAt: null,
          complainedAt: null,
          createdAt: new Date("2026-04-10T09:59:59.000Z"),
        },
      ]);

      const service = new CredentialsService(
        {} as never,
        {} as never,
        { findIssuerByIdInWorkspace } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { listSummaryByCredentialId } as never,
      );

      await expect(
        service.listCredentialEmailDeliveries("org_1", "wsp_other", "crd_abc"),
      ).rejects.toThrow(NotFoundException);

      const res = await service.listCredentialEmailDeliveries("org_1", "wsp_1", "crd_abc");
      expect(res.items).toHaveLength(1);
      expect(res.items[0]?.status).toBe("OPENED");
      expect("recipientEmailHash" in (res.items[0] as unknown as Record<string, unknown>)).toBe(
        false,
      );
      expect("providerMessageId" in (res.items[0] as unknown as Record<string, unknown>)).toBe(
        false,
      );
    });
  });

  describe("DesignsService.cloneDesign & AchievementsService.cloneAchievement", () => {
    it("cloneDesign atomically reserves designs quota inside prisma.$transaction and records audit log", async () => {
      const source = {
        id: "dsn_src",
        organizationId: "org_1",
        workspaceId: "wsp_1",
        name: "Executive Cert",
        description: "Desc",
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
        widthPx: 1600,
        heightPx: 1131,
        transparentBg: false,
        starterKey: "cert_classic_academic",
        tintMode: "ORG_BRAND",
        accentColorHex: null,
        backgroundStorageKey: null,
        backgroundContentType: null,
        elementsJson: [],
        createdAt: new Date("2026-04-01T00:00:00Z"),
        updatedAt: new Date("2026-04-01T00:00:00Z"),
      };
      const reserveDesignsQuota = vi.fn().mockResolvedValue(undefined);
      const create = vi.fn().mockImplementation(async (data) => ({
        ...source,
        ...data,
        createdAt: new Date("2026-04-02T00:00:00Z"),
        updatedAt: new Date("2026-04-02T00:00:00Z"),
      }));
      const recordBestEffort = vi.fn().mockResolvedValue(undefined);
      const txSentinel = { __tx: true };
      const prisma = {
        $transaction: vi.fn().mockImplementation(async (fn) => fn(txSentinel)),
      };

      const service = new DesignsService(
        prisma as never,
        {} as never,
        { findActiveByIdInWorkspace: vi.fn().mockResolvedValue(source), create } as never,
        {} as never,
        { reserveDesignsQuota } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        undefined,
        undefined,
        { recordBestEffort } as never,
      );

      const cloned = await service.cloneDesign("org_1", "wsp_1", "dsn_src", undefined, {
        actorUserId: "usr_1",
      });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(reserveDesignsQuota).toHaveBeenCalledWith(txSentinel, "org_1", 1);
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Executive Cert (Copy)" }),
        txSentinel,
      );
      expect(cloned.name).toBe("Executive Cert (Copy)");
      expect(recordBestEffort).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AUDIT_ACTIONS.DESIGN_CREATED,
          metadata: expect.objectContaining({ clonedFromId: "dsn_src" }),
        }),
      );
    });

    it("cloneAchievement enforces assertPlanLimit, clears soft-deleted designs & attachedEndorsementsJson, and records audit", async () => {
      const source = {
        id: "ach_src",
        organizationId: "org_1",
        workspaceId: "wsp_1",
        name: "Cloud Architect",
        description: "Mastery",
        criteriaNarrative: "Pass exam",
        certificateDesignId: "dsn_deleted",
        badgeDesignId: "dsn_active_badge",
        certificateDesign: {
          id: "dsn_deleted",
          name: "Old Cert",
          kind: "CERTIFICATE",
          preset: "A4_LANDSCAPE",
          widthPx: 1600,
          heightPx: 1131,
          starterKey: null,
          tintMode: "NONE",
          accentColorHex: null,
          backgroundStorageKey: null,
          deletedAt: new Date("2026-04-01T00:00:00Z"),
        },
        badgeDesign: {
          id: "dsn_active_badge",
          name: "Live Badge",
          kind: "BADGE",
          preset: "BADGE_SQUARE",
          widthPx: 1000,
          heightPx: 1000,
          starterKey: null,
          tintMode: "ORG_BRAND",
          accentColorHex: null,
          backgroundStorageKey: null,
          deletedAt: null,
        },
        achievementType: "Certification",
        achievementMetadataJson: { tags: ["cloud"] },
        attachedEndorsementsJson: [{ id: "end_1" }],
        defaultCryptosuite: "eddsa-rdfc-2022",
        defaultMandatoryPointersJson: null,
        defaultExpiresInDays: 365,
        defaultStatusMode: "REVOCATION_ONLY",
        emailSubjectTemplate: "Congrats!",
        emailIntroText: "Well done",
        defaultLocale: "en",
        searchEngineIndexing: false,
        defaultVisibility: "UNLISTED_NOINDEX",
        preventDuplicateRecipientEmail: true,
        isPublicCatalog: true,
        enrollUrl: "https://example.org/apply",
        createdAt: new Date("2026-04-01T00:00:00Z"),
        updatedAt: new Date("2026-04-01T00:00:00Z"),
      };
      const assertPlanLimit = vi.fn().mockResolvedValue(undefined);
      const create = vi.fn().mockImplementation(async (data) => ({
        ...source,
        ...data,
        certificateDesign: null,
        badgeDesign: source.badgeDesign,
        attachedEndorsementsJson: null,
      }));
      const recordBestEffort = vi.fn().mockResolvedValue(undefined);

      const service = new AchievementsService(
        { findActiveByIdInWorkspace: vi.fn().mockResolvedValue(source), create } as never,
        {} as never,
        {} as never,
        { getUrl: vi.fn().mockResolvedValue(null) } as never,
        {} as never,
        { getConfiguredBaseOrigin: () => "https://credify.test" } as never,
        undefined,
        { recordBestEffort } as never,
        { assertPlanLimit } as never,
      );

      const cloned = await service.cloneAchievement("org_1", "wsp_1", "ach_src", undefined, {
        actorUserId: "usr_1",
      });

      expect(assertPlanLimit).toHaveBeenCalledWith("org_1", "achievements", 1);
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Cloud Architect (Copy)",
          certificateDesignId: null,
          badgeDesignId: "dsn_active_badge",
          attachedEndorsementsJson: Prisma.JsonNull,
          defaultMandatoryPointersJson: Prisma.JsonNull,
          preventDuplicateRecipientEmail: true,
          defaultVisibility: "UNLISTED_NOINDEX",
          searchEngineIndexing: false,
          enrollUrl: "https://example.org/apply",
        }),
      );
      expect(cloned.attachedEndorsements).toEqual([]);
      expect(cloned.certificateDesignId).toBeNull();
      expect(cloned.badgeDesignId).toBe("dsn_active_badge");
      expect(recordBestEffort).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AUDIT_ACTIONS.ACHIEVEMENT_CREATED,
          metadata: expect.objectContaining({ clonedFromId: "ach_src" }),
        }),
      );
    });
  });
});
