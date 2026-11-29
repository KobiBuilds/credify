import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import {
  RESERVED_LEARNER_USERNAMES,
  SLUG_REGEX,
  type CredentialStatusKey,
  type LearnerBackpackCredentialDto,
  type LearnerBackpackResponseDto,
  type LearnerProfileSelfDto,
  type PublicLearnerCredentialCardDto,
  type PublicLearnerProfileDto,
} from "@credify/helpers";
import { PrismaService } from "../../database/prisma.service.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { LearnerMagicLinkRepository } from "../../database/repositories/learner-magic-link.repository.js";
import {
  LearnerProfileRepository,
  type LearnerProfileSelfRecord,
} from "../../database/repositories/learner-profile.repository.js";
import { LearnerVisibilityRepository } from "../../database/repositories/learner-visibility.repository.js";
import type {
  RequestLearnerMagicLinkDto,
  SetLearnerCredentialVisibilityDto,
  UpdateLearnerProfileDto,
} from "../../dtos/backpack/backpack.dto.js";
import { EmailService } from "../../providers/mail/email.service.js";
import { AnalyticsService } from "../analytics/analytics.service.js";
import { normalizeEmail } from "../auth/auth.crypto.js";
import { RateLimiterService } from "../auth/rate-limiter.service.js";
import { computeEffectiveCredentialStatus } from "../credentials/credentials.service.js";
import { PortalUrlService } from "../portal/portal-url.service.js";
import { PublicPortalService } from "../portal/public-portal.service.js";
import { LearnerJwtService } from "./learner-jwt.service.js";

const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
const RESERVED_USERNAME_SET = new Set<string>(RESERVED_LEARNER_USERNAMES);

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function getConfiguredApiBaseUrl(): string {
  return (process.env.API_BASE_URL?.trim() || "http://localhost:4000/api").replace(/\/+$/, "");
}

function getCanonicalFrontendOrigin(): string {
  return (
    process.env.FRONTEND_URL?.trim() ||
    process.env.MAIN_URL?.trim() ||
    "http://localhost:3000"
  ).replace(/\/+$/, "");
}

function validateLearnerProfileUrl(field: string, raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length > 2048) {
    throw new BadRequestException(`${field} must be at most 2048 characters.`);
  }
  const allowHttp = process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BadRequestException(`${field} must be a valid URL.`);
  }

  if (parsed.protocol === "https:") {
    return parsed.toString();
  }
  if (allowHttp && parsed.protocol === "http:") {
    return parsed.toString();
  }
  throw new BadRequestException(`${field} must use the https:// scheme.`);
}

function sanitizePublicProfileUrl(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("/api/storage/public/")) {
    return trimmed;
  }
  const allowHttp = process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || (allowHttp && parsed.protocol === "http:")) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function isPrismaUniqueError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

@Injectable()
export class LearnerBackpackService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly learnerProfileRepository: LearnerProfileRepository,
    private readonly learnerMagicLinkRepository: LearnerMagicLinkRepository,
    private readonly learnerVisibilityRepository: LearnerVisibilityRepository,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    private readonly emailService: EmailService,
    private readonly rateLimiter: RateLimiterService,
    private readonly learnerJwtService: LearnerJwtService,
    private readonly analyticsService: AnalyticsService,
    private readonly portalUrlService: PortalUrlService,
    private readonly publicPortalService: PublicPortalService,
  ) {}

  toSelfDto(record: LearnerProfileSelfRecord): LearnerProfileSelfDto {
    return {
      id: record.id,
      email: record.email,
      username: record.username,
      displayName: record.displayName,
      headline: record.headline,
      bio: record.bio,
      avatarUrl: record.avatarUrl,
      linkedinUrl: record.linkedinUrl,
      websiteUrl: record.websiteUrl,
      isPublic: record.isPublic,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  async requestMagicLink(
    dto: RequestLearnerMagicLinkDto,
  ): Promise<{ sent: true; message: string }> {
    const normalizedEmail = normalizeEmail(dto.email);
    const emailHash = sha256Hex(normalizedEmail);

    // Uniform pre-lookup rate limit preserving anti-enumeration (F012 §4.3, AC-5)
    const rl = await this.rateLimiter.consume(`learner-magic-link:email:${emailHash}`, 3, 900);
    if (!rl.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: "Too many sign-in link requests for this email. Please try again later.",
          retryAfterSeconds: rl.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const [hasCredentials, existingProfile] = await Promise.all([
      this.issuedCredentialRepository.hasNonTestForRecipientEmail(normalizedEmail),
      this.learnerProfileRepository.findActiveByEmail(normalizedEmail),
    ]);

    if (hasCredentials || existingProfile) {
      const rawToken = randomBytes(32).toString("base64url");
      const tokenHash = sha256Hex(rawToken);
      const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MS);

      await this.learnerMagicLinkRepository.createToken({
        email: normalizedEmail,
        tokenHash,
        contextCredentialId: dto.credentialId ?? null,
        expiresAt,
      });

      // Strictly anchor magic link to configured FRONTEND_URL (zero Origin/Host spoofing)
      const verifyUrl = `${getCanonicalFrontendOrigin()}/backpack/verify?token=${encodeURIComponent(rawToken)}`;
      const escapeHtml = (value: string): string =>
        value
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#39;");

      await this.emailService.send({
        to: normalizedEmail,
        subject: "Sign in to your Credential Backpack",
        text: `Click the link below to access your Credential Backpack (expires in 15 minutes):\n\n${verifyUrl}\n\nIf you did not request this email, you can safely ignore it.`,
        html: `<p>Click the link below to sign in to your Credential Backpack (expires in 15 minutes):</p><p><a href="${escapeHtml(verifyUrl)}">Open Credential Backpack</a></p><p style="font-size:12px;color:#64748b;">If you did not request this sign-in link, you can safely ignore this email.</p>`,
      });
    }

    return {
      sent: true,
      message: "If credentials exist for this email, a sign-in link has been sent.",
    };
  }

  async verifyMagicLink(rawToken: string): Promise<{
    profile: LearnerProfileSelfDto;
    token: string;
  }> {
    const tokenHash = sha256Hex(rawToken.trim());
    const now = new Date();
    const consumed = await this.learnerMagicLinkRepository.consumeByTokenHash(tokenHash, now);

    if (!consumed) {
      throw new UnauthorizedException("Magic sign-in link is invalid or has expired.");
    }

    const normalizedEmail = normalizeEmail(consumed.email);
    let profile = await this.learnerProfileRepository.findActiveByEmail(normalizedEmail);

    if (!profile) {
      const latestName =
        await this.issuedCredentialRepository.findLatestRecipientNameForEmail(normalizedEmail);
      const fallbackName = normalizedEmail.split("@")[0] || "Learner";
      const displayName = (latestName?.trim() || fallbackName).slice(0, 120);

      try {
        profile = await this.learnerProfileRepository.createFreshProfile({
          email: normalizedEmail,
          displayName,
          emailVerifiedAt: now,
        });
      } catch (err) {
        if (isPrismaUniqueError(err)) {
          profile = await this.learnerProfileRepository.findActiveByEmail(normalizedEmail);
        } else {
          throw err;
        }
      }
    }

    if (!profile) {
      throw new UnauthorizedException("Could not establish learner profile.");
    }

    if (consumed.contextCredentialId) {
      const owned = await this.issuedCredentialRepository.findNonTestByIdForRecipientEmail(
        consumed.contextCredentialId,
        normalizedEmail,
      );
      if (owned && owned.status !== "REVOKED") {
        await this.analyticsService.recordClaim(owned.id, now);
        await this.learnerVisibilityRepository.ensureVisibilityRow(profile.id, owned.id);
      }
    }

    const token = await this.learnerJwtService.signLearnerToken({
      id: profile.id,
      email: profile.email,
    });

    return {
      profile: this.toSelfDto(profile),
      token,
    };
  }

  async getActiveProfileById(learnerProfileId: string): Promise<LearnerProfileSelfRecord | null> {
    return this.learnerProfileRepository.findActiveById(learnerProfileId);
  }

  async getMyBackpack(learnerProfileId: string): Promise<LearnerBackpackResponseDto> {
    const profile = await this.learnerProfileRepository.findActiveById(learnerProfileId);
    if (!profile) {
      throw new UnauthorizedException("Learner profile not found.");
    }

    const [credentials, visibilities] = await Promise.all([
      this.issuedCredentialRepository.listNonTestForRecipientEmail(profile.email),
      this.learnerVisibilityRepository.listByLearnerProfileId(profile.id),
    ]);

    const visByCredId = new Map(visibilities.map((v) => [v.credentialId, v]));

    // Resolve portal origin once per unique organizationId (zero N+1)
    const uniqueOrgIds = Array.from(new Set(credentials.map((c) => c.organizationId)));
    const orgOriginEntries = await Promise.all(
      uniqueOrgIds.map(
        async (orgId) => [orgId, await this.portalUrlService.resolvePortalOrigin(orgId)] as const,
      ),
    );
    const originByOrgId = new Map(orgOriginEntries);
    const apiBase = getConfiguredApiBaseUrl();

    const items: LearnerBackpackCredentialDto[] = credentials.map((cred) => {
      const vis = visByCredId.get(cred.id);
      const status = cred.status as CredentialStatusKey;
      const effectiveStatus = computeEffectiveCredentialStatus(status, cred.expiresAt);
      const portalOrigin =
        originByOrgId.get(cred.organizationId) ?? this.portalUrlService.getPlatformFrontendOrigin();

      return {
        id: cred.id,
        organizationId: cred.organizationId,
        issuerName: cred.organization.name,
        issuerLogoUrl: sanitizePublicProfileUrl(cred.organization.logoUrl),
        achievementName: cred.achievementName,
        achievementDescription: cred.achievementDescription,
        status,
        effectiveStatus,
        issuedAt: cred.issuedAt.toISOString(),
        expiresAt: cred.expiresAt ? cred.expiresAt.toISOString() : null,
        portalUrl: this.portalUrlService.formatCredentialPortalUrl(portalOrigin, cred.id),
        previewImageUrl:
          status !== "REVOKED" && cred.pngKey
            ? `${apiBase}/public/credentials/${encodeURIComponent(cred.id)}/preview?v=${cred.revision}`
            : null,
        isVisible: vis?.isVisible ?? false,
        sortOrder: vis?.sortOrder ?? 0,
      };
    });

    return {
      profile: this.toSelfDto(profile),
      credentials: items,
    };
  }

  async updateProfile(
    learnerProfileId: string,
    dto: UpdateLearnerProfileDto,
  ): Promise<{ profile: LearnerProfileSelfDto }> {
    const existing = await this.learnerProfileRepository.findActiveById(learnerProfileId);
    if (!existing) {
      throw new UnauthorizedException("Learner profile not found.");
    }

    const patch: {
      username?: string | null;
      displayName?: string;
      headline?: string | null;
      bio?: string | null;
      avatarUrl?: string | null;
      linkedinUrl?: string | null;
      websiteUrl?: string | null;
      isPublic?: boolean;
    } = {};

    if (dto.username !== undefined) {
      if (dto.username === null) {
        patch.username = null;
      } else {
        const normalized = dto.username.trim().toLowerCase();
        if (!SLUG_REGEX.test(normalized)) {
          throw new BadRequestException(
            "username must be 3-63 lowercase letters, digits, or hyphens (cannot start or end with a hyphen).",
          );
        }
        if (RESERVED_USERNAME_SET.has(normalized)) {
          throw new BadRequestException(`username "${normalized}" is reserved.`);
        }
        const conflict = await this.learnerProfileRepository.findActiveByUsername(normalized);
        if (conflict && conflict.id !== existing.id) {
          throw new ConflictException({
            code: "USERNAME_TAKEN",
            message: `Username "${normalized}" is already taken.`,
          });
        }
        patch.username = normalized;
      }
    }

    if (dto.displayName !== undefined) {
      const cleaned = dto.displayName.trim();
      if (!cleaned) {
        throw new BadRequestException("displayName must not be empty.");
      }
      patch.displayName = cleaned.slice(0, 120);
    }

    if (dto.headline !== undefined) {
      patch.headline = dto.headline === null ? null : dto.headline.trim().slice(0, 160);
    }
    if (dto.bio !== undefined) {
      patch.bio = dto.bio === null ? null : dto.bio.trim().slice(0, 500);
    }
    if (dto.avatarUrl !== undefined) {
      patch.avatarUrl =
        dto.avatarUrl === null ? null : validateLearnerProfileUrl("avatarUrl", dto.avatarUrl);
    }
    if (dto.linkedinUrl !== undefined) {
      patch.linkedinUrl =
        dto.linkedinUrl === null ? null : validateLearnerProfileUrl("linkedinUrl", dto.linkedinUrl);
    }
    if (dto.websiteUrl !== undefined) {
      patch.websiteUrl =
        dto.websiteUrl === null ? null : validateLearnerProfileUrl("websiteUrl", dto.websiteUrl);
    }
    if (dto.isPublic !== undefined) {
      patch.isPublic = dto.isPublic;
    }

    try {
      const updated = await this.learnerProfileRepository.updateActiveProfile(existing.id, patch);
      return { profile: this.toSelfDto(updated) };
    } catch (err) {
      if (isPrismaUniqueError(err)) {
        throw new ConflictException({
          code: "USERNAME_TAKEN",
          message: "That username is already taken.",
        });
      }
      throw err;
    }
  }

  async setCredentialVisibility(
    learnerProfileId: string,
    credentialId: string,
    dto: SetLearnerCredentialVisibilityDto,
  ): Promise<{ credentialId: string; isVisible: boolean; sortOrder: number }> {
    const profile = await this.learnerProfileRepository.findActiveById(learnerProfileId);
    if (!profile) {
      throw new UnauthorizedException("Learner profile not found.");
    }

    const credential = await this.issuedCredentialRepository.findNonTestByIdForRecipientEmail(
      credentialId,
      profile.email,
    );
    if (!credential) {
      throw new NotFoundException("Credential not found in your backpack.");
    }

    const updated = await this.learnerVisibilityRepository.upsertVisibility({
      learnerProfileId: profile.id,
      credentialId: credential.id,
      isVisible: dto.isVisible,
      sortOrder: dto.sortOrder,
    });

    if (dto.isVisible && credential.status !== "REVOKED") {
      await this.analyticsService.recordClaim(credential.id);
    }

    return {
      credentialId: updated.credentialId,
      isVisible: updated.isVisible,
      sortOrder: updated.sortOrder,
    };
  }

  async deleteProfile(learnerProfileId: string): Promise<{ deleted: true }> {
    const profile = await this.learnerProfileRepository.findActiveById(learnerProfileId);
    if (!profile) {
      throw new UnauthorizedException("Learner profile not found.");
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.learnerVisibilityRepository.deleteAllForProfile(profile.id, tx);
      await this.learnerProfileRepository.softDeleteAndScrub(profile.id, now, tx);
    });

    return { deleted: true };
  }

  async getPublicProfile(
    rawUsername: string,
    effectiveHost: string | null,
  ): Promise<PublicLearnerProfileDto> {
    const normalizedUsername = rawUsername.trim().toLowerCase();
    if (!normalizedUsername || !SLUG_REGEX.test(normalizedUsername)) {
      throw new NotFoundException("Learner profile not found.");
    }

    const hostContext = await this.publicPortalService.resolveHostContext(effectiveHost);
    const profile =
      await this.learnerProfileRepository.findActivePublicByUsernameForLookup(normalizedUsername);
    if (!profile || !profile.username) {
      throw new NotFoundException("Learner profile not found.");
    }

    const scopedOrgId =
      hostContext.isCustomDomain && hostContext.issuer ? hostContext.issuer.id : null;
    const rows = await this.learnerVisibilityRepository.listPublicVisibleForProfile({
      learnerProfileId: profile.id,
      verifiedEmail: profile.email,
      scopedOrganizationId: scopedOrgId,
    });

    // Custom-domain zero-credential isolation (F012 §4.3, AC-7)
    if (hostContext.isCustomDomain && rows.length === 0) {
      throw new NotFoundException("Learner profile not found.");
    }

    const verifiedCustomHost = hostContext.isCustomDomain ? hostContext.hostname : null;
    const uniqueOrgIds = Array.from(new Set(rows.map((r) => r.credential.organizationId)));
    const originEntries = await Promise.all(
      uniqueOrgIds.map(
        async (orgId) =>
          [
            orgId,
            await this.portalUrlService.resolvePortalOrigin(orgId, verifiedCustomHost),
          ] as const,
      ),
    );
    const originByOrgId = new Map(originEntries);
    const apiBase = getConfiguredApiBaseUrl();

    const credentials: PublicLearnerCredentialCardDto[] = rows.map(({ credential }) => {
      const effective = computeEffectiveCredentialStatus(
        credential.status as CredentialStatusKey,
        credential.expiresAt,
      );
      const portalOrigin =
        originByOrgId.get(credential.organizationId) ??
        this.portalUrlService.getPlatformFrontendOrigin();

      return {
        id: credential.id,
        organizationId: credential.organizationId,
        issuerName: credential.organization.name,
        issuerLogoUrl: sanitizePublicProfileUrl(credential.organization.logoUrl),
        achievementName: credential.achievementName,
        achievementDescription: credential.achievementDescription,
        effectiveStatus: effective === "EXPIRED" ? "EXPIRED" : "ACTIVE",
        issuedAt: credential.issuedAt.toISOString(),
        expiresAt: credential.expiresAt ? credential.expiresAt.toISOString() : null,
        portalUrl: this.portalUrlService.formatCredentialPortalUrl(portalOrigin, credential.id),
        previewImageUrl: credential.pngKey
          ? `${apiBase}/public/credentials/${encodeURIComponent(credential.id)}/preview?v=${credential.revision}`
          : null,
      };
    });

    return {
      username: profile.username,
      displayName: profile.displayName,
      headline: profile.headline,
      bio: profile.bio,
      avatarUrl: sanitizePublicProfileUrl(profile.avatarUrl),
      linkedinUrl: sanitizePublicProfileUrl(profile.linkedinUrl),
      websiteUrl: sanitizePublicProfileUrl(profile.websiteUrl),
      isCustomDomain: hostContext.isCustomDomain,
      scopedIssuer: hostContext.isCustomDomain ? hostContext.issuer : null,
      credentials,
    };
  }
}
