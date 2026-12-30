import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  Optional,
} from "@nestjs/common";
import {
  computeEffectiveCredentialStatus,
  type AnalyticsDailyPointDto,
  type AnalyticsDownloadFormat,
  type AnalyticsShareChannel,
  type AnalyticsTopCredentialDto,
  type CredentialAnalyticsDetailDto,
  type RecordAnalyticsEventResponseDto,
  type WorkspaceAnalyticsOverviewDto,
} from "@credify/helpers";
import { RedisClientService } from "../../common/redis-client.service.js";
import { AnalyticsRepository } from "../../database/repositories/analytics.repository.js";
import { EmailDeliveryRepository } from "../../database/repositories/email-delivery.repository.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import type { RecordAnalyticsEventDto } from "../../dtos/analytics/analytics.dto.js";
import { serializeCsvRows } from "../rosters/csv-escape.util.js";
import { verifyCredentialClaimToken } from "./claim-token.util.js";

const DAILY_SALT_TTL_SECONDS = 36 * 60 * 60; // 129,600s (36 hours)
const MAX_MEMORY_UV_ENTRIES = 10_000;
const MAX_DATE_RANGE_DAYS = 365;
const DATE_YYYY_MM_DD_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const BOT_UA_REGEX =
  /bot|crawler|spider|slurp|facebookexternalhit|linkedinbot|slackbot|discordbot|twitterbot|whatsapp|curl|wget|python-requests|go-http-client/i;

function formatUtcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseStrictUtcDate(raw: string, label: string): Date {
  if (!DATE_YYYY_MM_DD_REGEX.test(raw)) {
    throw new BadRequestException(`${label} must be formatted as YYYY-MM-DD.`);
  }
  const [y, m, d] = raw.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw new BadRequestException(`${label} is not a valid calendar date.`);
  }
  return dt;
}

function enumerateUtcDateKeys(fromUtc: Date, toUtc: Date): string[] {
  const keys: string[] = [];
  const cursor = new Date(fromUtc.getTime());
  while (cursor.getTime() <= toUtc.getTime()) {
    keys.push(formatUtcDateKey(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}

@Injectable()
export class AnalyticsService implements OnModuleDestroy {
  private readonly logger = new Logger(AnalyticsService.name);

  // Bounded TTL-evicting in-memory fallback when Redis is unavailable (max 10,000 entries)
  private readonly memorySalts = new Map<string, { salt: string; expiresAtMs: number }>();
  private readonly memoryUniqueViews = new Map<string, number>();

  constructor(
    private readonly analyticsRepository: AnalyticsRepository,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    @Optional() private readonly redisClientService?: RedisClientService,
    @Optional() private readonly emailDeliveryRepository?: EmailDeliveryRepository,
  ) {}

  async onModuleDestroy(): Promise<void> {
    this.memorySalts.clear();
    this.memoryUniqueViews.clear();
  }

  isBotOrPrefetch(headers: { userAgent?: string; purpose?: string; secPurpose?: string }): boolean {
    const ua = headers.userAgent ?? "";
    if (ua && BOT_UA_REGEX.test(ua)) {
      return true;
    }
    const purpose = `${headers.purpose ?? ""} ${headers.secPurpose ?? ""}`.toLowerCase();
    if (purpose.includes("prefetch")) {
      return true;
    }
    return false;
  }

  private async getOrCreateDailySalt(dateKey: string): Promise<string> {
    const nowMs = Date.now();
    const redisKey = `credify:analytics:salt:${dateKey}`;

    const redis = this.redisClientService?.getCommandClient();
    if (redis && redis.status === "ready") {
      try {
        const candidate = randomBytes(32).toString("hex");
        // Atomic SET NX + GET read-back so concurrent workers at UTC midnight share the exact same winning salt
        await redis.set(redisKey, candidate, "EX", DAILY_SALT_TTL_SECONDS, "NX");
        const winningSalt = await redis.get(redisKey);
        if (winningSalt) {
          return winningSalt;
        }
      } catch (err) {
        this.logger.debug(
          `Redis analytics salt failed, falling back to memory: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const existing = this.memorySalts.get(dateKey);
    if (existing && existing.expiresAtMs > nowMs) {
      return existing.salt;
    }

    // Prune expired salts
    for (const [k, v] of this.memorySalts.entries()) {
      if (v.expiresAtMs <= nowMs) {
        this.memorySalts.delete(k);
      }
    }

    const freshSalt = randomBytes(32).toString("hex");
    this.memorySalts.set(dateKey, {
      salt: freshSalt,
      expiresAtMs: nowMs + DAILY_SALT_TTL_SECONDS * 1000,
    });
    return freshSalt;
  }

  private async markUniqueViewVisitor(
    dateKey: string,
    credentialId: string,
    clientIp: string,
    userAgent: string,
  ): Promise<boolean> {
    const salt = await this.getOrCreateDailySalt(dateKey);
    const truncatedUa = userAgent.slice(0, 128);
    const visitorHash = createHash("sha256")
      .update(`${salt}|${credentialId}|${clientIp}|${truncatedUa}`, "utf8")
      .digest("hex");

    const redis = this.redisClientService?.getCommandClient();
    if (redis && redis.status === "ready") {
      try {
        const uvKey = `credify:analytics:uv:${dateKey}:${visitorHash}`;
        const setResult = await redis.set(uvKey, "1", "EX", DAILY_SALT_TTL_SECONDS, "NX");
        return setResult === "OK";
      } catch (err) {
        this.logger.debug(
          `Redis analytics unique view mark failed, falling back to memory: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const nowMs = Date.now();
    const memKey = `${dateKey}:${visitorHash}`;
    const existingExpiry = this.memoryUniqueViews.get(memKey);
    if (existingExpiry !== undefined && existingExpiry > nowMs) {
      return false;
    }

    // Evict expired or oldest entries to strictly cap memory at 10,000 entries
    if (this.memoryUniqueViews.size >= MAX_MEMORY_UV_ENTRIES) {
      for (const [k, exp] of this.memoryUniqueViews.entries()) {
        if (exp <= nowMs) {
          this.memoryUniqueViews.delete(k);
        }
      }
      while (this.memoryUniqueViews.size >= MAX_MEMORY_UV_ENTRIES) {
        const oldestKey = this.memoryUniqueViews.keys().next().value;
        if (oldestKey === undefined) break;
        this.memoryUniqueViews.delete(oldestKey);
      }
    }

    this.memoryUniqueViews.set(memKey, nowMs + DAILY_SALT_TTL_SECONDS * 1000);
    return true;
  }

  private resolveDateRange(
    rawFrom?: string,
    rawTo?: string,
    now = new Date(),
  ): {
    fromKey: string;
    toKey: string;
    fromDateUtc: Date;
    toDateUtc: Date;
    toEndOfDayUtc: Date;
  } {
    const todayUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
    );
    const defaultFromUtc = new Date(todayUtc.getTime());
    defaultFromUtc.setUTCDate(defaultFromUtc.getUTCDate() - 29);

    const fromDateUtc = rawFrom ? parseStrictUtcDate(rawFrom, "from") : defaultFromUtc;
    const toDateUtc = rawTo ? parseStrictUtcDate(rawTo, "to") : todayUtc;

    if (fromDateUtc.getTime() > toDateUtc.getTime()) {
      throw new BadRequestException("from date must be less than or equal to to date.");
    }

    const diffDays = Math.round((toDateUtc.getTime() - fromDateUtc.getTime()) / 86_400_000) + 1;
    if (diffDays > MAX_DATE_RANGE_DAYS) {
      throw new BadRequestException(`Date range cannot exceed ${MAX_DATE_RANGE_DAYS} days.`);
    }

    const toEndOfDayUtc = new Date(toDateUtc.getTime() + 86_400_000 - 1);
    return {
      fromKey: formatUtcDateKey(fromDateUtc),
      toKey: formatUtcDateKey(toDateUtc),
      fromDateUtc,
      toDateUtc,
      toEndOfDayUtc,
    };
  }

  /**
   * Public cookieless analytics ingestion handler for POST /api/public/analytics/events (F012 §4.5).
   */
  async recordPublicEvent(
    dto: RecordAnalyticsEventDto,
    context: {
      clientIp: string;
      userAgent?: string;
      purpose?: string;
      secPurpose?: string;
      now?: Date;
    },
  ): Promise<RecordAnalyticsEventResponseDto> {
    const now = context.now ?? new Date();
    const dateKey = formatUtcDateKey(now);
    const dateUtc = parseStrictUtcDate(dateKey, "date");

    // Validate event-type-specific parameters upfront
    if (dto.eventType === "DOWNLOAD") {
      if (dto.format !== "jsonld") {
        throw new BadRequestException(
          'Public analytics DOWNLOAD beacon only accepts format "jsonld" (pdf, png, and svg are recorded server-side).',
        );
      }
    }

    if (dto.eventType === "SHARE" && !dto.channel) {
      throw new BadRequestException(
        'channel is required for SHARE events ("linkedin", "linkedin_profile", "linkedin_feed", "copy_link", "embed_badge", "x", "email", "apple_wallet", "google_wallet", or "other").',
      );
    }

    if (dto.eventType === "CLAIM" && (!dto.claimToken || dto.claimToken.trim().length === 0)) {
      throw new ForbiddenException({
        code: "INVALID_CLAIM_TOKEN",
        message: "A valid claimToken is required to claim a credential.",
      });
    }

    const credential = await this.issuedCredentialRepository.findInternalForAnalytics(
      dto.credentialId,
    );

    if (dto.eventType === "CLAIM") {
      if (!credential || credential.deletedAt !== null) {
        throw new ForbiddenException({
          code: "INVALID_CLAIM_TOKEN",
          message: "Invalid or expired claim token.",
        });
      }
      if (!verifyCredentialClaimToken(dto.claimToken, credential.id, credential.identitySalt)) {
        throw new ForbiddenException({
          code: "INVALID_CLAIM_TOKEN",
          message: "Invalid or expired claim token.",
        });
      }
      const effectiveStatus = computeEffectiveCredentialStatus(
        {
          status: credential.status,
          validFrom: credential.validFrom ?? null,
          expiresAt: credential.expiresAt ?? null,
        },
        now,
      );
      if (effectiveStatus === "REVOKED") {
        throw new ConflictException({
          code: "CREDENTIAL_REVOKED",
          message: "Revoked credentials cannot be claimed.",
        });
      }
      if (effectiveStatus === "SUSPENDED") {
        throw new ConflictException({
          code: "CREDENTIAL_SUSPENDED",
          message: "Suspended credentials cannot be claimed.",
        });
      }
      if (effectiveStatus === "NOT_YET_VALID") {
        throw new ConflictException({
          code: "CREDENTIAL_NOT_YET_VALID",
          message: "Credentials cannot be claimed before their validFrom date.",
        });
      }
      if (credential.isTest) {
        return { accepted: false };
      }

      const claimedNow = await this.recordClaimForInternalCredential(credential, now);
      return { accepted: true, claimed: claimedNow };
    }

    // Non-CLAIM events silently ignore unknown, deleted, or test credentials
    if (!credential || credential.deletedAt !== null || credential.isTest) {
      return { accepted: false };
    }

    if (dto.eventType === "VIEW") {
      if (
        this.isBotOrPrefetch({
          userAgent: context.userAgent,
          purpose: context.purpose,
          secPurpose: context.secPurpose,
        })
      ) {
        return { accepted: false };
      }

      const isUnique = await this.markUniqueViewVisitor(
        dateKey,
        credential.id,
        context.clientIp || "unknown",
        context.userAgent || "",
      );

      await Promise.all([
        this.issuedCredentialRepository.markFirstViewedIfUnset(credential.id, now),
        this.analyticsRepository.incrementDailyCounters({
          organizationId: credential.organizationId,
          workspaceId: credential.workspaceId,
          achievementId: credential.achievementId,
          credentialId: credential.id,
          dateUtc,
          viewsCount: 1,
          uniqueViewsCount: isUnique ? 1 : 0,
        }),
      ]);

      return { accepted: true };
    }

    if (dto.eventType === "DOWNLOAD") {
      await this.analyticsRepository.incrementDailyCounters({
        organizationId: credential.organizationId,
        workspaceId: credential.workspaceId,
        achievementId: credential.achievementId,
        credentialId: credential.id,
        dateUtc,
        downloadsJsonLdCount: 1,
      });
      return { accepted: true };
    }

    if (dto.eventType === "SHARE") {
      const channel = dto.channel as AnalyticsShareChannel;
      await this.analyticsRepository.incrementDailyCounters({
        organizationId: credential.organizationId,
        workspaceId: credential.workspaceId,
        achievementId: credential.achievementId,
        credentialId: credential.id,
        dateUtc,
        ...this.buildShareCounterIncrements(channel),
      });
      return { accepted: true };
    }

    if (dto.eventType === "VERIFY") {
      await this.analyticsRepository.incrementDailyCounters({
        organizationId: credential.organizationId,
        workspaceId: credential.workspaceId,
        achievementId: credential.achievementId,
        credentialId: credential.id,
        dateUtc,
        verifiesCount: 1,
      });
      return { accepted: true };
    }

    if (dto.eventType === "CTA_CLICK") {
      await this.analyticsRepository.incrementDailyCounters({
        organizationId: credential.organizationId,
        workspaceId: credential.workspaceId,
        achievementId: credential.achievementId,
        credentialId: credential.id,
        dateUtc,
        ctaClicksCount: 1,
      });
      return { accepted: true };
    }

    return { accepted: false };
  }

  /**
   * Non-double-counting share increment mapping (F043 §4.3):
   * - `linkedin_profile` -> `sharesLinkedinProfileCount + 1`, `sharesLinkedinCount + 1`
   * - `linkedin_feed` -> `sharesLinkedinFeedCount + 1`, `sharesLinkedinCount + 1`
   * - `linkedin` (legacy) -> `sharesLinkedinCount + 1`
   * - `copy_link` -> `sharesCopyLinkCount + 1`
   * - `x` -> `sharesXCount + 1`, `sharesOtherCount + 1`
   * - `email` -> `sharesEmailCount + 1`, `sharesOtherCount + 1`
   * - `apple_wallet` / `google_wallet` -> `sharesWalletCount + 1`, `sharesOtherCount + 1`
   * - `embed_badge` -> `sharesEmbedCount + 1`, `sharesOtherCount + 1`
   * - `other` -> `sharesOtherCount + 1`
   * `totalShares` stays `sharesLinkedinCount + sharesCopyLinkCount + sharesOtherCount`.
   */
  private buildShareCounterIncrements(channel: AnalyticsShareChannel): {
    sharesLinkedinCount: number;
    sharesLinkedinProfileCount: number;
    sharesLinkedinFeedCount: number;
    sharesCopyLinkCount: number;
    sharesXCount: number;
    sharesEmailCount: number;
    sharesWalletCount: number;
    sharesEmbedCount: number;
    sharesOtherCount: number;
  } {
    return {
      sharesLinkedinCount:
        channel === "linkedin" || channel === "linkedin_profile" || channel === "linkedin_feed"
          ? 1
          : 0,
      sharesLinkedinProfileCount: channel === "linkedin_profile" ? 1 : 0,
      sharesLinkedinFeedCount: channel === "linkedin_feed" ? 1 : 0,
      sharesCopyLinkCount: channel === "copy_link" ? 1 : 0,
      sharesXCount: channel === "x" ? 1 : 0,
      sharesEmailCount: channel === "email" ? 1 : 0,
      sharesWalletCount: channel === "apple_wallet" || channel === "google_wallet" ? 1 : 0,
      sharesEmbedCount: channel === "embed_badge" ? 1 : 0,
      sharesOtherCount:
        channel === "embed_badge" ||
        channel === "x" ||
        channel === "email" ||
        channel === "apple_wallet" ||
        channel === "google_wallet" ||
        channel === "other"
          ? 1
          : 0,
    };
  }

  /**
   * Authoritative server-side download counter called strictly AFTER
   * `CredentialArtifactService.loadPublicDownloadArtifact` succeeds (F012 §4.2, AC-3).
   */
  async recordDownload(
    credentialId: string,
    format: AnalyticsDownloadFormat,
    now = new Date(),
  ): Promise<void> {
    const credential = await this.issuedCredentialRepository.findInternalForAnalytics(credentialId);
    if (!credential || credential.deletedAt !== null || credential.isTest) {
      return;
    }

    const dateUtc = parseStrictUtcDate(formatUtcDateKey(now), "date");
    await this.analyticsRepository.incrementDailyCounters({
      organizationId: credential.organizationId,
      workspaceId: credential.workspaceId,
      achievementId: credential.achievementId,
      credentialId: credential.id,
      dateUtc,
      downloadsPdfCount: format === "pdf" ? 1 : 0,
      downloadsPngCount: format === "png" ? 1 : 0,
      downloadsSvgCount: format === "svg" ? 1 : 0,
      downloadsJsonLdCount: format === "jsonld" ? 1 : 0,
    });
  }

  /**
   * Authoritative server-side share counter called strictly AFTER
   * wallet pass generation/redirect succeeds (F017 §4.3, AC-3).
   */
  async recordShare(
    credentialId: string,
    channel: AnalyticsShareChannel,
    now = new Date(),
  ): Promise<void> {
    const credential = await this.issuedCredentialRepository.findInternalForAnalytics(credentialId);
    if (!credential || credential.deletedAt !== null || credential.isTest) {
      return;
    }

    const dateUtc = parseStrictUtcDate(formatUtcDateKey(now), "date");
    await this.analyticsRepository.incrementDailyCounters({
      organizationId: credential.organizationId,
      workspaceId: credential.workspaceId,
      achievementId: credential.achievementId,
      credentialId: credential.id,
      dateUtc,
      ...this.buildShareCounterIncrements(channel),
    });
  }

  /**
   * Idempotent claim helper used both by public `?claim=` beacon and verified Learner Backpack actions.
   */
  async recordClaim(credentialId: string, now = new Date()): Promise<boolean> {
    const credential = await this.issuedCredentialRepository.findInternalForAnalytics(credentialId);
    if (!credential || credential.deletedAt !== null || credential.isTest) {
      return false;
    }
    const effectiveStatus = computeEffectiveCredentialStatus(
      {
        status: credential.status,
        validFrom: credential.validFrom ?? null,
        expiresAt: credential.expiresAt ?? null,
      },
      now,
    );
    if (
      effectiveStatus === "REVOKED" ||
      effectiveStatus === "SUSPENDED" ||
      effectiveStatus === "NOT_YET_VALID"
    ) {
      return false;
    }
    return this.recordClaimForInternalCredential(credential, now);
  }

  private async recordClaimForInternalCredential(
    credential: {
      id: string;
      organizationId: string;
      workspaceId: string;
      achievementId: string | null;
    },
    now: Date,
  ): Promise<boolean> {
    const updatedCount = await this.issuedCredentialRepository.markClaimedIfUnset(
      credential.id,
      now,
    );
    if (updatedCount !== 1) {
      return false;
    }

    const dateUtc = parseStrictUtcDate(formatUtcDateKey(now), "date");
    await this.analyticsRepository.incrementDailyCounters({
      organizationId: credential.organizationId,
      workspaceId: credential.workspaceId,
      achievementId: credential.achievementId,
      credentialId: credential.id,
      dateUtc,
      claimsCount: 1,
    });
    return true;
  }

  async getWorkspaceOverview(
    organizationId: string,
    workspaceId: string,
    query: { from?: string; to?: string; achievementId?: string },
  ): Promise<WorkspaceAnalyticsOverviewDto> {
    const range = this.resolveDateRange(query.from, query.to);
    const achievementId = query.achievementId?.trim() || null;

    const spanDays =
      Math.round((range.toDateUtc.getTime() - range.fromDateUtc.getTime()) / 86_400_000) + 1;
    const prevFromDateUtc = new Date(range.fromDateUtc.getTime() - spanDays * 86_400_000);
    const prevToDateUtc = new Date(range.fromDateUtc.getTime() - 86_400_000);
    const prevToEndOfDayUtc = new Date(range.fromDateUtc.getTime() - 1);
    const toUtcExclusive = new Date(range.toDateUtc.getTime() + 86_400_000);

    const canAggregatePrevious =
      typeof this.analyticsRepository.aggregateWorkspaceDailyTotals === "function";

    const [cohort, rows, emailFunnel, prevCohort, prevDailyTotals] = await Promise.all([
      this.issuedCredentialRepository.countCohortInWorkspace({
        organizationId,
        workspaceId,
        achievementId,
        fromUtc: range.fromDateUtc,
        toUtc: range.toEndOfDayUtc,
      }),
      this.analyticsRepository.listWorkspaceDailyRows({
        organizationId,
        workspaceId,
        achievementId,
        fromDateUtc: range.fromDateUtc,
        toDateUtc: range.toDateUtc,
      }),
      this.emailDeliveryRepository
        ? this.emailDeliveryRepository.summarizeFunnelForWorkspace({
            organizationId,
            workspaceId,
            fromUtc: range.fromDateUtc,
            toUtcExclusive,
            achievementId,
          })
        : Promise.resolve(undefined),
      canAggregatePrevious
        ? this.issuedCredentialRepository.countCohortInWorkspace({
            organizationId,
            workspaceId,
            achievementId,
            fromUtc: prevFromDateUtc,
            toUtc: prevToEndOfDayUtc,
          })
        : Promise.resolve(undefined),
      canAggregatePrevious
        ? this.analyticsRepository.aggregateWorkspaceDailyTotals({
            organizationId,
            workspaceId,
            achievementId,
            fromDateUtc: prevFromDateUtc,
            toDateUtc: prevToDateUtc,
          })
        : Promise.resolve(undefined),
    ]);

    const seriesMap = new Map<string, AnalyticsDailyPointDto>();
    for (const key of enumerateUtcDateKeys(range.fromDateUtc, range.toDateUtc)) {
      seriesMap.set(key, {
        date: key,
        views: 0,
        uniqueViews: 0,
        claims: 0,
        downloads: 0,
        shares: 0,
        verifies: 0,
        ctaClicks: 0,
      });
    }

    const downloadsByFormat = { pdf: 0, png: 0, svg: 0, jsonld: 0 };
    const sharesByChannel = {
      linkedin: 0,
      linkedinProfile: 0,
      linkedinFeed: 0,
      copyLink: 0,
      x: 0,
      email: 0,
      wallet: 0,
      embed: 0,
      other: 0,
    };
    let totalViews = 0;
    let totalUniqueViews = 0;
    let totalDownloads = 0;
    let totalShares = 0;
    let totalVerifies = 0;
    let totalCtaClicks = 0;

    const perCredential = new Map<string, AnalyticsTopCredentialDto>();

    for (const row of rows) {
      const dateKey = formatUtcDateKey(row.date);
      const rowDownloads =
        row.downloadsPdfCount +
        row.downloadsPngCount +
        row.downloadsSvgCount +
        row.downloadsJsonLdCount;
      const rowShares = row.sharesLinkedinCount + row.sharesCopyLinkCount + row.sharesOtherCount;
      const rowCtaClicks = row.ctaClicksCount ?? 0;

      totalViews += row.viewsCount;
      totalUniqueViews += row.uniqueViewsCount;
      totalDownloads += rowDownloads;
      totalShares += rowShares;
      totalVerifies += row.verifiesCount;
      totalCtaClicks += rowCtaClicks;

      downloadsByFormat.pdf += row.downloadsPdfCount;
      downloadsByFormat.png += row.downloadsPngCount;
      downloadsByFormat.svg += row.downloadsSvgCount;
      downloadsByFormat.jsonld += row.downloadsJsonLdCount;

      sharesByChannel.linkedin += row.sharesLinkedinCount;
      sharesByChannel.linkedinProfile += row.sharesLinkedinProfileCount ?? 0;
      sharesByChannel.linkedinFeed += row.sharesLinkedinFeedCount ?? 0;
      sharesByChannel.copyLink += row.sharesCopyLinkCount;
      sharesByChannel.x += row.sharesXCount ?? 0;
      sharesByChannel.email += row.sharesEmailCount ?? 0;
      sharesByChannel.wallet += row.sharesWalletCount ?? 0;
      sharesByChannel.embed += row.sharesEmbedCount ?? 0;
      sharesByChannel.other += row.sharesOtherCount;

      const day = seriesMap.get(dateKey);
      if (day) {
        day.views += row.viewsCount;
        day.uniqueViews += row.uniqueViewsCount;
        day.claims += row.claimsCount;
        day.downloads += rowDownloads;
        day.shares += rowShares;
        day.verifies += row.verifiesCount;
        day.ctaClicks = (day.ctaClicks ?? 0) + rowCtaClicks;
      }

      const existingCred = perCredential.get(row.credentialId);
      if (existingCred) {
        existingCred.views += row.viewsCount;
        existingCred.uniqueViews += row.uniqueViewsCount;
        existingCred.downloads += rowDownloads;
        existingCred.shares += rowShares;
        existingCred.verifies += row.verifiesCount;
      } else {
        perCredential.set(row.credentialId, {
          credentialId: row.credentialId,
          recipientName: row.credential.recipientName,
          achievementName: row.credential.achievementName,
          claimedAt: row.credential.claimedAt ? row.credential.claimedAt.toISOString() : null,
          views: row.viewsCount,
          uniqueViews: row.uniqueViewsCount,
          downloads: rowDownloads,
          shares: rowShares,
          verifies: row.verifiesCount,
        });
      }
    }

    const topCredentials = Array.from(perCredential.values())
      .sort((a, b) => {
        if (b.views !== a.views) return b.views - a.views;
        if (b.downloads !== a.downloads) return b.downloads - a.downloads;
        return a.credentialId.localeCompare(b.credentialId);
      })
      .slice(0, 20);

    const claimRatePct =
      cohort.totalIssued === 0
        ? 0
        : Number(((cohort.totalClaimed / cohort.totalIssued) * 100).toFixed(1));

    const previousPeriodKpis =
      prevCohort && prevDailyTotals
        ? {
            totalIssued: prevCohort.totalIssued,
            totalClaimed: prevCohort.totalClaimed,
            claimRatePct:
              prevCohort.totalIssued === 0
                ? 0
                : Number(((prevCohort.totalClaimed / prevCohort.totalIssued) * 100).toFixed(1)),
            totalViews: prevDailyTotals.totalViews,
            totalUniqueViews: prevDailyTotals.totalUniqueViews,
            totalDownloads: prevDailyTotals.totalDownloads,
            totalShares: prevDailyTotals.totalShares,
            totalVerifies: prevDailyTotals.totalVerifies,
            totalCtaClicks: prevDailyTotals.totalCtaClicks,
          }
        : undefined;

    return {
      from: range.fromKey,
      to: range.toKey,
      achievementId,
      kpis: {
        totalIssued: cohort.totalIssued,
        totalClaimed: cohort.totalClaimed,
        claimRatePct,
        totalViews,
        totalUniqueViews,
        totalDownloads,
        totalShares,
        totalVerifies,
        totalCtaClicks,
        downloadsByFormat,
        sharesByChannel,
      },
      series: Array.from(seriesMap.values()),
      topCredentials,
      ...(emailFunnel ? { emailFunnel } : {}),
      ...(previousPeriodKpis ? { previousPeriodKpis } : {}),
    };
  }

  async getCredentialAnalytics(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    query: { from?: string; to?: string },
  ): Promise<CredentialAnalyticsDetailDto> {
    const range = this.resolveDateRange(query.from, query.to);
    const credential = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
      organizationId,
      workspaceId,
      credentialId,
    );
    if (!credential) {
      throw new NotFoundException("Credential not found in this workspace.");
    }

    const rows = await this.analyticsRepository.listCredentialDailyRows({
      organizationId,
      workspaceId,
      credentialId,
      fromDateUtc: range.fromDateUtc,
      toDateUtc: range.toDateUtc,
    });

    const seriesMap = new Map<string, AnalyticsDailyPointDto>();
    for (const key of enumerateUtcDateKeys(range.fromDateUtc, range.toDateUtc)) {
      seriesMap.set(key, {
        date: key,
        views: 0,
        uniqueViews: 0,
        claims: 0,
        downloads: 0,
        shares: 0,
        verifies: 0,
        ctaClicks: 0,
      });
    }

    const downloadsByFormat = { pdf: 0, png: 0, svg: 0, jsonld: 0 };
    const sharesByChannel = {
      linkedin: 0,
      linkedinProfile: 0,
      linkedinFeed: 0,
      copyLink: 0,
      x: 0,
      email: 0,
      wallet: 0,
      embed: 0,
      other: 0,
    };
    let totalViews = 0;
    let totalUniqueViews = 0;
    let totalDownloads = 0;
    let totalShares = 0;
    let totalVerifies = 0;
    let totalCtaClicks = 0;

    for (const row of rows) {
      const dateKey = formatUtcDateKey(row.date);
      const rowDownloads =
        row.downloadsPdfCount +
        row.downloadsPngCount +
        row.downloadsSvgCount +
        row.downloadsJsonLdCount;
      const rowShares = row.sharesLinkedinCount + row.sharesCopyLinkCount + row.sharesOtherCount;
      const rowCtaClicks = row.ctaClicksCount ?? 0;

      totalViews += row.viewsCount;
      totalUniqueViews += row.uniqueViewsCount;
      totalDownloads += rowDownloads;
      totalShares += rowShares;
      totalVerifies += row.verifiesCount;
      totalCtaClicks += rowCtaClicks;

      downloadsByFormat.pdf += row.downloadsPdfCount;
      downloadsByFormat.png += row.downloadsPngCount;
      downloadsByFormat.svg += row.downloadsSvgCount;
      downloadsByFormat.jsonld += row.downloadsJsonLdCount;

      sharesByChannel.linkedin += row.sharesLinkedinCount;
      sharesByChannel.linkedinProfile += row.sharesLinkedinProfileCount ?? 0;
      sharesByChannel.linkedinFeed += row.sharesLinkedinFeedCount ?? 0;
      sharesByChannel.copyLink += row.sharesCopyLinkCount;
      sharesByChannel.x += row.sharesXCount ?? 0;
      sharesByChannel.email += row.sharesEmailCount ?? 0;
      sharesByChannel.wallet += row.sharesWalletCount ?? 0;
      sharesByChannel.embed += row.sharesEmbedCount ?? 0;
      sharesByChannel.other += row.sharesOtherCount;

      const day = seriesMap.get(dateKey);
      if (day) {
        day.views += row.viewsCount;
        day.uniqueViews += row.uniqueViewsCount;
        day.claims += row.claimsCount;
        day.downloads += rowDownloads;
        day.shares += rowShares;
        day.verifies += row.verifiesCount;
        day.ctaClicks = (day.ctaClicks ?? 0) + rowCtaClicks;
      }
    }

    return {
      credentialId: credential.id,
      firstViewedAt: credential.firstViewedAt ? credential.firstViewedAt.toISOString() : null,
      claimedAt: credential.claimedAt ? credential.claimedAt.toISOString() : null,
      totals: {
        totalViews,
        totalUniqueViews,
        totalDownloads,
        totalShares,
        totalVerifies,
        totalCtaClicks,
        downloadsByFormat,
        sharesByChannel,
      },
      series: Array.from(seriesMap.values()),
    };
  }

  async exportWorkspaceAnalyticsCsv(
    organizationId: string,
    workspaceId: string,
    query: { from?: string; to?: string; achievementId?: string },
  ): Promise<{ filename: string; csv: string }> {
    const range = this.resolveDateRange(query.from, query.to);
    const achievementId = query.achievementId?.trim() || null;

    const rows = await this.analyticsRepository.listWorkspaceDailyRows({
      organizationId,
      workspaceId,
      achievementId,
      fromDateUtc: range.fromDateUtc,
      toDateUtc: range.toDateUtc,
    });

    const header = [
      "date",
      "credentialId",
      "recipientName",
      "achievementName",
      "claimedAt",
      "views",
      "uniqueViews",
      "claims",
      "downloadsPdf",
      "downloadsPng",
      "downloadsSvg",
      "downloadsJsonLd",
      "sharesLinkedin",
      "sharesCopyLink",
      "sharesOther",
      "verifies",
    ];

    const dataRows = rows.map((row) => [
      formatUtcDateKey(row.date),
      row.credentialId,
      row.credential.recipientName,
      row.credential.achievementName,
      row.credential.claimedAt ? row.credential.claimedAt.toISOString() : "",
      row.viewsCount,
      row.uniqueViewsCount,
      row.claimsCount,
      row.downloadsPdfCount,
      row.downloadsPngCount,
      row.downloadsSvgCount,
      row.downloadsJsonLdCount,
      row.sharesLinkedinCount,
      row.sharesCopyLinkCount,
      row.sharesOtherCount,
      row.verifiesCount,
    ]);

    return {
      filename: `credify-analytics-${range.fromKey}-to-${range.toKey}.csv`,
      csv: serializeCsvRows(header, dataRows),
    };
  }
}
