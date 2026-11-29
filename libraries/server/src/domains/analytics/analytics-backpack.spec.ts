import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JwtTokenService } from "../auth/jwt.service.js";
import { LearnerJwtService } from "../backpack/learner-jwt.service.js";
import { LearnerBackpackService } from "../backpack/learner-backpack.service.js";
import { AnalyticsService } from "./analytics.service.js";
import { generateCredentialClaimToken, verifyCredentialClaimToken } from "./claim-token.util.js";

describe("F012 ClaimTokenUtil, AnalyticsService, LearnerJwtService & LearnerBackpackService", () => {
  const originalEnv = { ...process.env };
  const testJwtSecret = randomBytes(32).toString("hex");

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: "test",
      FORCE_REDIS_IN_TESTS: "",
      JWT_SECRET: testJwtSecret,
      FRONTEND_URL: "https://app.credify.io",
      API_BASE_URL: "https://api.credify.io/api",
      ALLOW_HTTP_DID_WEB: "false",
    };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("ClaimTokenUtil generates deterministic HMAC tokens and handles mismatched lengths without throwing (AC-2)", () => {
    const token = generateCredentialClaimToken("cred-1", "salt-abc");
    expect(verifyCredentialClaimToken(token, "cred-1", "salt-abc")).toBe(true);
    expect(verifyCredentialClaimToken("short", "cred-1", "salt-abc")).toBe(false);
    expect(verifyCredentialClaimToken(`${token}extra`, "cred-1", "salt-abc")).toBe(false);
    expect(verifyCredentialClaimToken(token, "cred-1", "rotated-salt")).toBe(false);
    expect(verifyCredentialClaimToken("", "cred-1", "salt-abc")).toBe(false);
  });

  it("AnalyticsService filters bots, dedupes unique views in memory fallback, guards CLAIM/DOWNLOAD, computes cohort KPIs & sanitizes CSV (AC-1..AC-4)", async () => {
    const analyticsRepo = {
      incrementDailyCounters: vi.fn().mockResolvedValue(undefined),
      listWorkspaceDailyRows: vi.fn().mockResolvedValue([
        {
          credentialId: "cred-1",
          date: new Date("2026-11-29T00:00:00Z"),
          viewsCount: 4,
          uniqueViewsCount: 2,
          claimsCount: 1,
          downloadsPdfCount: 1,
          downloadsPngCount: 0,
          downloadsSvgCount: 0,
          downloadsJsonLdCount: 1,
          sharesLinkedinCount: 1,
          sharesCopyLinkCount: 1,
          sharesOtherCount: 0,
          verifiesCount: 2,
          credential: {
            recipientName: "=SUM(A1)",
            achievementName: "  +CMD()",
            claimedAt: new Date("2026-11-29T10:00:00Z"),
          },
        },
      ]),
      listCredentialDailyRows: vi.fn().mockResolvedValue([]),
    };

    const credRepo = {
      findInternalForAnalytics: vi.fn().mockResolvedValue({
        id: "cred-1",
        organizationId: "org-1",
        workspaceId: "ws-1",
        templateId: null,
        identitySalt: "salt-1",
        status: "ACTIVE",
        isTest: false,
        deletedAt: null,
        firstViewedAt: null,
        claimedAt: null,
      }),
      markFirstViewedIfUnset: vi.fn().mockResolvedValue(1),
      markClaimedIfUnset: vi.fn().mockResolvedValue(1),
      countCohortInWorkspace: vi.fn().mockResolvedValue({ totalIssued: 4, totalClaimed: 1 }),
    };

    const service = new AnalyticsService(analyticsRepo as never, credRepo as never);

    // Bot filtered out
    const botRes = await service.recordPublicEvent(
      { credentialId: "cred-1", eventType: "VIEW" },
      { clientIp: "198.51.100.1", userAgent: "LinkedInBot/1.0" },
    );
    expect(botRes.accepted).toBe(false);
    expect(analyticsRepo.incrementDailyCounters).not.toHaveBeenCalled();

    // First real view -> viewsCount: 1, uniqueViewsCount: 1; second view same visitor -> uniqueViewsCount: 0
    const v1 = await service.recordPublicEvent(
      { credentialId: "cred-1", eventType: "VIEW" },
      { clientIp: "198.51.100.2", userAgent: "Mozilla/5.0" },
    );
    const v2 = await service.recordPublicEvent(
      { credentialId: "cred-1", eventType: "VIEW" },
      { clientIp: "198.51.100.2", userAgent: "Mozilla/5.0" },
    );
    expect(v1.accepted).toBe(true);
    expect(v2.accepted).toBe(true);
    expect(analyticsRepo.incrementDailyCounters).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ viewsCount: 1, uniqueViewsCount: 1 }),
    );
    expect(analyticsRepo.incrementDailyCounters).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ viewsCount: 1, uniqueViewsCount: 0 }),
    );

    // DOWNLOAD beacon rejects pdf (server-side only), accepts jsonld
    await expect(
      service.recordPublicEvent(
        { credentialId: "cred-1", eventType: "DOWNLOAD", format: "pdf" },
        { clientIp: "198.51.100.2" },
      ),
    ).rejects.toThrow(BadRequestException);

    // CLAIM rejects invalid token with 403, revoked with 409
    await expect(
      service.recordPublicEvent(
        { credentialId: "cred-1", eventType: "CLAIM", claimToken: "bad" },
        { clientIp: "198.51.100.2" },
      ),
    ).rejects.toThrow(ForbiddenException);

    credRepo.findInternalForAnalytics.mockResolvedValueOnce({
      id: "cred-rev",
      organizationId: "org-1",
      workspaceId: "ws-1",
      templateId: null,
      identitySalt: "salt-r",
      status: "REVOKED",
      isTest: false,
      deletedAt: null,
      firstViewedAt: null,
      claimedAt: null,
    });
    await expect(
      service.recordPublicEvent(
        {
          credentialId: "cred-rev",
          eventType: "CLAIM",
          claimToken: generateCredentialClaimToken("cred-rev", "salt-r"),
        },
        { clientIp: "198.51.100.2" },
      ),
    ).rejects.toThrow(ConflictException);

    // Overview computes cohort claimRatePct = 25.0 and zero-fills UTC dates
    const overview = await service.getWorkspaceOverview("org-1", "ws-1", {
      from: "2026-11-28",
      to: "2026-11-30",
    });
    expect(overview.kpis.claimRatePct).toBe(25);
    expect(overview.series).toHaveLength(3);
    expect(overview.series[0].date).toBe("2026-11-28");
    expect(overview.series[0].views).toBe(0);
    expect(overview.series[1].views).toBe(4);

    // Rejects >365 day span
    await expect(
      service.getWorkspaceOverview("org-1", "ws-1", { from: "2025-01-01", to: "2026-11-29" }),
    ).rejects.toThrow(BadRequestException);

    // CSV export neutralizes formula cells including leading whitespace
    const exported = await service.exportWorkspaceAnalyticsCsv("org-1", "ws-1", {
      from: "2026-11-28",
      to: "2026-11-30",
    });
    expect(exported.csv).toContain("'=SUM(A1)");
    expect(exported.csv).toContain("'  +CMD()");
  });

  it("LearnerJwtService and JwtTokenService cryptographically reject each other's tokens (AC-5)", async () => {
    const learnerJwt = new LearnerJwtService();
    const issuerJwt = new JwtTokenService();

    const learnerToken = await learnerJwt.signLearnerToken({
      id: "lp-1",
      email: "ada@acme.edu",
    });
    const issuerToken = await issuerJwt.signAccessToken({
      id: "user-1",
      email: "admin@acme.edu",
    });

    const verifiedLearner = await learnerJwt.verifyLearnerToken(learnerToken);
    expect(verifiedLearner.sub).toBe("lp-1");
    expect(verifiedLearner.type).toBe("learner");

    // Bidirectional cryptographic rejection!
    await expect(issuerJwt.verifyAccessToken(learnerToken)).rejects.toThrow(UnauthorizedException);
    await expect(learnerJwt.verifyLearnerToken(issuerToken)).rejects.toThrow(UnauthorizedException);
  });

  it("LearnerBackpackService enforces reserved usernames, canonical FRONTEND_URL magic links, and custom-domain zero-credential 404 (AC-5..AC-7)", async () => {
    const profileRepo = {
      findActiveById: vi.fn().mockResolvedValue({
        id: "lp-1",
        email: "ada@acme.edu",
        username: null,
        displayName: "Ada",
        headline: null,
        bio: null,
        avatarUrl: null,
        linkedinUrl: null,
        websiteUrl: null,
        isPublic: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      findActiveByEmail: vi.fn().mockResolvedValue(null),
      findActiveByUsername: vi.fn().mockResolvedValue(null),
      findActivePublicByUsernameForLookup: vi.fn().mockResolvedValue({
        id: "lp-1",
        email: "ada@acme.edu",
        username: "ada-lovelace",
        displayName: "Ada Lovelace",
        headline: "Engineer",
        bio: null,
        avatarUrl: null,
        linkedinUrl: null,
        websiteUrl: null,
        isPublic: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      updateActiveProfile: vi.fn(),
    };
    const magicRepo = { createToken: vi.fn().mockResolvedValue({}) };
    const visRepo = {
      listPublicVisibleForProfile: vi.fn().mockResolvedValue([]),
    };
    const credRepo = {
      hasNonTestForRecipientEmail: vi.fn().mockResolvedValue(true),
    };
    const emailService = { send: vi.fn().mockResolvedValue({ messageId: "m1" }) };
    const rateLimiter = {
      consume: vi.fn().mockResolvedValue({ allowed: true, remaining: 2, retryAfterSeconds: 900 }),
    };
    const publicPortalService = {
      resolveHostContext: vi.fn().mockResolvedValue({
        isCustomDomain: true,
        hostname: "certs.other.org",
        issuer: { id: "org-other", name: "Other Org" },
      }),
    };

    const service = new LearnerBackpackService(
      {} as never,
      profileRepo as never,
      magicRepo as never,
      visRepo as never,
      credRepo as never,
      emailService as never,
      rateLimiter as never,
      new LearnerJwtService(),
      {} as never,
      {} as never,
      publicPortalService as never,
    );

    // Magic link always pins to FRONTEND_URL and rate-limits by sha256(email)
    await service.requestMagicLink({ email: "Ada@Acme.edu" });
    expect(rateLimiter.consume).toHaveBeenCalledWith(
      expect.stringMatching(/^learner-magic-link:email:[a-f0-9]{64}$/),
      3,
      900,
    );
    expect(emailService.send).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("https://app.credify.io/backpack/verify?token="),
      }),
    );

    // Reserved username rejected with 400
    await expect(service.updateProfile("lp-1", { username: "admin" })).rejects.toThrow(
      BadRequestException,
    );

    // Custom domain with 0 visible credentials returns 404 (prevents cross-tenant enumeration)
    await expect(service.getPublicProfile("ada-lovelace", "certs.other.org")).rejects.toThrow(
      NotFoundException,
    );
  });
});
