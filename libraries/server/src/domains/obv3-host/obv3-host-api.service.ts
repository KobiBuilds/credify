import { HttpStatus, Injectable } from "@nestjs/common";
import {
  OBV3_OAUTH_SCOPES,
  resolveMaxLearnerExternalCredentials,
  type GetOpenBadgeCredentialsResponseDto,
} from "@credify/helpers";
import { Prisma } from "../../database/generated/prisma/client.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { LearnerExternalCredentialRepository } from "../../database/repositories/learner-external-credential.repository.js";
import { LearnerProfileRepository } from "../../database/repositories/learner-profile.repository.js";
import type { ListObv3HostCredentialsQueryDto } from "../../dtos/obv3-host/obv3-host.dto.js";
import { extractIssuerDid } from "../../providers/credentials/data-integrity-eddsa.util.js";
import { validateObv3Profile } from "../../providers/credentials/obv3-schema-validator.util.js";
import {
  OBV3_CONTEXT_3_0_3_URL,
  W3C_VC_V2_CONTEXT_URL,
} from "../../providers/credentials/offline-context-loader.js";
import { isCompactJws, parseVcJwtUnverified } from "../../providers/credentials/vc-jwt.util.js";
import { normalizeEmail } from "../auth/auth.crypto.js";
import { DidService } from "../keys/did.service.js";
import { VerifierService } from "../verifier/verifier.service.js";
import { Obv3ApiException } from "./obv3-api.exception.js";
import type { AuthenticatedObv3TokenContext } from "./obv3-oauth.service.js";

const VALID_LEARNER_DID_REGEX = /^did:(?:key|web|jwk):[A-Za-z0-9._:%-]+$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function normalizeObv3IdentityUri(raw: string): string {
  const trimmed = raw.trim();
  try {
    return decodeURIComponent(trimmed).trim();
  } catch {
    return trimmed;
  }
}

export function validateLearnerDidValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length > 512 || !VALID_LEARNER_DID_REGEX.test(trimmed)) {
    throw new Error(
      'Learner DID must be a valid "did:key:", "did:web:", or "did:jwk:" identifier.',
    );
  }
  return trimmed;
}

function getCanonicalFrontendOrigin(): string {
  return (
    process.env.FRONTEND_URL?.trim() ||
    process.env.MAIN_URL?.trim() ||
    "http://localhost:3000"
  ).replace(/\/+$/, "");
}

function parseOptionalDate(raw: unknown): Date | null {
  if (typeof raw !== "string" || !raw.trim()) {
    return null;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function extractCredentialEffectiveIssuedDate(
  payload: Record<string, unknown>,
  fallback: Date,
): Date {
  return (
    parseOptionalDate(payload.validFrom) ?? parseOptionalDate(payload.issuanceDate) ?? fallback
  );
}

function extractIssuerNameFromPayload(payload: Record<string, unknown>): string | null {
  const issuer = asRecord(payload.issuer);
  return issuer ? asString(issuer.name) : null;
}

function extractAchievementNameFromPayload(payload: Record<string, unknown>): string | null {
  const subject = asRecord(payload.credentialSubject);
  const achievement = asRecord(subject?.achievement);
  return asString(achievement?.name) ?? asString(payload.name);
}

function parseMediaTypeBase(contentTypeHeader?: string): string {
  if (!contentTypeHeader) {
    return "";
  }
  return contentTypeHeader.split(";")[0]?.trim().toLowerCase() ?? "";
}

function validateStrictProfileHttpsUrl(raw: string, field: string): string {
  const trimmed = raw.trim();
  if (trimmed.length > 2048) {
    throw new Obv3ApiException(
      HttpStatus.BAD_REQUEST,
      `${field} must be at most 2048 characters.`,
      { minorCode: "invaliddata" },
    );
  }
  const allowHttp =
    process.env.NODE_ENV !== "production" && process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Obv3ApiException(HttpStatus.BAD_REQUEST, `${field} must be a valid URL.`, {
      minorCode: "invaliddata",
    });
  }
  if (parsed.username || parsed.password) {
    throw new Obv3ApiException(
      HttpStatus.BAD_REQUEST,
      `${field} must not include embedded credentials.`,
      { minorCode: "invaliddata" },
    );
  }
  if (parsed.protocol === "https:" || (allowHttp && parsed.protocol === "http:")) {
    return parsed.toString();
  }
  throw new Obv3ApiException(HttpStatus.BAD_REQUEST, `${field} must use the https:// scheme.`, {
    minorCode: "invaliddata",
  });
}

interface UnifiedCredentialEntry {
  key: string;
  sortId: string;
  updatedAt: Date;
  effectiveIssuedAt: Date;
  proofFormat: "DATA_INTEGRITY" | "VC_JWT";
  jsonPayload?: Record<string, unknown>;
  compactJws?: string;
}

@Injectable()
export class Obv3HostApiService {
  constructor(
    private readonly didService: DidService,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    private readonly learnerExternalCredentialRepository: LearnerExternalCredentialRepository,
    private readonly learnerProfileRepository: LearnerProfileRepository,
    private readonly verifierService: VerifierService,
  ) {}

  private getApiOrigin(): string {
    return this.didService.getConfiguredBaseOrigin().replace(/\/+$/, "");
  }

  /**
   * GET /ims/ob/v3p0/discovery — 1EdTech OB 3.0 OpenAPI 3.0.3 ServiceDescriptionDocument.
   * Strictly conforms to bundled `ob_v3p0_servicedescriptiondocument_schema.json`.
   */
  getDiscoveryDocument(): Record<string, unknown> {
    const apiOrigin = this.getApiOrigin();
    const frontendOrigin = getCanonicalFrontendOrigin();

    return {
      openapi: "3.0.3",
      info: {
        title: "Credify Open Badges 3.0 Host & Wallet API",
        version: "3.0.3",
        description:
          "1EdTech Open Badges 3.0 v1.4.5 Host / Wallet REST API with OAuth 2.0 Dynamic Client Registration.",
        termsOfService: `${frontendOrigin}/terms`,
        "x-imssf-privacyPolicyUrl": `${frontendOrigin}/privacy`,
      },
      servers: [
        {
          url: `${apiOrigin}/ims/ob/v3p0`,
          description: "Credify OB 3.0 Host / Wallet API",
        },
      ],
      paths: {
        "/discovery": {
          get: {
            operationId: "getServiceDescriptionDocument",
            summary: "Retrieve Open Badges 3.0 Service Description Document",
            responses: {
              "200": {
                description: "Service Description Document",
              },
            },
          },
        },
        "/credentials": {
          get: {
            operationId: "getCredentials",
            summary: "List verified credentials in the learner's backpack",
            security: [
              {
                OAuth2ACG: [OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY],
              },
            ],
            responses: {
              "200": {
                description: "Paginated GetOpenBadgeCredentialsResponse",
              },
            },
          },
          post: {
            operationId: "upsertCredential",
            summary: "Insert or update a verified Open Badges 3.0 credential",
            security: [
              {
                OAuth2ACG: [OBV3_OAUTH_SCOPES.CREDENTIAL_UPSERT],
              },
            ],
            responses: {
              "200": {
                description: "Existing credential replaced",
              },
              "201": {
                description: "New credential stored",
              },
            },
          },
        },
        "/profile": {
          get: {
            operationId: "getProfile",
            summary: "Retrieve learner OB 3.0 Profile",
            security: [
              {
                OAuth2ACG: [OBV3_OAUTH_SCOPES.PROFILE_READONLY],
              },
            ],
            responses: {
              "200": {
                description: "OB 3.0 Profile",
              },
            },
          },
          put: {
            operationId: "putProfile",
            summary: "Update mutable fields on the learner OB 3.0 Profile",
            security: [
              {
                OAuth2ACG: [OBV3_OAUTH_SCOPES.PROFILE_UPDATE],
              },
            ],
            responses: {
              "200": {
                description: "Updated OB 3.0 Profile",
              },
            },
          },
        },
      },
      components: {
        securitySchemes: {
          OAuth2ACG: {
            type: "oauth2",
            "x-imssf-name": "Credify",
            "x-imssf-registrationUrl": `${apiOrigin}/ims/ob/v3p0/oauth/register`,
            "x-imssf-privacyPolicyUrl": `${frontendOrigin}/privacy`,
            "x-imssf-termsOfServiceUrl": `${frontendOrigin}/terms`,
            "x-imssf-revocationUrl": `${apiOrigin}/ims/ob/v3p0/oauth/revoke`,
            flows: {
              authorizationCode: {
                authorizationUrl: `${apiOrigin}/ims/ob/v3p0/oauth/authorize`,
                tokenUrl: `${apiOrigin}/ims/ob/v3p0/oauth/token`,
                refreshUrl: `${apiOrigin}/ims/ob/v3p0/oauth/token`,
                scopes: {
                  [OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY]:
                    "Read credentials in the learner backpack",
                  [OBV3_OAUTH_SCOPES.CREDENTIAL_UPSERT]:
                    "Insert or update verified credentials in the learner backpack",
                  [OBV3_OAUTH_SCOPES.PROFILE_READONLY]: "Read the learner OB 3.0 Profile",
                  [OBV3_OAUTH_SCOPES.PROFILE_UPDATE]:
                    "Update mutable fields on the learner OB 3.0 Profile",
                  [OBV3_OAUTH_SCOPES.OFFLINE_ACCESS]: "Maintain offline access with refresh tokens",
                },
              },
            },
          },
        },
      },
    };
  }

  /**
   * GET /ims/ob/v3p0/credentials — Deduplicated union of Credify-issued + imported external credentials,
   * supporting `limit`, `offset`, `since` (strict `>`), `X-Total-Count`, and RFC 8288 `Link` headers.
   */
  async listCredentials(
    tokenContext: AuthenticatedObv3TokenContext,
    query: ListObv3HostCredentialsQueryDto,
  ): Promise<{
    body: GetOpenBadgeCredentialsResponseDto;
    totalCount: number;
    linkHeader: string;
  }> {
    const limit = query.limit ?? 25;
    const offset = query.offset ?? 0;
    const sinceDate = query.since ? parseOptionalDate(query.since) : null;
    if (query.since && !sinceDate) {
      throw new Obv3ApiException(HttpStatus.BAD_REQUEST, "since must be a valid ISO-8601 date.", {
        minorCode: "invaliddata",
      });
    }

    const [credifyRows, externalRows] = await Promise.all([
      this.issuedCredentialRepository.listNonTestForRecipientEmail(
        tokenContext.learnerProfile.email,
        undefined,
        { standardType: "OBV3", excludeFutureValidFrom: true },
      ),
      this.learnerExternalCredentialRepository.listActiveByLearner(tokenContext.learnerProfile.id),
    ]);

    const dedupMap = new Map<string, UnifiedCredentialEntry>();

    // Credify-issued credentials take precedence (holder receives signedPayloadJson base proof!)
    for (const row of credifyRows) {
      const payload = asRecord(row.signedPayloadJson);
      if (!payload) continue;
      const credId = asString(payload.id);
      const issuerId = extractIssuerDid(payload);
      const key =
        credId && issuerId
          ? `${normalizeObv3IdentityUri(credId)}::${normalizeObv3IdentityUri(issuerId)}`
          : `credify:${row.id}`;
      const effectiveIssuedAt = extractCredentialEffectiveIssuedDate(payload, row.issuedAt);
      dedupMap.set(key, {
        key,
        sortId: row.id,
        updatedAt: row.updatedAt,
        effectiveIssuedAt,
        proofFormat: "DATA_INTEGRITY",
        jsonPayload: payload,
      });
    }

    for (const ext of externalRows) {
      const key = `${normalizeObv3IdentityUri(ext.credentialUri)}::${normalizeObv3IdentityUri(ext.issuerId)}`;
      if (dedupMap.has(key)) {
        continue;
      }
      if (ext.proofFormat === "VC_JWT" && ext.rawCompactJws) {
        const effectiveIssuedAt = ext.validFrom ?? ext.createdAt;
        dedupMap.set(key, {
          key,
          sortId: ext.id,
          updatedAt: ext.updatedAt,
          effectiveIssuedAt,
          proofFormat: "VC_JWT",
          compactJws: ext.rawCompactJws,
        });
      } else if (ext.rawPayloadJson) {
        const payload = asRecord(ext.rawPayloadJson);
        if (!payload) continue;
        const effectiveIssuedAt = extractCredentialEffectiveIssuedDate(
          payload,
          ext.validFrom ?? ext.createdAt,
        );
        dedupMap.set(key, {
          key,
          sortId: ext.id,
          updatedAt: ext.updatedAt,
          effectiveIssuedAt,
          proofFormat: "DATA_INTEGRITY",
          jsonPayload: payload,
        });
      }
    }

    let entries = Array.from(dedupMap.values());
    if (sinceDate) {
      const sinceMs = sinceDate.getTime();
      entries = entries.filter((e) => e.effectiveIssuedAt.getTime() > sinceMs);
    }

    // Deterministic sort: (updatedAt DESC, id DESC)
    entries.sort((a, b) => {
      const diff = b.updatedAt.getTime() - a.updatedAt.getTime();
      if (diff !== 0) return diff;
      return b.sortId < a.sortId ? -1 : b.sortId > a.sortId ? 1 : 0;
    });

    const totalCount = entries.length;
    const pageEntries = entries.slice(offset, offset + limit);

    const credential: Record<string, unknown>[] = [];
    const compactJwsString: string[] = [];
    for (const item of pageEntries) {
      if (item.proofFormat === "VC_JWT" && item.compactJws) {
        compactJwsString.push(item.compactJws);
      } else if (item.jsonPayload) {
        credential.push(item.jsonPayload);
      }
    }

    const baseUrl = `${this.getApiOrigin()}/ims/ob/v3p0/credentials`;
    const buildPageUrl = (pageOffset: number): string => {
      const u = new URL(baseUrl);
      u.searchParams.set("limit", String(limit));
      u.searchParams.set("offset", String(pageOffset));
      if (query.since) {
        u.searchParams.set("since", query.since);
      }
      return u.toString();
    };

    const lastOffset = totalCount === 0 ? 0 : Math.floor((totalCount - 1) / limit) * limit;
    const links: string[] = [
      `<${buildPageUrl(0)}>; rel="first"`,
      `<${buildPageUrl(lastOffset)}>; rel="last"`,
    ];
    if (offset + limit < totalCount) {
      links.push(`<${buildPageUrl(offset + limit)}>; rel="next"`);
    }
    if (offset > 0) {
      links.push(`<${buildPageUrl(Math.max(0, offset - limit))}>; rel="prev"`);
    }

    return {
      body: {
        credential,
        compactJwsString,
      },
      totalCount,
      linkHeader: links.join(", "),
    };
  }

  /**
   * POST /ims/ob/v3p0/credentials — Verify & upsert an OB 3.0 AchievementCredential
   * (JSON-LD or Compact JWS), applying OB-30 §10 identity equality & anti-downgrade rules.
   */
  async upsertCredential(
    tokenContext: AuthenticatedObv3TokenContext,
    rawBody: unknown,
    contentTypeHeader?: string,
  ): Promise<{
    httpStatus: HttpStatus.CREATED | HttpStatus.OK;
    contentType: "application/json" | "text/plain";
    body: Record<string, unknown> | string;
  }> {
    const mediaType = parseMediaTypeBase(contentTypeHeader);
    const jsonTypes = new Set([
      "application/json",
      "application/vc+ld+json",
      "application/ld+json",
    ]);
    const jwsTypes = new Set(["text/plain", "application/vc+jwt", "application/jwt"]);

    let inputPayload: Record<string, unknown> | string;
    let responseContentType: "application/json" | "text/plain";

    if (jsonTypes.has(mediaType)) {
      const obj = asRecord(rawBody);
      if (!obj) {
        throw new Obv3ApiException(
          HttpStatus.BAD_REQUEST,
          "Request body must be a JSON object representing an Open Badges 3.0 AchievementCredential.",
          { minorCode: "invaliddata" },
        );
      }
      inputPayload = obj;
      responseContentType = "application/json";
    } else if (jwsTypes.has(mediaType)) {
      if (typeof rawBody !== "string" || !isCompactJws(rawBody.trim())) {
        throw new Obv3ApiException(
          HttpStatus.BAD_REQUEST,
          "Request body must be a Compact JWS string.",
          { minorCode: "invaliddata" },
        );
      }
      inputPayload = rawBody.trim();
      responseContentType = "text/plain";
    } else {
      throw new Obv3ApiException(
        HttpStatus.UNSUPPORTED_MEDIA_TYPE,
        `Unsupported Content-Type "${mediaType || "(missing)"}". Expected application/json, application/vc+ld+json, application/ld+json, or text/plain.`,
        { codeMajor: "unsupported", minorCode: "invaliddata" },
      );
    }

    // Verify cryptographically & structurally via VerifierService (OB-30 §9.1 & §9.3)
    let verification = await this.verifierService.verifyCredential(inputPayload, {
      recipientIdentifier: tokenContext.learnerProfile.email,
      recipientIdentifierType: "emailAddress",
    });

    let recipientVerified = verification.recipientVerified === true;

    // Fallback check against learnerDid when email did not match
    if (verification.status === "RECIPIENT_MISMATCH" && tokenContext.learnerProfile.learnerDid) {
      const didVerification = await this.verifierService.verifyCredential(inputPayload, {
        recipientIdentifier: tokenContext.learnerProfile.learnerDid,
        recipientIdentifierType: "id",
      });
      if (didVerification.valid) {
        verification = didVerification;
        recipientVerified = true;
      }
    }

    if (verification.credentialType !== "AchievementCredential") {
      throw new Obv3ApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'Only Open Badges 3.0 "AchievementCredential" / "OpenBadgeCredential" payloads may be stored here.',
        { minorCode: "invaliddata" },
      );
    }

    // Accept VALID or RECIPIENT_MISMATCH (storing recipientVerified: false); reject all other failures with 422
    if (!verification.valid && verification.status !== "RECIPIENT_MISMATCH") {
      throw new Obv3ApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        `Credential failed OB 3.0 verification (${verification.status}).`,
        { minorCode: "invaliddata" },
      );
    }

    // Extract normalized credential identity (id, issuer.id, validFrom, validUntil)
    const normalizedObj: Record<string, unknown> | null =
      typeof inputPayload === "string"
        ? (() => {
            const parsed = parseVcJwtUnverified(inputPayload);
            return parsed.ok ? parsed.parsed.normalizedPayload : null;
          })()
        : inputPayload;

    if (!normalizedObj) {
      throw new Obv3ApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        "Unable to extract normalized credential claims.",
        { minorCode: "invaliddata" },
      );
    }

    const rawCredId = asString(normalizedObj.id);
    const rawIssuerId = extractIssuerDid(normalizedObj) ?? verification.issuerDid;
    if (!rawCredId || !rawIssuerId) {
      throw new Obv3ApiException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        "Credential must contain both id and issuer identifier.",
        { minorCode: "invaliddata" },
      );
    }

    const normalizedCredUri = normalizeObv3IdentityUri(rawCredId);
    const normalizedIssuerId = normalizeObv3IdentityUri(rawIssuerId);
    const incomingValidFrom =
      parseOptionalDate(normalizedObj.validFrom) ??
      parseOptionalDate(normalizedObj.issuanceDate) ??
      parseOptionalDate(verification.issuedAt);
    const incomingValidUntil =
      parseOptionalDate(normalizedObj.validUntil) ??
      parseOptionalDate(normalizedObj.expirationDate) ??
      parseOptionalDate(verification.expiresAt);

    // 1. Deduplicate against Credify-issued credentials first (F028 §4.3)
    const credifyRows = await this.issuedCredentialRepository.listNonTestForRecipientEmail(
      tokenContext.learnerProfile.email,
    );
    for (const row of credifyRows) {
      const storedDoc = asRecord(row.signedPayloadJson);
      if (!storedDoc) continue;
      const storedId = asString(storedDoc.id);
      const storedIssuer = extractIssuerDid(storedDoc);
      if (
        storedId &&
        storedIssuer &&
        normalizeObv3IdentityUri(storedId) === normalizedCredUri &&
        normalizeObv3IdentityUri(storedIssuer) === normalizedIssuerId
      ) {
        const storedValidFrom = extractCredentialEffectiveIssuedDate(storedDoc, row.issuedAt);
        if (incomingValidFrom && incomingValidFrom.getTime() < storedValidFrom.getTime()) {
          throw new Obv3ApiException(
            HttpStatus.CONFLICT,
            "Submitted credential has an older validFrom timestamp than the existing Credify-issued credential (OB-30 §10 anti-downgrade).",
            { minorCode: "invaliddata" },
          );
        }
        return {
          httpStatus: HttpStatus.OK,
          contentType: "application/json",
          body: storedDoc,
        };
      }
    }

    // 2. Check existing active LearnerExternalCredential for OB-30 §10 update vs downgrade
    const existingExternal = await this.learnerExternalCredentialRepository.findActiveByKey(
      tokenContext.learnerProfile.id,
      normalizedCredUri,
      normalizedIssuerId,
    );

    const proofFormat = typeof inputPayload === "string" ? "VC_JWT" : "DATA_INTEGRITY";
    const issuerName = extractIssuerNameFromPayload(normalizedObj);
    const achievementName =
      extractAchievementNameFromPayload(normalizedObj) ?? verification.achievementName;

    if (existingExternal) {
      if (
        existingExternal.validFrom &&
        incomingValidFrom &&
        incomingValidFrom.getTime() < existingExternal.validFrom.getTime()
      ) {
        throw new Obv3ApiException(
          HttpStatus.CONFLICT,
          "Submitted credential has an older validFrom timestamp than the stored credential (OB-30 §10 anti-downgrade).",
          { minorCode: "invaliddata" },
        );
      }

      const updated = await this.learnerExternalCredentialRepository.updateExisting(
        existingExternal.id,
        {
          issuerName,
          achievementName,
          proofFormat,
          cryptosuite: verification.cryptosuite ?? null,
          rawPayloadJson:
            typeof inputPayload === "object"
              ? (inputPayload as Prisma.InputJsonValue)
              : Prisma.JsonNull,
          rawCompactJws: typeof inputPayload === "string" ? inputPayload : null,
          recipientVerified,
          validFrom: incomingValidFrom,
          validUntil: incomingValidUntil,
          sourceClientId: tokenContext.clientId,
        },
      );

      return {
        httpStatus: HttpStatus.OK,
        contentType: responseContentType,
        body:
          responseContentType === "text/plain"
            ? (updated.rawCompactJws ?? "")
            : (asRecord(updated.rawPayloadJson) ?? {}),
      };
    }

    // 3. Enforce per-learner cap (configurable via MAX_LEARNER_EXTERNAL_CREDENTIALS, default 250) before inserting
    const maxExternalCredentials = resolveMaxLearnerExternalCredentials();
    const activeCount = await this.learnerExternalCredentialRepository.countActiveByLearner(
      tokenContext.learnerProfile.id,
    );
    if (activeCount >= maxExternalCredentials) {
      throw new Obv3ApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        `Backpack external credential limit (${maxExternalCredentials}) reached.`,
        { minorCode: "invaliddata" },
      );
    }

    const created = await this.learnerExternalCredentialRepository.create({
      learnerProfileId: tokenContext.learnerProfile.id,
      credentialUri: normalizedCredUri,
      issuerId: normalizedIssuerId,
      issuerName,
      achievementName,
      proofFormat,
      cryptosuite: verification.cryptosuite ?? null,
      rawPayloadJson:
        typeof inputPayload === "object"
          ? (inputPayload as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      rawCompactJws: typeof inputPayload === "string" ? inputPayload : null,
      recipientVerified,
      validFrom: incomingValidFrom,
      validUntil: incomingValidUntil,
      sourceClientId: tokenContext.clientId,
    });

    return {
      httpStatus: HttpStatus.CREATED,
      contentType: responseContentType,
      body:
        responseContentType === "text/plain"
          ? (created.rawCompactJws ?? "")
          : (asRecord(created.rawPayloadJson) ?? {}),
    };
  }

  private buildProfilePayload(profile: {
    id: string;
    email: string;
    username: string | null;
    displayName: string;
    bio: string | null;
    avatarUrl: string | null;
    websiteUrl: string | null;
    learnerDid: string | null;
  }): Record<string, unknown> {
    const frontendOrigin = getCanonicalFrontendOrigin();
    const fallbackProfileId = `${frontendOrigin}/p/${encodeURIComponent(profile.username ?? profile.id)}`;
    const out: Record<string, unknown> = {
      "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL],
      id: profile.learnerDid ?? fallbackProfileId,
      type: ["Profile"],
      name: profile.displayName,
      email: profile.email,
    };
    if (profile.bio) {
      out.description = profile.bio;
    }
    if (profile.websiteUrl) {
      out.url = profile.websiteUrl;
    }
    if (profile.avatarUrl) {
      out.image = {
        id: profile.avatarUrl,
        type: "Image",
      };
    }
    return out;
  }

  /**
   * GET /ims/ob/v3p0/profile — OB 3.0 Profile document.
   */
  async getProfile(tokenContext: AuthenticatedObv3TokenContext): Promise<Record<string, unknown>> {
    const fresh = await this.learnerProfileRepository.findActiveById(
      tokenContext.learnerProfile.id,
    );
    if (!fresh) {
      throw new Obv3ApiException(HttpStatus.UNAUTHORIZED, "Learner profile is no longer active.", {
        minorCode: "unauthorized",
      });
    }
    return this.buildProfilePayload(fresh);
  }

  /**
   * PUT /ims/ob/v3p0/profile — Validates against bundled `ob_v3p0_profile_schema.json`,
   * keeps `email` strictly immutable, supports mutable profile fields + optional `learnerDid`,
   * and cleanly ignores unsupported optional OB 3.0 fields (`§6.2.5.2`).
   */
  async putProfile(
    tokenContext: AuthenticatedObv3TokenContext,
    rawBody: unknown,
  ): Promise<Record<string, unknown>> {
    const body = asRecord(rawBody);
    if (!body) {
      throw new Obv3ApiException(
        HttpStatus.BAD_REQUEST,
        "Request body must be a JSON object representing an OB 3.0 Profile.",
        { minorCode: "invaliddata" },
      );
    }

    const schemaCheck = validateObv3Profile(body);
    if (!schemaCheck.valid) {
      throw new Obv3ApiException(
        HttpStatus.BAD_REQUEST,
        `Profile payload failed OB 3.0 Profile schema validation: ${schemaCheck.errors.join("; ")}`,
        { minorCode: "invaliddata" },
      );
    }

    const existing = await this.learnerProfileRepository.findActiveById(
      tokenContext.learnerProfile.id,
    );
    if (!existing) {
      throw new Obv3ApiException(HttpStatus.UNAUTHORIZED, "Learner profile is no longer active.", {
        minorCode: "unauthorized",
      });
    }

    // Email is strictly immutable through OAuth API to prevent account takeover (F028 §2 & §5)
    if (body.email !== undefined) {
      if (
        typeof body.email !== "string" ||
        normalizeEmail(body.email) !== normalizeEmail(existing.email)
      ) {
        throw new Obv3ApiException(
          HttpStatus.BAD_REQUEST,
          "Learner profile email is immutable and cannot be modified via PUT /ims/ob/v3p0/profile.",
          { minorCode: "invaliddata" },
        );
      }
    }

    const patch: {
      displayName?: string;
      bio?: string | null;
      websiteUrl?: string | null;
      avatarUrl?: string | null;
      learnerDid?: string | null;
    } = {};

    if (body.name !== undefined) {
      if (typeof body.name !== "string") {
        throw new Obv3ApiException(HttpStatus.BAD_REQUEST, "Profile name must be a string.", {
          minorCode: "invaliddata",
        });
      }
      const trimmedName = body.name.trim();
      if (trimmedName.length < 1 || trimmedName.length > 200) {
        throw new Obv3ApiException(
          HttpStatus.BAD_REQUEST,
          "Profile name must be between 1 and 200 characters.",
          { minorCode: "invaliddata" },
        );
      }
      patch.displayName = trimmedName.slice(0, 120);
    }

    if (body.description !== undefined) {
      if (body.description === null) {
        patch.bio = null;
      } else if (typeof body.description === "string") {
        const trimmedDesc = body.description.trim();
        if (trimmedDesc.length > 2000) {
          throw new Obv3ApiException(
            HttpStatus.BAD_REQUEST,
            "Profile description must be at most 2000 characters.",
            { minorCode: "invaliddata" },
          );
        }
        patch.bio = trimmedDesc.length > 0 ? trimmedDesc.slice(0, 500) : null;
      } else {
        throw new Obv3ApiException(
          HttpStatus.BAD_REQUEST,
          "Profile description must be a string.",
          { minorCode: "invaliddata" },
        );
      }
    }

    if (body.url !== undefined) {
      if (body.url === null || body.url === "") {
        patch.websiteUrl = null;
      } else if (typeof body.url === "string") {
        patch.websiteUrl = validateStrictProfileHttpsUrl(body.url, "url");
      } else {
        throw new Obv3ApiException(HttpStatus.BAD_REQUEST, "Profile url must be a string.", {
          minorCode: "invaliddata",
        });
      }
    }

    if (body.image !== undefined) {
      if (body.image === null) {
        patch.avatarUrl = null;
      } else if (typeof body.image === "string") {
        patch.avatarUrl = validateStrictProfileHttpsUrl(body.image, "image");
      } else {
        const imageObj = asRecord(body.image);
        const imageId = asString(imageObj?.id);
        if (!imageId) {
          throw new Obv3ApiException(
            HttpStatus.BAD_REQUEST,
            "Profile image object must include a valid https:// id.",
            { minorCode: "invaliddata" },
          );
        }
        patch.avatarUrl = validateStrictProfileHttpsUrl(imageId, "image.id");
      }
    }

    // Handle Profile.id: accept valid did:key/did:web/did:jwk (updates learnerDid) or unchanged current Profile.id
    if (body.id !== undefined) {
      if (typeof body.id !== "string" || !body.id.trim()) {
        throw new Obv3ApiException(HttpStatus.BAD_REQUEST, "Profile id must be a non-empty URI.", {
          minorCode: "invaliddata",
        });
      }
      const submittedId = body.id.trim();
      const frontendOrigin = getCanonicalFrontendOrigin();
      const defaultProfileId = `${frontendOrigin}/p/${encodeURIComponent(existing.username ?? existing.id)}`;
      const currentProfileId = existing.learnerDid ?? defaultProfileId;

      if (submittedId.startsWith("did:")) {
        try {
          patch.learnerDid = validateLearnerDidValue(submittedId);
        } catch (err) {
          throw new Obv3ApiException(
            HttpStatus.BAD_REQUEST,
            err instanceof Error ? err.message : "Invalid learner DID.",
            { minorCode: "invaliddata" },
          );
        }
      } else if (submittedId === defaultProfileId) {
        if (existing.learnerDid !== null) {
          patch.learnerDid = null;
        }
      } else if (submittedId !== currentProfileId) {
        throw new Obv3ApiException(
          HttpStatus.BAD_REQUEST,
          'Profile id may only be the learner\'s current Profile URL or a valid "did:key:", "did:web:", or "did:jwk:" DID.',
          { minorCode: "invaliddata" },
        );
      }
    }

    const updated =
      Object.keys(patch).length > 0
        ? await this.learnerProfileRepository.updateActiveProfile(existing.id, patch)
        : existing;

    return this.buildProfilePayload(updated);
  }
}
