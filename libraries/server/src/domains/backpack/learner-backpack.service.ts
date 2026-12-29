import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import {
  RESERVED_LEARNER_USERNAMES,
  SLUG_REGEX,
  computeEffectiveCredentialStatus,
  isSafeBackpackOAuthReturnTo,
  type CredentialCryptosuiteKey,
  type CredentialStatusKey,
  type CredentialStatusMode,
  type DeriveSelectiveDisclosureResponseDto,
  type LearnerBackpackCredentialDto,
  type LearnerBackpackResponseDto,
  type LearnerExternalCredentialDto,
  type LearnerProfileSelfDto,
  type PublicLearnerCredentialCardDto,
  type PublicLearnerProfileDto,
} from "@credify/helpers";
import { PrismaService } from "../../database/prisma.service.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { LearnerExternalCredentialRepository } from "../../database/repositories/learner-external-credential.repository.js";
import { LearnerMagicLinkRepository } from "../../database/repositories/learner-magic-link.repository.js";
import {
  LearnerProfileRepository,
  type LearnerProfileSelfRecord,
} from "../../database/repositories/learner-profile.repository.js";
import { LearnerVisibilityRepository } from "../../database/repositories/learner-visibility.repository.js";
import { Obv3OAuthRepository } from "../../database/repositories/obv3-oauth.repository.js";
import type {
  RequestLearnerMagicLinkDto,
  SetLearnerCredentialVisibilityDto,
  UpdateLearnerProfileDto,
} from "../../dtos/backpack/backpack.dto.js";
import {
  CAPTCHA_VERIFIER_PORT,
  assertCaptchaVerified,
  type CaptchaVerifierPort,
} from "../../providers/auth/captcha-verifier.port.js";
import { CredentialStandardManager } from "../../providers/credentials/credential-standard.manager.js";
import {
  isEcdsaSd2023BaseProof,
  listDisclosablePointers,
  SelectiveDisclosurePointerError,
} from "../../providers/credentials/data-integrity-ecdsa-sd.util.js";
import { EmailService } from "../../providers/mail/email.service.js";
import { AnalyticsService } from "../analytics/analytics.service.js";
import { normalizeEmail } from "../auth/auth.crypto.js";
import { RateLimiterService } from "../auth/rate-limiter.service.js";
import { validateLearnerDidValue } from "../obv3-host/obv3-host-api.service.js";
import { Obv3OAuthService } from "../obv3-host/obv3-oauth.service.js";
import { PortalUrlService } from "../portal/portal-url.service.js";
import { PublicPortalService } from "../portal/public-portal.service.js";
import { LearnerJwtService } from "./learner-jwt.service.js";

const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
const RESERVED_USERNAME_SET = new Set<string>(RESERVED_LEARNER_USERNAMES);

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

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
  if (trimmed.startsWith("/api/storage/public/") || trimmed.startsWith("/api/public/orgs/")) {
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

function buildLearnerCardDeliverables(input: {
  id: string;
  revision: number;
  isRevoked: boolean;
  certificatePngKey: string | null;
  badgePngKey: string | null;
  certificateDesign: { widthPx: number; heightPx: number } | null;
  apiBase: string;
}): {
  previewImageUrl: string | null;
  hasCertificate: boolean;
  hasBadge: boolean;
  certificatePreviewUrl: string | null;
  badgePreviewUrl: string | null;
  primaryAspect: "landscape" | "portrait" | "square";
} {
  const hasCertificate = Boolean(input.certificatePngKey);
  const hasBadge = Boolean(input.badgePngKey);
  const encodedId = encodeURIComponent(input.id);

  const certificatePreviewUrl =
    !input.isRevoked && hasCertificate
      ? `${input.apiBase}/public/credentials/${encodedId}/preview?artifact=certificate&v=${input.revision}`
      : null;
  const badgePreviewUrl =
    !input.isRevoked && hasBadge
      ? `${input.apiBase}/public/credentials/${encodedId}/preview?artifact=badge&v=${input.revision}`
      : null;

  let primaryAspect: "landscape" | "portrait" | "square" = "landscape";
  if (!hasCertificate && hasBadge) {
    primaryAspect = "square";
  } else if (input.certificateDesign) {
    if (input.certificateDesign.heightPx > input.certificateDesign.widthPx) {
      primaryAspect = "portrait";
    } else if (input.certificateDesign.widthPx === input.certificateDesign.heightPx) {
      primaryAspect = "square";
    }
  }

  return {
    previewImageUrl: certificatePreviewUrl ?? badgePreviewUrl,
    hasCertificate,
    hasBadge,
    certificatePreviewUrl,
    badgePreviewUrl,
    primaryAspect,
  };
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
    @Optional()
    private readonly learnerExternalCredentialRepository?: LearnerExternalCredentialRepository,
    @Optional()
    private readonly obv3OAuthRepository?: Obv3OAuthRepository,
    @Optional()
    private readonly obv3OAuthService?: Obv3OAuthService,
    @Optional()
    private readonly credentialStandardManager?: CredentialStandardManager,
    @Optional()
    @Inject(CAPTCHA_VERIFIER_PORT)
    private readonly captchaVerifier?: CaptchaVerifierPort,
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
      learnerDid: record.learnerDid ?? null,
      isPublic: record.isPublic,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  async requestMagicLink(
    dto: RequestLearnerMagicLinkDto,
    clientIp?: string,
  ): Promise<{ sent: true; message: string }> {
    await assertCaptchaVerified(this.captchaVerifier, dto.captchaToken, clientIp);

    const normalizedEmail = normalizeEmail(dto.email);
    const emailHash = sha256Hex(normalizedEmail);

    let safeReturnTo: string | null = null;
    if (dto.returnTo !== undefined && dto.returnTo.length > 0) {
      if (!isSafeBackpackOAuthReturnTo(dto.returnTo)) {
        throw new BadRequestException(
          'returnTo must be a relative "/backpack/oauth/authorize?..." path.',
        );
      }
      safeReturnTo = dto.returnTo.trim();
    }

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

    const [hasCredentials, existingProfile, isValidOAuthClient] = await Promise.all([
      this.issuedCredentialRepository.hasNonTestForRecipientEmail(normalizedEmail),
      this.learnerProfileRepository.findActiveByEmail(normalizedEmail),
      dto.oauthClientId && this.obv3OAuthService
        ? this.obv3OAuthService.isRegisteredActiveClient(dto.oauthClientId.trim())
        : Promise.resolve(false),
    ]);

    // F028 §4.3: Allow brand-new learners signing in through a registered OB 3.0 OAuth client
    if (hasCredentials || existingProfile || isValidOAuthClient) {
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
      const verifyUrlObj = new URL(`${getCanonicalFrontendOrigin()}/backpack/verify`);
      verifyUrlObj.searchParams.set("token", rawToken);
      if (safeReturnTo) {
        verifyUrlObj.searchParams.set("returnTo", safeReturnTo);
      }
      const verifyUrl = verifyUrlObj.toString();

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
      if (owned) {
        const ownedEffective = computeEffectiveCredentialStatus({
          status: owned.status as CredentialStatusKey,
          validFrom: owned.validFrom,
          expiresAt: owned.expiresAt,
        });
        if (
          ownedEffective !== "REVOKED" &&
          ownedEffective !== "SUSPENDED" &&
          ownedEffective !== "NOT_YET_VALID"
        ) {
          await this.analyticsService.recordClaim(owned.id, now);
          await this.learnerVisibilityRepository.ensureVisibilityRow(profile.id, owned.id);
        }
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

    const [credentials, visibilities, externalRows] = await Promise.all([
      this.issuedCredentialRepository.listNonTestForRecipientEmail(profile.email),
      this.learnerVisibilityRepository.listByLearnerProfileId(profile.id),
      this.learnerExternalCredentialRepository
        ? this.learnerExternalCredentialRepository.listActiveByLearner(profile.id)
        : Promise.resolve([]),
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
      const statusMode = (cred.statusMode ?? "REVOCATION_ONLY") as CredentialStatusMode;
      const validFrom = cred.validFrom ?? cred.issuedAt;
      const effectiveStatus = computeEffectiveCredentialStatus({
        status,
        validFrom,
        expiresAt: cred.expiresAt,
      });
      const isContained =
        effectiveStatus === "REVOKED" ||
        effectiveStatus === "SUSPENDED" ||
        effectiveStatus === "NOT_YET_VALID";
      const portalOrigin =
        originByOrgId.get(cred.organizationId) ?? this.portalUrlService.getPlatformFrontendOrigin();
      const cryptosuite: CredentialCryptosuiteKey =
        cred.cryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : "eddsa-rdfc-2022";
      const signedDoc = asRecord(cred.signedPayloadJson);
      const canDeriveSelectiveDisclosure =
        !isContained && signedDoc !== null && isEcdsaSd2023BaseProof(signedDoc);
      const disclosablePointers =
        canDeriveSelectiveDisclosure && signedDoc ? listDisclosablePointers(signedDoc) : [];

      const deliverables = buildLearnerCardDeliverables({
        id: cred.id,
        revision: cred.revision,
        isRevoked: isContained,
        certificatePngKey: cred.certificatePngKey,
        badgePngKey: cred.badgePngKey,
        certificateDesign: cred.certificateDesign,
        apiBase,
      });

      return {
        id: cred.id,
        organizationId: cred.organizationId,
        issuerName: cred.organization.name,
        issuerLogoUrl: sanitizePublicProfileUrl(cred.organization.logoUrl),
        achievementName: cred.achievementName,
        achievementDescription: cred.achievementDescription,
        statusMode,
        status,
        effectiveStatus,
        cryptosuite,
        canDeriveSelectiveDisclosure,
        disclosablePointers,
        issuedAt: cred.issuedAt.toISOString(),
        validFrom: validFrom.toISOString(),
        expiresAt: cred.expiresAt ? cred.expiresAt.toISOString() : null,
        suspendedAt: cred.suspendedAt ? cred.suspendedAt.toISOString() : null,
        suspensionReason: cred.suspensionReason ?? null,
        portalUrl: this.portalUrlService.formatCredentialPortalUrl(portalOrigin, cred.publicCode),
        ...deliverables,
        isVisible: vis?.isVisible ?? false,
        sortOrder: vis?.sortOrder ?? 0,
      };
    });

    const externalCredentials: LearnerExternalCredentialDto[] = externalRows.map((ext) => {
      const rawDoc = ext.proofFormat === "DATA_INTEGRITY" ? asRecord(ext.rawPayloadJson) : null;
      const canDeriveSelectiveDisclosure = rawDoc !== null && isEcdsaSd2023BaseProof(rawDoc);
      const disclosablePointers =
        canDeriveSelectiveDisclosure && rawDoc ? listDisclosablePointers(rawDoc) : [];
      return {
        id: ext.id,
        credentialUri: ext.credentialUri,
        issuerId: ext.issuerId,
        issuerName: ext.issuerName,
        achievementName: ext.achievementName,
        proofFormat: ext.proofFormat === "VC_JWT" ? "VC_JWT" : "DATA_INTEGRITY",
        cryptosuite: ext.cryptosuite,
        recipientVerified: ext.recipientVerified,
        isVisible: ext.isVisible,
        canDeriveSelectiveDisclosure,
        disclosablePointers,
        validFrom: ext.validFrom ? ext.validFrom.toISOString() : null,
        validUntil: ext.validUntil ? ext.validUntil.toISOString() : null,
        sourceClientId: ext.sourceClientId,
        createdAt: ext.createdAt.toISOString(),
        updatedAt: ext.updatedAt.toISOString(),
      };
    });

    return {
      profile: this.toSelfDto(profile),
      credentials: items,
      externalCredentials,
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
      learnerDid?: string | null;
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
    if (dto.learnerDid !== undefined) {
      if (dto.learnerDid === null) {
        patch.learnerDid = null;
      } else {
        try {
          patch.learnerDid = validateLearnerDidValue(dto.learnerDid);
        } catch (err) {
          throw new BadRequestException(
            err instanceof Error ? err.message : "Invalid learner DID.",
          );
        }
      }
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

    const effectiveStatus = computeEffectiveCredentialStatus({
      status: credential.status as CredentialStatusKey,
      validFrom: credential.validFrom,
      expiresAt: credential.expiresAt,
    });
    const isContained =
      effectiveStatus === "REVOKED" ||
      effectiveStatus === "SUSPENDED" ||
      effectiveStatus === "NOT_YET_VALID";

    const updated = await this.learnerVisibilityRepository.upsertVisibility({
      learnerProfileId: profile.id,
      credentialId: credential.id,
      isVisible: dto.isVisible,
      sortOrder: dto.sortOrder,
    });

    if (dto.isVisible && !isContained) {
      await this.analyticsService.recordClaim(credential.id);
    }

    return {
      credentialId: updated.credentialId,
      isVisible: updated.isVisible,
      sortOrder: updated.sortOrder,
    };
  }

  async deleteExternalCredential(
    learnerProfileId: string,
    externalCredentialId: string,
  ): Promise<{ deleted: true }> {
    const profile = await this.learnerProfileRepository.findActiveById(learnerProfileId);
    if (!profile) {
      throw new UnauthorizedException("Learner profile not found.");
    }
    if (!this.learnerExternalCredentialRepository) {
      throw new NotFoundException("External credential not found.");
    }
    const deleted = await this.learnerExternalCredentialRepository.softDeleteAndScrubById(
      externalCredentialId,
      profile.id,
      new Date(),
    );
    if (!deleted) {
      throw new NotFoundException("Imported external credential not found.");
    }
    return { deleted: true };
  }

  private async runSelectiveDisclosureDerivation(
    baseDocument: Record<string, unknown>,
    selectivePointers: string[],
  ): Promise<DeriveSelectiveDisclosureResponseDto> {
    if (!isEcdsaSd2023BaseProof(baseDocument)) {
      throw new BadRequestException(
        'Selective disclosure derivation requires an "ecdsa-sd-2023" base proof (0xd9 0x5d 0x00).',
      );
    }

    const provider = this.credentialStandardManager?.getProvider("OBV3");
    if (!provider || !provider.deriveSelectiveDisclosure) {
      throw new BadRequestException("Selective disclosure derivation is not enabled.");
    }

    try {
      const derived = await provider.deriveSelectiveDisclosure(baseDocument, selectivePointers);
      return {
        derivedCredential: derived.derivedDocument,
        cryptosuite: derived.cryptosuite,
        revealedPointers: derived.revealedPointers,
        mandatoryPointers: derived.mandatoryPointers,
      };
    } catch (err) {
      if (err instanceof SelectiveDisclosurePointerError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }
  }

  async deriveOwnCredential(
    learnerProfileId: string,
    credentialId: string,
    selectivePointers: string[],
  ): Promise<DeriveSelectiveDisclosureResponseDto> {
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

    const effectiveStatus = computeEffectiveCredentialStatus({
      status: credential.status as CredentialStatusKey,
      validFrom: credential.validFrom,
      expiresAt: credential.expiresAt,
    });
    if (effectiveStatus === "REVOKED") {
      throw new ConflictException({
        code: "CREDENTIAL_REVOKED",
        message: "Selective disclosure is disabled for revoked credentials.",
      });
    }
    if (effectiveStatus === "SUSPENDED") {
      throw new ConflictException({
        code: "CREDENTIAL_SUSPENDED",
        message: "Selective disclosure is disabled while this credential is suspended.",
      });
    }
    if (effectiveStatus === "NOT_YET_VALID") {
      throw new ConflictException({
        code: "CREDENTIAL_NOT_YET_VALID",
        message:
          "Selective disclosure is disabled until this credential's validFrom timestamp is reached.",
      });
    }

    const baseDoc = asRecord(credential.signedPayloadJson);
    if (!baseDoc) {
      throw new BadRequestException("Credential does not have a JSON-LD payload.");
    }

    return this.runSelectiveDisclosureDerivation(baseDoc, selectivePointers);
  }

  async deriveExternalCredential(
    learnerProfileId: string,
    externalCredentialId: string,
    selectivePointers: string[],
  ): Promise<DeriveSelectiveDisclosureResponseDto> {
    const profile = await this.learnerProfileRepository.findActiveById(learnerProfileId);
    if (!profile) {
      throw new UnauthorizedException("Learner profile not found.");
    }
    if (!this.learnerExternalCredentialRepository) {
      throw new NotFoundException("Imported external credential not found.");
    }

    const external = await this.learnerExternalCredentialRepository.findActiveByIdForLearner(
      externalCredentialId,
      profile.id,
    );
    if (!external) {
      throw new NotFoundException("Imported external credential not found.");
    }

    const baseDoc =
      external.proofFormat === "DATA_INTEGRITY" ? asRecord(external.rawPayloadJson) : null;
    if (!baseDoc) {
      throw new BadRequestException(
        'Selective disclosure derivation requires a JSON-LD "ecdsa-sd-2023" base proof.',
      );
    }

    return this.runSelectiveDisclosureDerivation(baseDoc, selectivePointers);
  }

  async deleteProfile(learnerProfileId: string): Promise<{ deleted: true }> {
    const profile = await this.learnerProfileRepository.findActiveById(learnerProfileId);
    if (!profile) {
      throw new UnauthorizedException("Learner profile not found.");
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.learnerVisibilityRepository.deleteAllForProfile(profile.id, tx);
      if (this.learnerExternalCredentialRepository) {
        await this.learnerExternalCredentialRepository.softDeleteAndScrubAllForLearner(
          profile.id,
          now,
          tx,
        );
      }
      if (this.obv3OAuthRepository) {
        await this.obv3OAuthRepository.revokeAllForLearner(profile.id, now, tx);
      }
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
    const scopedWorkspaceId = hostContext.isCustomDomain ? (hostContext.workspaceId ?? null) : null;
    const rows = await this.learnerVisibilityRepository.listPublicVisibleForProfile({
      learnerProfileId: profile.id,
      verifiedEmail: profile.email,
      scopedOrganizationId: scopedOrgId,
      scopedWorkspaceId,
    });

    // Custom-domain zero-credential isolation (F012 §4.3, AC-7)
    if (hostContext.isCustomDomain && rows.length === 0) {
      throw new NotFoundException("Learner profile not found.");
    }

    const verifiedCustomHost = hostContext.isCustomDomain ? hostContext.hostname : null;
    const uniqueScopeKeys = Array.from(
      new Set(rows.map((r) => `${r.credential.organizationId}:${r.credential.workspaceId ?? ""}`)),
    );
    const originEntries = await Promise.all(
      uniqueScopeKeys.map(async (scopeKey) => {
        const [orgId, wsId] = scopeKey.split(":");
        return [
          scopeKey,
          await this.portalUrlService.resolvePortalOrigin(
            orgId!,
            verifiedCustomHost,
            wsId || null,
          ),
        ] as const;
      }),
    );
    const originByScopeKey = new Map(originEntries);
    const apiBase = getConfiguredApiBaseUrl();

    const credentials: PublicLearnerCredentialCardDto[] = rows.map(({ credential }) => {
      const effective = computeEffectiveCredentialStatus({
        status: credential.status as CredentialStatusKey,
        validFrom: credential.validFrom,
        expiresAt: credential.expiresAt,
      });
      const portalOrigin =
        originByScopeKey.get(`${credential.organizationId}:${credential.workspaceId ?? ""}`) ??
        this.portalUrlService.getPlatformFrontendOrigin();

      const deliverables = buildLearnerCardDeliverables({
        id: credential.id,
        revision: credential.revision,
        isRevoked: false,
        certificatePngKey: credential.certificatePngKey,
        badgePngKey: credential.badgePngKey,
        certificateDesign: credential.certificateDesign,
        apiBase,
      });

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
        portalUrl: this.portalUrlService.formatCredentialPortalUrl(
          portalOrigin,
          credential.publicCode,
        ),
        ...deliverables,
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
