import { hkdfSync, randomBytes, randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import { Redis } from "ioredis";
import { SignJWT, jwtVerify } from "jose";
import {
  AUDIT_ACTIONS,
  generatePrefixedId,
  trimTrailingSlashes,
  type CompleteLtiDeepLinkResponseDto,
  type CreateLmsCourseRuleResponseDto,
  type LmsCourseRuleDto,
  type LmsIssuanceEventDto,
  type LmsProviderId,
  type LmsRegistrationDto,
  type LtiDeepLinkSessionDto,
  type PaginatedLmsIssuanceEventsDto,
} from "@credify/helpers";
import { Prisma } from "../../database/generated/prisma/client.js";
import { AchievementRepository } from "../../database/repositories/achievement.repository.js";
import {
  LmsRepository,
  type LmsCourseRulePublicRecord,
  type LmsIssuanceEventRecord,
  type LmsRegistrationPublicRecord,
} from "../../database/repositories/lms.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import type {
  CompleteLtiDeepLinkDto,
  CreateLmsCourseRuleDto,
  CreateLmsRegistrationDto,
  ListLmsEventsQueryDto,
  UpdateLmsCourseRuleDto,
  UpdateLmsRegistrationDto,
} from "../../dtos/lms/lms.dto.js";
import { EncryptionService } from "../../providers/encryption/encryption.service.js";
import {
  EmailVerificationGateService,
  type EmailVerificationActorUser,
} from "../auth/email-verification-gate.service.js";
import { BillingService } from "../billing/billing.service.js";
import { createOrganizationSuspendedException } from "../billing/suspension.exceptions.js";
import { LmsProviderManager } from "../../providers/lms/lms-provider.manager.js";
import { B2bCredentialsService } from "../b2b/b2b-credentials.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { AsyncJobsService } from "../jobs/async-jobs.service.js";
import { PortalUrlService } from "../portal/portal-url.service.js";
import { RuntimeFlagsService } from "../runtime/runtime-flags.service.js";

const LTI_STATE_TTL_SECONDS = 600;
const LTI_NONCE_TTL_SECONDS = 600;
const LTI_DEEP_LINK_JWT_TTL_SECONDS = 15 * 60;
const LTI_DEEP_LINK_AUDIENCE = "credify-lti";
const LTI_DEEP_LINK_ISSUER = "credify";
const STALE_PROCESSING_MS = 2 * 60 * 1000;
const MAX_MEMORY_ENTRIES = 10_000;

interface StoredLtiOidcState {
  registrationId: string;
  nonce: string;
  targetLinkUri: string;
}

export interface LtiDeepLinkTokenPayload {
  type: "lti-deep-link";
  jti: string;
  registrationId: string;
  organizationId: string;
  workspaceId: string;
  deploymentId: string;
  contextId: string;
  contextTitle: string | null;
  deepLinkReturnUrl: string;
  deepLinkData: string | null;
  resourceLinkId: string | null;
  agsLineItemUrl: string | null;
}

export type LtiLaunchOutcome =
  | { kind: "redirect"; status: number; location: string }
  | {
      kind: "html";
      status: number;
      title: string;
      heading: string;
      message: string;
      detail?: string;
    };

export interface LmsWebhookOutcome {
  httpStatus: number;
  body: Record<string, unknown>;
}

export function buildLmsRegistrationKeyAad(organizationId: string, registrationId: string): string {
  return `org:${organizationId}:lms-registration:${registrationId}`;
}

export function buildLmsRuleSecretAad(organizationId: string, ruleId: string): string {
  return `org:${organizationId}:lms-rule:${ruleId}`;
}

function getApiBaseUrl(): string {
  return trimTrailingSlashes(process.env.API_BASE_URL?.trim() || "http://localhost:4000/api");
}

function getFrontendBaseUrl(): string {
  return trimTrailingSlashes(
    process.env.FRONTEND_URL?.trim() || process.env.MAIN_URL?.trim() || "http://localhost:3000",
  );
}

function allowPrivateLmsUrls(): boolean {
  return process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS?.trim() === "true";
}

function validateLmsEndpointUrl(raw: string, label: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BadRequestException(`${label} must be a valid URL.`);
  }
  const allowPrivate = allowPrivateLmsUrls();
  if (parsed.protocol !== "https:" && !(allowPrivate && parsed.protocol === "http:")) {
    throw new BadRequestException(`${label} must use https://.`);
  }
  return trimTrailingSlashes(parsed.toString());
}

function validateOptionalOrigin(raw: string | null | undefined, label: string): string | null {
  if (raw === undefined || raw === null || raw.trim().length === 0) {
    return null;
  }
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BadRequestException(`${label} must be a valid URL origin.`);
  }
  const allowPrivate = allowPrivateLmsUrls();
  if (parsed.protocol !== "https:" && !(allowPrivate && parsed.protocol === "http:")) {
    throw new BadRequestException(`${label} must use https://.`);
  }
  return parsed.origin;
}

function isInstructorOrAdminRole(roles: string[]): boolean {
  return roles.some((role) => {
    const normalized = role.toLowerCase();
    return (
      normalized.includes("instructor") ||
      normalized.includes("administrator") ||
      normalized.includes("contentdeveloper")
    );
  });
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return (
    raw
      .replace(/[\r\n]+/g, " ")
      .trim()
      .slice(0, 500) || "Unexpected LMS processing error."
  );
}

function asStringParam(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(value) && typeof value[0] === "string") {
    const trimmed = value[0].trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
}

@Injectable()
export class LmsConnectorService implements OnModuleDestroy {
  private readonly logger = new Logger(LmsConnectorService.name);
  private redis: Redis | null = null;
  private redisReady = false;

  // Bounded TTL-evicting in-memory fallbacks when Redis is disabled in unit tests
  private readonly memoryStates = new Map<
    string,
    { data: StoredLtiOidcState; expiresAtMs: number }
  >();
  private readonly memoryUsedNonces = new Map<string, number>();

  constructor(
    private readonly lmsRepository: LmsRepository,
    private readonly achievementRepository: AchievementRepository,
    private readonly lmsProviderManager: LmsProviderManager,
    private readonly encryptionService: EncryptionService,
    private readonly b2bCredentialsService: B2bCredentialsService,
    private readonly portalUrlService: PortalUrlService,
    @Optional() private readonly runtimeFlagsService?: RuntimeFlagsService,
    @Optional() private readonly asyncJobsService?: AsyncJobsService,
    @Optional() private readonly auditLogService?: AuditLogService,
    @Optional() private readonly billingService?: BillingService,
    @Optional() private readonly organizationRepository?: OrganizationRepository,
    @Optional() private readonly emailVerificationGate?: EmailVerificationGateService,
  ) {
    const redisUrl = process.env.REDIS_URL?.trim();
    const disableRedisInTests =
      process.env.NODE_ENV === "test" && !process.env.FORCE_REDIS_IN_TESTS;

    if (redisUrl && !disableRedisInTests) {
      try {
        const client = new Redis(redisUrl, {
          lazyConnect: true,
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectTimeout: 500,
          retryStrategy: (times: number) => Math.min(times * 500, 15_000),
        });
        client.on("ready", () => {
          this.redisReady = true;
        });
        client.on("close", () => {
          this.redisReady = false;
        });
        client.on("error", (err: Error) => {
          this.redisReady = false;
          this.logger.debug(`LMS Redis unavailable, using memory fallback: ${err.message}`);
        });
        this.redis = client;
        void client.connect().catch(() => {
          this.redisReady = false;
        });
      } catch {
        this.redis = null;
        this.redisReady = false;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.quit();
      } catch {
        this.redis.disconnect();
      }
      this.redis = null;
      this.redisReady = false;
    }
    this.memoryStates.clear();
    this.memoryUsedNonces.clear();
  }

  // --- HKDF-Isolated Deep Linking JWT (F016 §4.3, AC-3) ---

  private getDeepLinkJwtKey(): Uint8Array {
    const rawSecret = process.env.JWT_SECRET?.trim();
    if (!rawSecret || rawSecret.length < 32) {
      throw new Error("JWT_SECRET must be configured with at least 32 characters.");
    }
    const derived = hkdfSync("sha256", rawSecret, "credify-lti-deep-link", "hs256", 32);
    return new Uint8Array(derived);
  }

  async signDeepLinkSessionToken(
    payload: Omit<LtiDeepLinkTokenPayload, "type" | "jti">,
  ): Promise<string> {
    return new SignJWT({
      ...payload,
      type: "lti-deep-link",
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject(payload.registrationId)
      .setIssuer(LTI_DEEP_LINK_ISSUER)
      .setAudience(LTI_DEEP_LINK_AUDIENCE)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime(`${LTI_DEEP_LINK_JWT_TTL_SECONDS}s`)
      .sign(this.getDeepLinkJwtKey());
  }

  async verifyDeepLinkSessionToken(token: string): Promise<LtiDeepLinkTokenPayload> {
    try {
      const { payload } = await jwtVerify(token, this.getDeepLinkJwtKey(), {
        issuer: LTI_DEEP_LINK_ISSUER,
        audience: LTI_DEEP_LINK_AUDIENCE,
        algorithms: ["HS256"],
      });

      if (
        payload.type !== "lti-deep-link" ||
        typeof payload.jti !== "string" ||
        payload.jti.trim().length === 0 ||
        typeof payload.registrationId !== "string" ||
        typeof payload.organizationId !== "string" ||
        typeof payload.workspaceId !== "string" ||
        typeof payload.deploymentId !== "string" ||
        typeof payload.contextId !== "string" ||
        typeof payload.deepLinkReturnUrl !== "string"
      ) {
        throw new UnauthorizedException("Invalid LTI deep linking session token.");
      }

      return {
        type: "lti-deep-link",
        jti: payload.jti,
        registrationId: payload.registrationId,
        organizationId: payload.organizationId,
        workspaceId: payload.workspaceId,
        deploymentId: payload.deploymentId,
        contextId: payload.contextId,
        contextTitle: typeof payload.contextTitle === "string" ? payload.contextTitle : null,
        deepLinkReturnUrl: payload.deepLinkReturnUrl,
        deepLinkData: typeof payload.deepLinkData === "string" ? payload.deepLinkData : null,
        resourceLinkId: typeof payload.resourceLinkId === "string" ? payload.resourceLinkId : null,
        agsLineItemUrl: typeof payload.agsLineItemUrl === "string" ? payload.agsLineItemUrl : null,
      };
    } catch {
      throw new UnauthorizedException("Invalid or expired LTI deep linking session token.");
    }
  }

  assertTrustedDeepLinkReturnUrl(
    returnUrl: string,
    registration: {
      issuer: string;
      authLoginUrl: string;
      authTokenUrl: string;
      jwksUrl: string;
      platformInstanceOrigin?: string | null;
    },
  ): void {
    let parsed: URL;
    try {
      parsed = new URL(returnUrl.trim());
    } catch {
      throw new BadRequestException("Invalid deep_link_return_url.");
    }

    const allowPrivate = allowPrivateLmsUrls();
    if (parsed.protocol !== "https:" && !(allowPrivate && parsed.protocol === "http:")) {
      throw new BadRequestException("deep_link_return_url must use https://.");
    }

    const allowedOrigins = new Set<string>();
    for (const candidate of [
      registration.issuer,
      registration.authLoginUrl,
      registration.authTokenUrl,
      registration.jwksUrl,
      registration.platformInstanceOrigin,
    ]) {
      if (!candidate || !candidate.trim()) continue;
      try {
        allowedOrigins.add(new URL(candidate.trim()).origin.toLowerCase());
      } catch {
        // Ignore malformed optional origin values
      }
    }

    if (!allowedOrigins.has(parsed.origin.toLowerCase())) {
      throw new BadRequestException(
        `Deep linking return URL origin "${parsed.origin}" is not in the registration's trusted origin allowlist.`,
      );
    }
  }

  // --- Redis Single-Use State & Nonce Storage ---

  private pruneMemoryMaps(now: number): void {
    if (this.memoryStates.size > MAX_MEMORY_ENTRIES) {
      for (const [k, v] of this.memoryStates) {
        if (v.expiresAtMs <= now) this.memoryStates.delete(k);
      }
    }
    if (this.memoryUsedNonces.size > MAX_MEMORY_ENTRIES) {
      for (const [k, exp] of this.memoryUsedNonces) {
        if (exp <= now) this.memoryUsedNonces.delete(k);
      }
    }
  }

  private async saveOidcState(state: string, data: StoredLtiOidcState): Promise<void> {
    const key = `credify:lti:state:${state}`;
    if (this.redis && this.redisReady) {
      try {
        await this.redis.set(key, JSON.stringify(data), "EX", LTI_STATE_TTL_SECONDS);
        return;
      } catch (err) {
        this.logger.warn(
          `Redis SET failed for LTI state, falling back to memory: ${sanitizeErrorMessage(err)}`,
        );
      }
    }
    const now = Date.now();
    this.pruneMemoryMaps(now);
    this.memoryStates.set(key, {
      data,
      expiresAtMs: now + LTI_STATE_TTL_SECONDS * 1000,
    });
  }

  private async consumeOidcState(state: string): Promise<StoredLtiOidcState | null> {
    const key = `credify:lti:state:${state}`;
    if (this.redis && this.redisReady) {
      try {
        const raw = await this.redis.getdel(key);
        if (!raw) return null;
        return JSON.parse(raw) as StoredLtiOidcState;
      } catch (err) {
        this.logger.warn(
          `Redis GETDEL failed for LTI state, checking memory fallback: ${sanitizeErrorMessage(err)}`,
        );
      }
    }
    const entry = this.memoryStates.get(key);
    this.memoryStates.delete(key);
    if (!entry || entry.expiresAtMs <= Date.now()) {
      return null;
    }
    return entry.data;
  }

  private async claimSingleUseNonce(
    registrationId: string,
    tokenKey: string,
    ttlSeconds = LTI_NONCE_TTL_SECONDS,
  ): Promise<boolean> {
    const redisKey = `credify:lti:used-nonce:${registrationId}:${tokenKey}`;
    if (this.redis && this.redisReady) {
      try {
        const ok = await this.redis.set(redisKey, "1", "EX", ttlSeconds, "NX");
        return ok === "OK";
      } catch (err) {
        this.logger.warn(
          `Redis SET NX failed for LTI nonce, falling back to memory: ${sanitizeErrorMessage(err)}`,
        );
      }
    }
    const now = Date.now();
    this.pruneMemoryMaps(now);
    const existing = this.memoryUsedNonces.get(redisKey);
    if (existing && existing > now) {
      return false;
    }
    this.memoryUsedNonces.set(redisKey, now + ttlSeconds * 1000);
    return true;
  }

  private async isDeepLinkJtiConsumed(registrationId: string, jti: string): Promise<boolean> {
    const redisKey = `credify:lti:used-nonce:${registrationId}:dl-jti:${jti}`;
    if (this.redis && this.redisReady) {
      try {
        const exists = await this.redis.exists(redisKey);
        return exists === 1;
      } catch (err) {
        this.logger.warn(
          `Redis EXISTS failed for LTI deep-link jti, falling back to memory: ${sanitizeErrorMessage(err)}`,
        );
      }
    }
    const existing = this.memoryUsedNonces.get(redisKey);
    return Boolean(existing && existing > Date.now());
  }

  private async consumeDeepLinkJti(registrationId: string, jti: string): Promise<boolean> {
    return this.claimSingleUseNonce(registrationId, `dl-jti:${jti}`, LTI_DEEP_LINK_JWT_TTL_SECONDS);
  }

  // --- DTO Mappers ---

  toRegistrationDto(row: LmsRegistrationPublicRecord): LmsRegistrationDto {
    const apiBase = getApiBaseUrl();
    const encodedId = encodeURIComponent(row.id);
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      provider: row.provider as LmsProviderId,
      name: row.name,
      issuer: row.issuer,
      clientId: row.clientId,
      deploymentId: row.deploymentId,
      authLoginUrl: row.authLoginUrl,
      authTokenUrl: row.authTokenUrl,
      jwksUrl: row.jwksUrl,
      platformInstanceOrigin: row.platformInstanceOrigin,
      toolKeyKid: row.toolKeyKid,
      isActive: row.isActive,
      lastLaunchedAt: row.lastLaunchedAt ? row.lastLaunchedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      toolUrls: {
        oidcLoginUrl: `${apiBase}/lti/registrations/${encodedId}/login`,
        launchUrl: `${apiBase}/lti/launch`,
        deepLinkUrl: `${apiBase}/lti/deep-link`,
        jwksUrl: `${apiBase}/lti/registrations/${encodedId}/jwks.json`,
      },
    };
  }

  toRuleDto(row: LmsCourseRulePublicRecord): LmsCourseRuleDto {
    const apiBase = getApiBaseUrl();
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      registrationId: row.registrationId,
      achievementId: row.achievementId,
      contextId: row.contextId,
      contextTitle: row.contextTitle,
      resourceLinkId: row.resourceLinkId,
      minimumScorePct: row.minimumScorePct,
      agsLineItemUrl: row.agsLineItemUrl,
      isTest: row.isTest,
      sendRecipientEmail: row.sendRecipientEmail,
      isActive: row.isActive,
      webhookUrl: `${apiBase}/lms/webhooks/${encodeURIComponent(row.id)}`,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  toEventDto(row: LmsIssuanceEventRecord): LmsIssuanceEventDto {
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      registrationId: row.registrationId,
      ruleId: row.ruleId,
      triggerSource: row.triggerSource,
      externalEventId: row.externalEventId,
      lmsUserSub: row.lmsUserSub,
      recipientEmail: row.recipientEmail,
      recipientName: row.recipientName,
      status: row.status,
      scorePct: row.scorePct,
      credentialId: row.credentialId,
      errorMessage: row.errorMessage,
      processedAt: row.processedAt ? row.processedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // --- Public JWKS Endpoints ---

  async getPublicRegistrationJwks(registrationId: string): Promise<{
    keys: Array<Record<string, unknown>>;
  }> {
    const reg = await this.lmsRepository.findActiveRegistrationInternalById(registrationId);
    if (!reg) {
      throw new NotFoundException("LMS registration not found.");
    }
    return {
      keys: [reg.toolPublicKeyJwkJson as Record<string, unknown>],
    };
  }

  async getAggregatedPublicJwks(): Promise<{ keys: Array<Record<string, unknown>> }> {
    const keys = await this.lmsRepository.listActivePublicToolJwks(500);
    return { keys };
  }

  // --- Issuer Management CRUD ---

  async listRegistrations(
    organizationId: string,
    workspaceId: string,
  ): Promise<{ items: LmsRegistrationDto[] }> {
    const rows = await this.lmsRepository.listRegistrationsInWorkspace(organizationId, workspaceId);
    return { items: rows.map((r) => this.toRegistrationDto(r)) };
  }

  async createRegistration(
    organizationId: string,
    workspaceId: string,
    dto: CreateLmsRegistrationDto,
  ): Promise<LmsRegistrationDto> {
    if (this.billingService && typeof this.billingService.assertPlanLimit === "function") {
      await this.billingService.assertPlanLimit(organizationId, "lmsRegistrations", 1);
    }
    const provider = this.lmsProviderManager.getProvider(dto.provider ?? "lti-1.3");
    const issuer = validateLmsEndpointUrl(dto.issuer, "issuer");
    const authLoginUrl = validateLmsEndpointUrl(dto.authLoginUrl, "authLoginUrl");
    const authTokenUrl = validateLmsEndpointUrl(dto.authTokenUrl, "authTokenUrl");
    const jwksUrl = validateLmsEndpointUrl(dto.jwksUrl, "jwksUrl");
    const platformInstanceOrigin = validateOptionalOrigin(
      dto.platformInstanceOrigin,
      "platformInstanceOrigin",
    );

    const id = generatePrefixedId("lms");
    const { kid, publicKeyJwk, privateKeyPem } = await provider.generateRegistrationKeypair();
    const encryptedToolPrivateKey = await this.encryptionService.encrypt(
      privateKeyPem,
      buildLmsRegistrationKeyAad(organizationId, id),
    );

    try {
      const created = await this.lmsRepository.createRegistration({
        id,
        organizationId,
        workspaceId,
        provider: provider.id,
        name: dto.name.trim(),
        issuer,
        clientId: dto.clientId.trim(),
        deploymentId: dto.deploymentId?.trim() || null,
        authLoginUrl,
        authTokenUrl,
        jwksUrl,
        platformInstanceOrigin,
        toolKeyKid: kid,
        toolPublicKeyJwkJson: publicKeyJwk as Prisma.InputJsonValue,
        encryptedToolPrivateKey,
      });

      await this.auditLogService?.recordBestEffort({
        organizationId,
        workspaceId,
        action: AUDIT_ACTIONS.LMS_REGISTRATION_CREATED,
        resourceType: "lms_registration",
        resourceId: created.id,
        metadata: {
          provider: created.provider,
          name: created.name,
          issuer: created.issuer,
        },
      });

      return this.toRegistrationDto(created);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new ConflictException(
          "An active LMS registration with this issuer, clientId, and deploymentId already exists in this workspace.",
        );
      }
      throw err;
    }
  }

  async updateRegistration(
    organizationId: string,
    workspaceId: string,
    id: string,
    dto: UpdateLmsRegistrationDto,
  ): Promise<LmsRegistrationDto> {
    const existing = await this.lmsRepository.findRegistrationByIdInWorkspace(
      organizationId,
      workspaceId,
      id,
    );
    if (!existing) {
      throw new NotFoundException("LMS registration not found.");
    }

    try {
      const updated = await this.lmsRepository.updateRegistration(existing.id, {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.deploymentId !== undefined
          ? { deploymentId: dto.deploymentId?.trim() || null }
          : {}),
        ...(dto.authLoginUrl !== undefined
          ? { authLoginUrl: validateLmsEndpointUrl(dto.authLoginUrl, "authLoginUrl") }
          : {}),
        ...(dto.authTokenUrl !== undefined
          ? { authTokenUrl: validateLmsEndpointUrl(dto.authTokenUrl, "authTokenUrl") }
          : {}),
        ...(dto.jwksUrl !== undefined
          ? { jwksUrl: validateLmsEndpointUrl(dto.jwksUrl, "jwksUrl") }
          : {}),
        ...(dto.platformInstanceOrigin !== undefined
          ? {
              platformInstanceOrigin: validateOptionalOrigin(
                dto.platformInstanceOrigin,
                "platformInstanceOrigin",
              ),
            }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      });
      return this.toRegistrationDto(updated);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new ConflictException(
          "An active LMS registration with this issuer, clientId, and deploymentId already exists in this workspace.",
        );
      }
      throw err;
    }
  }

  async deleteRegistration(
    organizationId: string,
    workspaceId: string,
    id: string,
  ): Promise<{ deleted: true }> {
    const deleted = await this.lmsRepository.softDeleteRegistrationCascade(
      organizationId,
      workspaceId,
      id,
    );
    if (!deleted) {
      throw new NotFoundException("LMS registration not found.");
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.LMS_REGISTRATION_DELETED,
      resourceType: "lms_registration",
      resourceId: id,
      metadata: {},
    });

    return { deleted: true };
  }

  async listCourseRules(
    organizationId: string,
    workspaceId: string,
    registrationId?: string,
  ): Promise<{ items: LmsCourseRuleDto[] }> {
    const rows = await this.lmsRepository.listRulesInWorkspace(
      organizationId,
      workspaceId,
      registrationId,
    );
    return { items: rows.map((r) => this.toRuleDto(r)) };
  }

  async createCourseRule(
    organizationId: string,
    workspaceId: string,
    dto: CreateLmsCourseRuleDto,
    actorUser?: EmailVerificationActorUser | null,
  ): Promise<CreateLmsCourseRuleResponseDto> {
    this.emailVerificationGate?.assertCanSaveLiveEmailLmsRule(
      actorUser,
      dto.isTest ?? false,
      dto.sendRecipientEmail ?? true,
    );
    if (this.billingService && typeof this.billingService.assertPlanLimit === "function") {
      await this.billingService.assertPlanLimit(organizationId, "lmsCourseRules", 1);
    }
    const reg = await this.lmsRepository.findRegistrationByIdInWorkspace(
      organizationId,
      workspaceId,
      dto.registrationId,
    );
    if (!reg) {
      throw new NotFoundException("LMS registration not found in this workspace.");
    }

    const achievement = await this.achievementRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      dto.achievementId,
    );
    if (!achievement) {
      throw new NotFoundException("Credential achievement definition not found in this workspace.");
    }

    const agsLineItemUrl = dto.agsLineItemUrl?.trim()
      ? validateLmsEndpointUrl(dto.agsLineItemUrl, "agsLineItemUrl")
      : null;

    const ruleId = generatePrefixedId("lmr");
    const rawWebhookSecret = randomBytes(32).toString("hex");
    const encryptedWebhookSecret = await this.encryptionService.encrypt(
      rawWebhookSecret,
      buildLmsRuleSecretAad(organizationId, ruleId),
    );

    const created = await this.lmsRepository.createRule({
      id: ruleId,
      organizationId,
      workspaceId,
      registrationId: reg.id,
      achievementId: achievement.id,
      contextId: dto.contextId.trim(),
      contextTitle: dto.contextTitle?.trim() || null,
      resourceLinkId: dto.resourceLinkId?.trim() || null,
      minimumScorePct: dto.minimumScorePct ?? null,
      agsLineItemUrl,
      isTest: dto.isTest ?? false,
      sendRecipientEmail: dto.sendRecipientEmail ?? true,
      encryptedWebhookSecret,
    });

    const ruleDto = this.toRuleDto(created);
    return {
      rule: ruleDto,
      webhookUrl: ruleDto.webhookUrl,
      webhookSecret: rawWebhookSecret,
    };
  }

  async updateCourseRule(
    organizationId: string,
    workspaceId: string,
    id: string,
    dto: UpdateLmsCourseRuleDto,
    actorUser?: EmailVerificationActorUser | null,
  ): Promise<LmsCourseRuleDto> {
    const existing = await this.lmsRepository.findRuleByIdInWorkspace(
      organizationId,
      workspaceId,
      id,
    );
    if (!existing) {
      throw new NotFoundException("LMS course rule not found.");
    }

    const mergedIsTest = dto.isTest ?? existing.isTest;
    const mergedSendRecipientEmail = dto.sendRecipientEmail ?? existing.sendRecipientEmail;
    this.emailVerificationGate?.assertCanSaveLiveEmailLmsRule(
      actorUser,
      mergedIsTest,
      mergedSendRecipientEmail,
    );

    if (dto.achievementId !== undefined) {
      const achievement = await this.achievementRepository.findActiveByIdInWorkspace(
        organizationId,
        workspaceId,
        dto.achievementId,
      );
      if (!achievement) {
        throw new NotFoundException(
          "Credential achievement definition not found in this workspace.",
        );
      }
    }

    const updated = await this.lmsRepository.updateRule(existing.id, {
      ...(dto.achievementId !== undefined ? { achievementId: dto.achievementId } : {}),
      ...(dto.contextTitle !== undefined ? { contextTitle: dto.contextTitle?.trim() || null } : {}),
      ...(dto.resourceLinkId !== undefined
        ? { resourceLinkId: dto.resourceLinkId?.trim() || null }
        : {}),
      ...(dto.minimumScorePct !== undefined ? { minimumScorePct: dto.minimumScorePct } : {}),
      ...(dto.agsLineItemUrl !== undefined
        ? {
            agsLineItemUrl: dto.agsLineItemUrl?.trim()
              ? validateLmsEndpointUrl(dto.agsLineItemUrl, "agsLineItemUrl")
              : null,
          }
        : {}),
      ...(dto.isTest !== undefined ? { isTest: dto.isTest } : {}),
      ...(dto.sendRecipientEmail !== undefined
        ? { sendRecipientEmail: dto.sendRecipientEmail }
        : {}),
      ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
    });

    return this.toRuleDto(updated);
  }

  async rotateCourseRuleSecret(
    organizationId: string,
    workspaceId: string,
    id: string,
  ): Promise<CreateLmsCourseRuleResponseDto> {
    const existing = await this.lmsRepository.findRuleByIdInWorkspace(
      organizationId,
      workspaceId,
      id,
    );
    if (!existing) {
      throw new NotFoundException("LMS course rule not found.");
    }

    const rawWebhookSecret = randomBytes(32).toString("hex");
    const encryptedWebhookSecret = await this.encryptionService.encrypt(
      rawWebhookSecret,
      buildLmsRuleSecretAad(organizationId, existing.id),
    );

    const updated = await this.lmsRepository.updateRule(existing.id, {
      encryptedWebhookSecret,
    });
    const ruleDto = this.toRuleDto(updated);
    return {
      rule: ruleDto,
      webhookUrl: ruleDto.webhookUrl,
      webhookSecret: rawWebhookSecret,
    };
  }

  async deleteCourseRule(
    organizationId: string,
    workspaceId: string,
    id: string,
  ): Promise<{ deleted: true }> {
    const deleted = await this.lmsRepository.softDeleteRule(organizationId, workspaceId, id);
    if (!deleted) {
      throw new NotFoundException("LMS course rule not found.");
    }
    return { deleted: true };
  }

  async listIssuanceEvents(
    organizationId: string,
    workspaceId: string,
    query: ListLmsEventsQueryDto,
  ): Promise<PaginatedLmsIssuanceEventsDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const { items, total } = await this.lmsRepository.listEventsInWorkspace({
      organizationId,
      workspaceId,
      ruleId: query.ruleId,
      status: query.status,
      page,
      limit,
    });
    return {
      items: items.map((e) => this.toEventDto(e)),
      total,
      page,
      limit,
    };
  }

  // --- LTI 1.3 OIDC Third-Party Initiated Login (F016 §4.3) ---

  private validateTargetLinkUri(rawTarget: string | undefined): string {
    const apiBase = getApiBaseUrl();
    const allowedTargets = new Set([`${apiBase}/lti/launch`, `${apiBase}/lti/deep-link`]);
    const normalized = rawTarget
      ? trimTrailingSlashes(rawTarget.trim()) || `${apiBase}/lti/launch`
      : `${apiBase}/lti/launch`;
    if (!allowedTargets.has(normalized)) {
      throw new BadRequestException(
        `Invalid target_link_uri "${normalized}". Expected ${apiBase}/lti/launch or ${apiBase}/lti/deep-link.`,
      );
    }
    return normalized;
  }

  async initiateOidcLogin(
    params: Record<string, unknown>,
    explicitRegistrationId?: string,
  ): Promise<{ redirectUrl: string }> {
    await this.runtimeFlagsService?.assertFeatureEnabled("lms_auto_issuance_enabled");
    const loginHint = asStringParam(params.login_hint);
    if (!loginHint) {
      throw new BadRequestException("Missing required LTI OIDC login_hint parameter.");
    }

    const targetLinkUri = this.validateTargetLinkUri(asStringParam(params.target_link_uri));
    const ltiMessageHint = asStringParam(params.lti_message_hint);
    const rawIss = asStringParam(params.iss);
    const iss = rawIss ? trimTrailingSlashes(rawIss) : undefined;
    const clientId = asStringParam(params.client_id);
    const deploymentId = asStringParam(params.lti_deployment_id);

    let registration = explicitRegistrationId
      ? await this.lmsRepository.findActiveRegistrationInternalById(explicitRegistrationId)
      : null;

    if (explicitRegistrationId) {
      if (!registration) {
        throw new NotFoundException("Active LTI 1.3 registration not found.");
      }
      if (iss && trimTrailingSlashes(registration.issuer) !== iss) {
        throw new BadRequestException("OIDC login iss does not match the target LTI registration.");
      }
      if (clientId && registration.clientId !== clientId) {
        throw new BadRequestException(
          "OIDC login client_id does not match the target LTI registration.",
        );
      }
    } else {
      if (!iss) {
        throw new BadRequestException("Missing required LTI OIDC iss parameter.");
      }
      const matches = await this.lmsRepository.findActiveRegistrationsForOidcFallback({
        issuer: iss,
        clientId,
        deploymentId,
      });
      if (matches.length !== 1) {
        throw new BadRequestException(
          matches.length === 0
            ? "No active LTI 1.3 registration matched the provided iss/client_id."
            : "Multiple active LTI 1.3 registrations matched; configure the per-registration OIDC Login URL.",
        );
      }
      registration = matches[0]!;
    }

    const state = randomBytes(24).toString("base64url");
    const nonce = randomBytes(24).toString("base64url");
    await this.saveOidcState(state, {
      registrationId: registration.id,
      nonce,
      targetLinkUri,
    });

    const provider = this.lmsProviderManager.getProvider(registration.provider);
    return provider.buildOidcAuthRedirectUrl({
      authLoginUrl: registration.authLoginUrl,
      clientId: registration.clientId,
      targetLinkUri,
      loginHint,
      ltiMessageHint,
      state,
      nonce,
    });
  }

  // --- LTI 1.3 Launch & Dynamic Deep Linking Dispatch (Law #8 No-Throw) ---

  async handleLtiLaunch(
    body: Record<string, unknown>,
    expectedRoute: "launch" | "deep-link",
  ): Promise<LtiLaunchOutcome> {
    await this.runtimeFlagsService?.assertFeatureEnabled("lms_auto_issuance_enabled");
    try {
      const idToken = asStringParam(body.id_token);
      const state = asStringParam(body.state);

      if (!idToken || !state) {
        return {
          kind: "html",
          status: HttpStatus.BAD_REQUEST,
          title: "Invalid LTI Launch",
          heading: "Missing LTI Launch Parameters",
          message: "Your LMS did not provide the required id_token and state fields.",
        };
      }

      const storedState = await this.consumeOidcState(state);
      if (!storedState) {
        return {
          kind: "html",
          status: HttpStatus.UNAUTHORIZED,
          title: "Expired LTI Session",
          heading: "Launch Session Expired or Already Used",
          message:
            "This LTI launch state has expired or was already consumed. Please relaunch from your LMS course.",
        };
      }

      const apiBase = getApiBaseUrl();
      const expectedTargetUri = `${apiBase}/lti/${expectedRoute}`;
      if (storedState.targetLinkUri !== expectedTargetUri) {
        return {
          kind: "html",
          status: HttpStatus.UNAUTHORIZED,
          title: "LTI Target Mismatch",
          heading: "Launch Target URI Mismatch",
          message: "The LTI launch endpoint does not match the OIDC login target_link_uri.",
        };
      }

      const registration = await this.lmsRepository.findActiveRegistrationInternalById(
        storedState.registrationId,
      );
      if (!registration) {
        return {
          kind: "html",
          status: HttpStatus.NOT_FOUND,
          title: "Registration Inactive",
          heading: "LMS Integration Disabled",
          message: "This LTI 1.3 registration is no longer active.",
        };
      }

      if (
        this.organizationRepository &&
        typeof this.organizationRepository.findSuspensionStateById === "function"
      ) {
        const susp = await this.organizationRepository.findSuspensionStateById(
          registration.organizationId,
        );
        if (susp?.suspendedAt) {
          return {
            kind: "html",
            status: HttpStatus.FORBIDDEN,
            title: "Organization Suspended",
            heading: "Organization Suspended",
            message: "This organization has been suspended.",
          };
        }
      }

      if (this.billingService) {
        const entitlements = await this.billingService.getEffectiveEntitlements(
          registration.organizationId,
        );
        if (!entitlements.lms) {
          return {
            kind: "html",
            status: HttpStatus.FORBIDDEN,
            title: "LMS Integration Unavailable",
            heading: "LMS Integration Unavailable",
            message:
              "LMS integrations are not enabled on this organization's current plan. Please contact your institution administrator.",
          };
        }
      }

      const provider = this.lmsProviderManager.getProvider(registration.provider);
      const claims = await provider.verifyLaunchAssertion({
        idToken,
        issuer: registration.issuer,
        clientId: registration.clientId,
        jwksUrl: registration.jwksUrl,
        expectedNonce: storedState.nonce,
        expectedTargetLinkUri: storedState.targetLinkUri,
      });

      // Single-use nonce & jti replay lock (F016 §4.3 / AC-2)
      const nonceClaimed = await this.claimSingleUseNonce(registration.id, claims.nonce);
      if (!nonceClaimed) {
        return {
          kind: "html",
          status: HttpStatus.UNAUTHORIZED,
          title: "Replay Blocked",
          heading: "LTI Launch Replay Detected",
          message: "This LTI launch token has already been used.",
        };
      }
      if (claims.jti) {
        const jtiClaimed = await this.claimSingleUseNonce(registration.id, `jti:${claims.jti}`);
        if (!jtiClaimed) {
          return {
            kind: "html",
            status: HttpStatus.UNAUTHORIZED,
            title: "Replay Blocked",
            heading: "LTI Launch Replay Detected",
            message: "This LTI launch token identifier (jti) has already been used.",
          };
        }
      }

      // Atomically pin deploymentId on first cryptographically verified launch regardless of role (F016 §3.1)
      let effectiveDeploymentId = registration.deploymentId;
      if (effectiveDeploymentId === null) {
        const pinned = await this.lmsRepository.pinDeploymentIdIfNull(
          registration.id,
          claims.deploymentId,
        );
        if (pinned === 0) {
          const refreshed = await this.lmsRepository.findActiveRegistrationInternalById(
            registration.id,
          );
          if (!refreshed || refreshed.deploymentId !== claims.deploymentId) {
            return {
              kind: "html",
              status: HttpStatus.UNAUTHORIZED,
              title: "Deployment Mismatch",
              heading: "Unrecognized LTI Deployment",
              message: "The LMS deployment_id does not match this registration.",
            };
          }
          effectiveDeploymentId = refreshed.deploymentId;
        } else {
          effectiveDeploymentId = claims.deploymentId;
        }
      } else if (effectiveDeploymentId !== claims.deploymentId) {
        return {
          kind: "html",
          status: HttpStatus.UNAUTHORIZED,
          title: "Deployment Mismatch",
          heading: "Unrecognized LTI Deployment",
          message: "The LMS deployment_id does not match this registration.",
        };
      }

      await this.lmsRepository.touchLastLaunchedAt(registration.id);

      const isInstructor = isInstructorOrAdminRole(claims.roles);

      // 1. Deep Linking 2.0 Request (can arrive at either /api/lti/deep-link or /api/lti/launch)
      if (claims.messageType === "LtiDeepLinkingRequest") {
        if (!isInstructor) {
          return {
            kind: "html",
            status: HttpStatus.FORBIDDEN,
            title: "Instructor Role Required",
            heading: "Deep Linking Requires Instructor Access",
            message: "Only course instructors or administrators can configure Credify deep links.",
          };
        }

        if (!claims.deepLinkingSettings?.deepLinkReturnUrl) {
          return {
            kind: "html",
            status: HttpStatus.BAD_REQUEST,
            title: "Invalid Deep Linking Request",
            heading: "Missing Deep Linking Return URL",
            message: "The LMS deep linking launch did not include deep_link_return_url.",
          };
        }

        try {
          this.assertTrustedDeepLinkReturnUrl(
            claims.deepLinkingSettings.deepLinkReturnUrl,
            registration,
          );
        } catch {
          return {
            kind: "html",
            status: HttpStatus.BAD_REQUEST,
            title: "Untrusted Deep Linking Return URL",
            heading: "Untrusted Deep Linking Return URL",
            message:
              "The LMS deep_link_return_url origin does not match this registration's trusted origin allowlist.",
          };
        }

        const sessionJwt = await this.signDeepLinkSessionToken({
          registrationId: registration.id,
          organizationId: registration.organizationId,
          workspaceId: registration.workspaceId,
          deploymentId: effectiveDeploymentId,
          contextId: claims.context?.id ?? `course-${registration.id}`,
          contextTitle: claims.context?.title ?? claims.context?.label ?? null,
          deepLinkReturnUrl: claims.deepLinkingSettings.deepLinkReturnUrl,
          deepLinkData: claims.deepLinkingSettings.data,
          resourceLinkId: claims.resourceLink?.id ?? null,
          agsLineItemUrl: claims.agsEndpoint?.lineitem ?? null,
        });

        const frontendBase = getFrontendBaseUrl();
        return {
          kind: "redirect",
          status: HttpStatus.SEE_OTHER,
          location: `${frontendBase}/lti/deep-link#session=${encodeURIComponent(sessionJwt)}`,
        };
      }

      // 2. Learner / Resource Link Request (LtiResourceLinkRequest)
      const rule = await this.lmsRepository.findActiveRuleForLaunch({
        registrationId: registration.id,
        customRuleId: claims.custom.credify_rule_id ?? null,
        contextId: claims.context?.id ?? null,
        resourceLinkId: claims.resourceLink?.id ?? null,
      });

      if (!rule) {
        return {
          kind: "html",
          status: HttpStatus.OK,
          title: "Credential Not Configured",
          heading: isInstructor ? "Course Credential Rule Not Configured" : "Credential Pending",
          message: isInstructor
            ? "No active Credify course rule matches this LMS resource link yet. Configure a rule in Credify Dashboard -> LMS (LTI 1.3) or via Deep Linking."
            : "Your instructor has not finished configuring the credential for this course yet.",
        };
      }

      if (!claims.email) {
        return {
          kind: "html",
          status: HttpStatus.BAD_REQUEST,
          title: "Missing Learner Email",
          heading: "Email Required for Credential Issuance",
          message:
            "Your LMS did not share your email address with Credify. Please contact your LMS administrator to enable email claims for this LTI 1.3 tool.",
        };
      }

      const recipientEmail = claims.email.toLowerCase();
      const recipientName = claims.name;
      const externalEventId = claims.jti ?? claims.nonce;

      // Fast path: if already ISSUED for (ruleId, sub), redirect immediately
      const existingBefore = await this.lmsRepository.findEventByRuleAndUser(rule.id, claims.sub);
      if (existingBefore?.status === "ISSUED" && existingBefore.credentialId) {
        const portalUrl = await this.portalUrlService.buildCredentialPortalUrl(
          registration.organizationId,
          existingBefore.credentialId,
        );
        return {
          kind: "redirect",
          status: HttpStatus.SEE_OTHER,
          location: `${portalUrl}?embed=1`,
        };
      }

      // Optional AGS 2.0 Score Verification
      let scorePct: number | null = null;
      if (rule.minimumScorePct !== null) {
        const lineItemUrl = rule.agsLineItemUrl ?? claims.agsEndpoint?.lineitem ?? null;
        if (!lineItemUrl) {
          await this.lmsRepository.upsertSkippedScoreEvent({
            organizationId: registration.organizationId,
            workspaceId: registration.workspaceId,
            registrationId: registration.id,
            ruleId: rule.id,
            triggerSource: "LTI_LAUNCH",
            externalEventId,
            lmsUserSub: claims.sub,
            recipientEmail,
            recipientName,
            scorePct: null,
            errorMessage: "Minimum score is configured, but no AGS lineitem URL was available.",
          });
          return {
            kind: "html",
            status: HttpStatus.OK,
            title: "Completion Required",
            heading: "Course Completion Threshold Not Yet Met",
            message: `This credential requires a minimum score of ${rule.minimumScorePct}%, and no gradebook score is currently available.`,
          };
        }

        const privateKeyPem = await this.encryptionService.decrypt(
          registration.encryptedToolPrivateKey,
          buildLmsRegistrationKeyAad(registration.organizationId, registration.id),
        );

        scorePct = await provider.fetchLearnerScorePct({
          issuer: registration.issuer,
          authLoginUrl: registration.authLoginUrl,
          authTokenUrl: registration.authTokenUrl,
          jwksUrl: registration.jwksUrl,
          platformInstanceOrigin: registration.platformInstanceOrigin,
          configuredLineItemUrl: rule.agsLineItemUrl,
          lineItemUrl,
          clientId: registration.clientId,
          toolKeyKid: registration.toolKeyKid,
          toolPrivateKeyPem: privateKeyPem,
          lmsUserSub: claims.sub,
        });

        if (scorePct === null || scorePct < rule.minimumScorePct) {
          await this.lmsRepository.upsertSkippedScoreEvent({
            organizationId: registration.organizationId,
            workspaceId: registration.workspaceId,
            registrationId: registration.id,
            ruleId: rule.id,
            triggerSource: "LTI_LAUNCH",
            externalEventId,
            lmsUserSub: claims.sub,
            recipientEmail,
            recipientName,
            scorePct,
            errorMessage:
              scorePct === null
                ? `Learner has no recorded grade yet (requires >= ${rule.minimumScorePct}%).`
                : `Learner score ${scorePct.toFixed(1)}% is below required ${rule.minimumScorePct}%.`,
          });
          return {
            kind: "html",
            status: HttpStatus.OK,
            title: "Keep Going",
            heading: "Minimum Score Not Yet Reached",
            message:
              scorePct === null
                ? `A minimum score of ${rule.minimumScorePct}% is required before this credential can be issued.`
                : `Your current score is ${scorePct.toFixed(1)}%. Reach at least ${rule.minimumScorePct}% to claim your credential.`,
          };
        }
      }

      // Atomic (ruleId, lmsUserSub) PROCESSING lock preventing concurrent double-issuance (F016 AC-4)
      const lockResult = await this.acquireIssuanceLock({
        organizationId: registration.organizationId,
        workspaceId: registration.workspaceId,
        registrationId: registration.id,
        ruleId: rule.id,
        triggerSource: "LTI_LAUNCH",
        externalEventId,
        lmsUserSub: claims.sub,
        recipientEmail,
        recipientName,
        scorePct,
      });

      if (lockResult.state === "already_issued") {
        const portalUrl = await this.portalUrlService.buildCredentialPortalUrl(
          registration.organizationId,
          lockResult.credentialId,
        );
        return {
          kind: "redirect",
          status: HttpStatus.SEE_OTHER,
          location: `${portalUrl}?embed=1`,
        };
      }

      if (lockResult.state === "in_progress") {
        return {
          kind: "html",
          status: HttpStatus.OK,
          title: "Issuing Credential",
          heading: "Issuing Your Credential",
          message:
            "Your credential is currently being signed. Please refresh this page in a moment.",
        };
      }

      let lmsJobId: string | null = null;
      if (this.asyncJobsService) {
        const created = await this.asyncJobsService
          .createJob({
            organizationId: registration.organizationId,
            workspaceId: registration.workspaceId,
            type: "LMS_ISSUANCE",
            status: "RUNNING",
            isTest: rule.isTest,
            resourceType: "lms_event",
            resourceId: `${rule.id}:${claims.sub}`,
            title: `LTI Issuance — ${rule.contextTitle ?? rule.contextId}`,
            progressCurrent: 0,
            progressTotal: 1,
            metadataJson: {
              triggerSource: "LTI_LAUNCH",
              ruleId: rule.id,
              contextId: rule.contextId,
            },
          })
          .catch(() => null);
        lmsJobId = created?.id ?? null;
      }

      try {
        const issued = await this.issueCredentialForRule({
          organizationId: registration.organizationId,
          workspaceId: registration.workspaceId,
          rule,
          lmsUserSub: claims.sub,
          recipientName,
          recipientEmail,
        });

        await this.lmsRepository.finalizeEvent(rule.id, claims.sub, {
          status: "ISSUED",
          credentialId: issued.id,
          scorePct,
          errorMessage: null,
          processedAt: new Date(),
        });

        if (lmsJobId && this.asyncJobsService) {
          await this.asyncJobsService
            .recordStep(lmsJobId, "signed", "ok", `Issued credential ${issued.id} via LTI launch.`)
            .catch(() => undefined);
          await this.asyncJobsService
            .markSucceeded(lmsJobId, {
              progressCurrent: 1,
              progressTotal: 1,
              message: "LTI auto-issuance completed.",
              metadataJson: {
                triggerSource: "LTI_LAUNCH",
                ruleId: rule.id,
                credentialId: issued.id,
              },
            })
            .catch(() => undefined);
        }

        return {
          kind: "redirect",
          status: HttpStatus.SEE_OTHER,
          location: `${issued.portalUrl}?embed=1`,
        };
      } catch (issueErr) {
        const msg = sanitizeErrorMessage(issueErr);
        this.logger.warn(`LTI auto-issuance failed for rule ${rule.id}: ${msg}`);
        await this.lmsRepository.finalizeEvent(rule.id, claims.sub, {
          status: "FAILED",
          errorMessage: msg,
          scorePct,
          processedAt: new Date(),
        });
        if (lmsJobId && this.asyncJobsService) {
          await this.asyncJobsService
            .markFailed(lmsJobId, msg, { progressCurrent: 0, failedCount: 1 })
            .catch(() => undefined);
        }
        return {
          kind: "html",
          status: HttpStatus.OK,
          title: "Issuance Unavailable",
          heading: "Unable to Issue Credential Right Now",
          message:
            "We could not complete your credential issuance at this moment. Please try again later or contact your course administrator.",
        };
      }
    } catch (err) {
      const msg = sanitizeErrorMessage(err);
      this.logger.warn(`LTI 1.3 launch failed: ${msg}`);
      return {
        kind: "html",
        status: HttpStatus.UNAUTHORIZED,
        title: "LTI Launch Failed",
        heading: "Could Not Verify LMS Launch",
        message: "We could not authenticate your LTI 1.3 launch request.",
      };
    }
  }

  // --- Deep Linking Completion API ---

  async getDeepLinkSession(bearerToken: string): Promise<LtiDeepLinkSessionDto> {
    await this.runtimeFlagsService?.assertFeatureEnabled("lms_auto_issuance_enabled");
    const claims = await this.verifyDeepLinkSessionToken(bearerToken);
    if (await this.isDeepLinkJtiConsumed(claims.registrationId, claims.jti)) {
      throw new UnauthorizedException("LTI deep linking session has already been completed.");
    }
    const registration = await this.lmsRepository.findRegistrationByIdInWorkspace(
      claims.organizationId,
      claims.workspaceId,
      claims.registrationId,
    );
    if (!registration || !registration.isActive) {
      throw new NotFoundException("LTI 1.3 registration is no longer active.");
    }
    if (
      this.organizationRepository &&
      typeof this.organizationRepository.findSuspensionStateById === "function"
    ) {
      const susp = await this.organizationRepository.findSuspensionStateById(claims.organizationId);
      if (susp?.suspendedAt) {
        throw createOrganizationSuspendedException();
      }
    }
    this.assertTrustedDeepLinkReturnUrl(claims.deepLinkReturnUrl, registration);

    const [achievements, existingRules] = await Promise.all([
      this.achievementRepository.listInWorkspace(claims.organizationId, claims.workspaceId),
      this.lmsRepository.listRulesInWorkspace(
        claims.organizationId,
        claims.workspaceId,
        registration.id,
      ),
    ]);

    return {
      registrationId: registration.id,
      registrationName: registration.name,
      organizationId: claims.organizationId,
      workspaceId: claims.workspaceId,
      contextId: claims.contextId,
      contextTitle: claims.contextTitle,
      deepLinkReturnUrl: claims.deepLinkReturnUrl,
      achievements: achievements.map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description,
        achievementType: a.achievementType ?? null,
        hasCertificate: Boolean(a.certificateDesign && a.certificateDesign.deletedAt === null),
        hasBadge: Boolean(a.badgeDesign && a.badgeDesign.deletedAt === null),
      })),
      existingRules: existingRules
        .filter((r) => r.contextId === claims.contextId)
        .map((r) => this.toRuleDto(r)),
    };
  }

  async completeDeepLink(
    bearerToken: string,
    dto: CompleteLtiDeepLinkDto,
  ): Promise<CompleteLtiDeepLinkResponseDto> {
    await this.runtimeFlagsService?.assertFeatureEnabled("lms_auto_issuance_enabled");
    const claims = await this.verifyDeepLinkSessionToken(bearerToken);
    const registration = await this.lmsRepository.findActiveRegistrationInternalById(
      claims.registrationId,
    );
    if (!registration) {
      throw new NotFoundException("LTI 1.3 registration is no longer active.");
    }
    if (
      this.organizationRepository &&
      typeof this.organizationRepository.findSuspensionStateById === "function"
    ) {
      const susp = await this.organizationRepository.findSuspensionStateById(claims.organizationId);
      if (susp?.suspendedAt) {
        throw createOrganizationSuspendedException();
      }
    }

    this.assertTrustedDeepLinkReturnUrl(claims.deepLinkReturnUrl, registration);

    const achievement = await this.achievementRepository.findActiveByIdInWorkspace(
      claims.organizationId,
      claims.workspaceId,
      dto.achievementId,
    );
    if (!achievement) {
      throw new NotFoundException("Credential achievement definition not found in this workspace.");
    }

    const jtiClaimed = await this.consumeDeepLinkJti(registration.id, claims.jti);
    if (!jtiClaimed) {
      throw new UnauthorizedException("LTI deep linking session has already been completed.");
    }

    const createdRuleRes = await this.createCourseRule(claims.organizationId, claims.workspaceId, {
      registrationId: registration.id,
      achievementId: achievement.id,
      contextId: claims.contextId,
      contextTitle: claims.contextTitle,
      resourceLinkId: claims.resourceLinkId,
      minimumScorePct: dto.minimumScorePct ?? null,
      agsLineItemUrl: claims.agsLineItemUrl,
      isTest: dto.isTest ?? false,
      sendRecipientEmail: dto.sendRecipientEmail ?? true,
    });

    const privateKeyPem = await this.encryptionService.decrypt(
      registration.encryptedToolPrivateKey,
      buildLmsRegistrationKeyAad(registration.organizationId, registration.id),
    );

    const apiBase = getApiBaseUrl();
    const provider = this.lmsProviderManager.getProvider(registration.provider);
    const { jwt } = await provider.signDeepLinkingResponse({
      clientId: registration.clientId,
      issuer: registration.issuer,
      deploymentId: claims.deploymentId,
      toolKeyKid: registration.toolKeyKid,
      toolPrivateKeyPem: privateKeyPem,
      deepLinkReturnUrl: claims.deepLinkReturnUrl,
      data: claims.deepLinkData,
      contentItems: [
        {
          type: "ltiResourceLink",
          title: dto.title?.trim() || `${achievement.name} — Claim Credential`,
          url: `${apiBase}/lti/launch`,
          custom: {
            credify_rule_id: createdRuleRes.rule.id,
          },
        },
      ],
    });

    return {
      rule: createdRuleRes.rule,
      deepLinkReturnUrl: claims.deepLinkReturnUrl,
      jwt,
    };
  }

  // --- Law #8 No-Throw Inbound LMS Completion Webhook (F016 §4.3, AC-5) ---

  async handleCompletionWebhook(
    ruleId: string,
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
  ): Promise<LmsWebhookOutcome> {
    try {
      if (
        this.runtimeFlagsService &&
        !(await this.runtimeFlagsService.isEnabled("lms_auto_issuance_enabled"))
      ) {
        return {
          httpStatus: HttpStatus.SERVICE_UNAVAILABLE,
          body: {
            received: false,
            status: "feature_disabled",
            code: "FEATURE_DISABLED",
            flag: "lms_auto_issuance_enabled",
            retryable: true,
          },
        };
      }

      const rule = await this.lmsRepository.findActiveRuleWithRegistrationForWebhook(ruleId);
      if (!rule) {
        return {
          httpStatus: HttpStatus.NOT_FOUND,
          body: { received: false, error: "LMS course rule not found or inactive." },
        };
      }

      if (
        this.organizationRepository &&
        typeof this.organizationRepository.findSuspensionStateById === "function"
      ) {
        const susp = await this.organizationRepository.findSuspensionStateById(rule.organizationId);
        if (susp?.suspendedAt) {
          return {
            httpStatus: HttpStatus.FORBIDDEN,
            body: {
              received: false,
              code: "ORGANIZATION_SUSPENDED",
              error: "This organization has been suspended.",
            },
          };
        }
      }

      if (this.billingService) {
        const entitlements = await this.billingService.getEffectiveEntitlements(
          rule.organizationId,
        );
        if (!entitlements.lms) {
          return {
            httpStatus: HttpStatus.FORBIDDEN,
            body: {
              received: false,
              code: "PLAN_ENTITLEMENT_REQUIRED",
              entitlement: "lms",
              error: "LMS integrations are not enabled on this organization's current plan.",
            },
          };
        }
      }

      if (!rawBody || rawBody.length === 0) {
        return {
          httpStatus: HttpStatus.BAD_REQUEST,
          body: { received: false, error: "Missing raw webhook request body." },
        };
      }

      const webhookSecret = await this.encryptionService.decrypt(
        rule.encryptedWebhookSecret,
        buildLmsRuleSecretAad(rule.organizationId, rule.id),
      );

      const provider = this.lmsProviderManager.getProvider(rule.registration.provider);
      let payload;
      try {
        payload = provider.verifyCompletionWebhook({
          rawBody,
          signatureHeader,
          webhookSecret,
        });
      } catch (verifyErr) {
        return {
          httpStatus: HttpStatus.BAD_REQUEST,
          body: { received: false, error: sanitizeErrorMessage(verifyErr) },
        };
      }

      if (payload.contextId && payload.contextId !== rule.contextId) {
        return {
          httpStatus: HttpStatus.BAD_REQUEST,
          body: {
            received: false,
            error: `Payload contextId "${payload.contextId}" does not match rule contextId.`,
          },
        };
      }

      // Check minimumScorePct when configured on the rule
      if (
        rule.minimumScorePct !== null &&
        (payload.scorePct === undefined ||
          payload.scorePct === null ||
          payload.scorePct < rule.minimumScorePct)
      ) {
        await this.lmsRepository.upsertSkippedScoreEvent({
          organizationId: rule.organizationId,
          workspaceId: rule.workspaceId,
          registrationId: rule.registrationId,
          ruleId: rule.id,
          triggerSource: "WEBHOOK",
          externalEventId: payload.eventId,
          lmsUserSub: payload.lmsUserSub,
          recipientEmail: payload.recipientEmail,
          recipientName: payload.recipientName,
          scorePct: payload.scorePct ?? null,
          errorMessage: `Webhook score ${payload.scorePct ?? "null"} is below required ${rule.minimumScorePct}%.`,
        });
        return {
          httpStatus: HttpStatus.OK,
          body: {
            received: true,
            status: "SKIPPED_SCORE",
            scorePct: payload.scorePct ?? null,
          },
        };
      }

      const lockResult = await this.acquireIssuanceLock({
        organizationId: rule.organizationId,
        workspaceId: rule.workspaceId,
        registrationId: rule.registrationId,
        ruleId: rule.id,
        triggerSource: "WEBHOOK",
        externalEventId: payload.eventId,
        lmsUserSub: payload.lmsUserSub,
        recipientEmail: payload.recipientEmail,
        recipientName: payload.recipientName,
        scorePct: payload.scorePct ?? null,
      });

      if (lockResult.state === "already_issued") {
        return {
          httpStatus: HttpStatus.OK,
          body: {
            received: true,
            duplicate: true,
            status: "ISSUED",
            credentialId: lockResult.credentialId,
          },
        };
      }

      if (lockResult.state === "in_progress") {
        return {
          httpStatus: HttpStatus.ACCEPTED,
          body: {
            received: true,
            status: "PROCESSING",
          },
        };
      }

      let webhookLmsJobId: string | null = null;
      if (this.asyncJobsService) {
        const created = await this.asyncJobsService
          .createJob({
            organizationId: rule.organizationId,
            workspaceId: rule.workspaceId,
            type: "LMS_ISSUANCE",
            status: "RUNNING",
            isTest: rule.isTest,
            resourceType: "lms_event",
            resourceId: `${rule.id}:${payload.lmsUserSub}`,
            title: `LMS Webhook Issuance — ${rule.contextTitle ?? rule.contextId}`,
            progressCurrent: 0,
            progressTotal: 1,
            metadataJson: {
              triggerSource: "WEBHOOK",
              ruleId: rule.id,
              contextId: rule.contextId,
              externalEventId: payload.eventId,
            },
          })
          .catch(() => null);
        webhookLmsJobId = created?.id ?? null;
      }

      try {
        const issued = await this.issueCredentialForRule({
          organizationId: rule.organizationId,
          workspaceId: rule.workspaceId,
          rule,
          lmsUserSub: payload.lmsUserSub,
          recipientName: payload.recipientName,
          recipientEmail: payload.recipientEmail,
        });

        await this.lmsRepository.finalizeEvent(rule.id, payload.lmsUserSub, {
          status: "ISSUED",
          credentialId: issued.id,
          scorePct: payload.scorePct ?? null,
          errorMessage: null,
          processedAt: new Date(),
        });

        if (webhookLmsJobId && this.asyncJobsService) {
          await this.asyncJobsService
            .recordStep(
              webhookLmsJobId,
              "signed",
              "ok",
              `Issued credential ${issued.id} via LMS webhook.`,
            )
            .catch(() => undefined);
          await this.asyncJobsService
            .markSucceeded(webhookLmsJobId, {
              progressCurrent: 1,
              progressTotal: 1,
              message: "LMS webhook auto-issuance completed.",
              metadataJson: {
                triggerSource: "WEBHOOK",
                ruleId: rule.id,
                credentialId: issued.id,
              },
            })
            .catch(() => undefined);
        }

        return {
          httpStatus: HttpStatus.OK,
          body: {
            received: true,
            duplicate: false,
            status: "ISSUED",
            credentialId: issued.id,
          },
        };
      } catch (issueErr) {
        const msg = sanitizeErrorMessage(issueErr);
        this.logger.warn(`LMS webhook issuance failed for rule ${rule.id}: ${msg}`);
        await this.lmsRepository.finalizeEvent(rule.id, payload.lmsUserSub, {
          status: "FAILED",
          scorePct: payload.scorePct ?? null,
          errorMessage: msg,
          processedAt: new Date(),
        });
        if (webhookLmsJobId && this.asyncJobsService) {
          await this.asyncJobsService
            .markFailed(webhookLmsJobId, msg, { progressCurrent: 0, failedCount: 1 })
            .catch(() => undefined);
        }
        return {
          httpStatus: HttpStatus.OK,
          body: {
            received: true,
            status: "FAILED",
            error: "Credential issuance failed.",
          },
        };
      }
    } catch (err) {
      const msg = sanitizeErrorMessage(err);
      this.logger.error(`Unexpected LMS webhook error for rule ${ruleId}: ${msg}`);
      return {
        httpStatus: HttpStatus.OK,
        body: {
          received: true,
          status: "FAILED",
          error: "Webhook processing failed.",
        },
      };
    }
  }

  // --- Internal Helpers ---

  private async acquireIssuanceLock(params: {
    organizationId: string;
    workspaceId: string;
    registrationId: string;
    ruleId: string;
    triggerSource: "LTI_LAUNCH" | "WEBHOOK";
    externalEventId: string;
    lmsUserSub: string;
    recipientEmail: string;
    recipientName: string;
    scorePct: number | null;
  }): Promise<
    | { state: "acquired" }
    | { state: "already_issued"; credentialId: string }
    | { state: "in_progress" }
  > {
    const existing = await this.lmsRepository.findEventByRuleAndUser(
      params.ruleId,
      params.lmsUserSub,
    );
    if (existing?.status === "ISSUED" && existing.credentialId) {
      return { state: "already_issued", credentialId: existing.credentialId };
    }

    if (!existing) {
      try {
        await this.lmsRepository.createEvent({
          organizationId: params.organizationId,
          workspaceId: params.workspaceId,
          registrationId: params.registrationId,
          ruleId: params.ruleId,
          triggerSource: params.triggerSource,
          externalEventId: params.externalEventId,
          lmsUserSub: params.lmsUserSub,
          recipientEmail: params.recipientEmail,
          recipientName: params.recipientName,
          status: "PROCESSING",
          scorePct: params.scorePct,
        });
        return { state: "acquired" };
      } catch (err) {
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) {
          throw err;
        }
        // Concurrent request inserted first; fall through to atomic promotion/re-check
      }
    }

    const promoted = await this.lmsRepository.promoteExistingEventToProcessing({
      ruleId: params.ruleId,
      lmsUserSub: params.lmsUserSub,
      staleBefore: new Date(Date.now() - STALE_PROCESSING_MS),
      triggerSource: params.triggerSource,
      externalEventId: params.externalEventId,
      recipientEmail: params.recipientEmail,
      recipientName: params.recipientName,
      scorePct: params.scorePct,
    });
    if (promoted) {
      return { state: "acquired" };
    }

    const latest = await this.lmsRepository.findEventByRuleAndUser(
      params.ruleId,
      params.lmsUserSub,
    );
    if (latest?.status === "ISSUED" && latest.credentialId) {
      return { state: "already_issued", credentialId: latest.credentialId };
    }
    return { state: "in_progress" };
  }

  private async issueCredentialForRule(params: {
    organizationId: string;
    workspaceId: string;
    rule: Pick<
      LmsCourseRulePublicRecord,
      "id" | "achievementId" | "contextTitle" | "isTest" | "sendRecipientEmail"
    >;
    lmsUserSub: string;
    recipientName: string;
    recipientEmail: string;
  }): Promise<{ id: string; portalUrl: string }> {
    const achievement = await this.achievementRepository.findActiveByIdInWorkspace(
      params.organizationId,
      params.workspaceId,
      params.rule.achievementId,
    );
    if (!achievement) {
      throw new ForbiddenException("Configured credential achievement is no longer active.");
    }

    const issued = await this.b2bCredentialsService.issueCredentialV1(
      params.organizationId,
      params.workspaceId,
      {
        achievementId: achievement.id,
        recipientName: params.recipientName,
        recipientEmail: params.recipientEmail,
        achievementName: achievement.name,
        achievementDescription: achievement.description,
        ...(achievement.criteriaNarrative
          ? { achievementCriteriaNarrative: achievement.criteriaNarrative }
          : {}),
        isTest: params.rule.isTest,
        sendRecipientEmail: params.rule.sendRecipientEmail,
        externalId: `lms:${params.rule.id}:${params.lmsUserSub}`.slice(0, 255),
      },
    );

    return { id: issued.id, portalUrl: issued.portalUrl };
  }
}
