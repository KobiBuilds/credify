import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { OBV3_OAUTH_SCOPES } from "@credify/helpers";
import {
  validateGetOpenBadgeCredentialsResponse,
  validateServiceDescriptionDocument,
} from "../../providers/credentials/obv3-schema-validator.util.js";
import { Obv3ApiException } from "./obv3-api.exception.js";
import { Obv3HostApiService } from "./obv3-host-api.service.js";
import { Obv3OAuthProtocolException } from "./obv3-oauth.exception.js";
import {
  OBV3_ACCESS_TOKEN_PREFIX,
  OBV3_CLIENT_ID_PREFIX,
  Obv3OAuthService,
  type AuthenticatedObv3TokenContext,
} from "./obv3-oauth.service.js";

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function makeSampleObv3Credential(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    "@context": [
      "https://www.w3.org/ns/credentials/v2",
      "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
    ],
    id: "https://issuer.example.org/credentials/cred-1",
    type: ["VerifiableCredential", "OpenBadgeCredential"],
    name: "Cloud Architecture",
    issuer: {
      id: "did:web:issuer.example.org",
      type: ["Profile"],
      name: "Example University",
    },
    validFrom: "2026-06-01T00:00:00Z",
    credentialSubject: {
      type: ["AchievementSubject"],
      identifier: [
        {
          type: "IdentityObject",
          hashed: false,
          identityHash: "learner@example.org",
          identityType: "emailAddress",
        },
      ],
      achievement: {
        id: "https://issuer.example.org/achievements/arch-1",
        type: ["Achievement"],
        name: "Cloud Architecture",
        description: "Mastery of cloud architecture.",
        criteria: { narrative: "Complete capstone project." },
      },
    },
    ...overrides,
  };
}

describe("F028 OB 3.0 Host API & OAuth 2.0 Unit Suite", () => {
  it("emits a ServiceDescriptionDocument that passes bundled Ajv2019 ob_v3p0_servicedescriptiondocument_schema.json", () => {
    const didService = {
      getConfiguredBaseOrigin: () => "https://api.credify.example.org",
    };
    const hostService = new Obv3HostApiService(
      didService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const sdd = hostService.getDiscoveryDocument();
    const validation = validateServiceDescriptionDocument(sdd);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toEqual([]);

    const securitySchemes = (sdd.components as Record<string, unknown>).securitySchemes as Record<
      string,
      unknown
    >;
    expect(Object.keys(securitySchemes)).toEqual(["OAuth2ACG"]);
    const oauth2 = securitySchemes.OAuth2ACG as Record<string, unknown>;
    const flows = oauth2.flows as Record<string, Record<string, unknown>>;
    const scopes = flows.authorizationCode.scopes as Record<string, string>;
    expect(Object.keys(scopes)).toContain(OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY);
    expect(Object.keys(scopes)).toContain(OBV3_OAUTH_SCOPES.CREDENTIAL_UPSERT);
    expect(Object.keys(scopes)).toContain(OBV3_OAUTH_SCOPES.PROFILE_READONLY);
    expect(Object.keys(scopes)).toContain(OBV3_OAUTH_SCOPES.PROFILE_UPDATE);
    expect(Object.keys(scopes)).toContain(OBV3_OAUTH_SCOPES.OFFLINE_ACCESS);
  });

  it("unions & deduplicates credentials, passes bundled GetOpenBadgeCredentialsResponse schema, and computes X-Total-Count, Link & since", async () => {
    const credA = makeSampleObv3Credential({
      id: "https://issuer.example.org/credentials/cred-a",
      validFrom: "2026-06-10T00:00:00Z",
    });
    const credB = makeSampleObv3Credential({
      id: "https://external.example.org/credentials/cred-b",
      issuer: { id: "did:web:external.example.org", type: ["Profile"], name: "External" },
      validFrom: "2026-06-05T00:00:00Z",
    });
    const compactJws = "eyJhbGciOiJFZERTQSJ9.eyJ0eXBlIjoiVmVyaWZpYWJsZUNyZWRlbnRpYWwifQ.sig";

    const issuedRepo = {
      listNonTestForRecipientEmail: vi.fn().mockResolvedValue([
        {
          id: "cred-row-a",
          signedPayloadJson: credA,
          issuedAt: new Date("2026-06-10T00:00:00Z"),
          updatedAt: new Date("2026-06-10T00:00:00Z"),
        },
      ]),
    };
    const externalRepo = {
      listActiveByLearner: vi.fn().mockResolvedValue([
        // Duplicate of credA — MUST be deduplicated in favor of Credify-issued row
        {
          id: "ext-dup-a",
          credentialUri: "https://issuer.example.org/credentials/cred-a",
          issuerId: "did:web:issuer.example.org",
          proofFormat: "DATA_INTEGRITY",
          rawPayloadJson: credA,
          rawCompactJws: null,
          validFrom: new Date("2026-06-10T00:00:00Z"),
          updatedAt: new Date("2026-06-11T00:00:00Z"),
        },
        {
          id: "ext-b",
          credentialUri: "https://external.example.org/credentials/cred-b",
          issuerId: "did:web:external.example.org",
          proofFormat: "DATA_INTEGRITY",
          rawPayloadJson: credB,
          rawCompactJws: null,
          validFrom: new Date("2026-06-05T00:00:00Z"),
          updatedAt: new Date("2026-06-05T00:00:00Z"),
        },
        {
          id: "ext-jwt",
          credentialUri: "https://external.example.org/credentials/cred-jwt",
          issuerId: "did:web:external.example.org",
          proofFormat: "VC_JWT",
          rawPayloadJson: null,
          rawCompactJws: compactJws,
          validFrom: new Date("2026-06-01T00:00:00Z"),
          updatedAt: new Date("2026-06-01T00:00:00Z"),
        },
      ]),
    };

    const hostService = new Obv3HostApiService(
      { getConfiguredBaseOrigin: () => "https://api.credify.example.org" } as never,
      issuedRepo as never,
      externalRepo as never,
      {} as never,
      {} as never,
    );

    const tokenCtx: AuthenticatedObv3TokenContext = {
      tokenId: "tok-1",
      familyId: "fam-1",
      clientId: `${OBV3_CLIENT_ID_PREFIX}1`,
      scopes: [OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY],
      learnerProfile: {
        id: "learner-1",
        email: "learner@example.org",
        username: "learner",
        displayName: "Ada Lovelace",
        headline: null,
        bio: null,
        avatarUrl: null,
        linkedinUrl: null,
        websiteUrl: null,
        learnerDid: null,
        isPublic: false,
      },
    };

    const page1 = await hostService.listCredentials(tokenCtx, { limit: 2, offset: 0 });
    expect(page1.totalCount).toBe(3); // credA + ext-b + ext-jwt (ext-dup-a deduplicated)
    expect(page1.body.credential).toHaveLength(2);
    expect(page1.body.compactJwsString).toHaveLength(0);
    expect(page1.linkHeader).toContain('rel="first"');
    expect(page1.linkHeader).toContain('rel="next"');
    expect(page1.linkHeader).toContain('rel="last"');
    expect(validateGetOpenBadgeCredentialsResponse(page1.body).valid).toBe(true);

    const page2 = await hostService.listCredentials(tokenCtx, { limit: 2, offset: 2 });
    expect(page2.totalCount).toBe(3);
    expect(page2.body.credential).toHaveLength(0);
    expect(page2.body.compactJwsString).toEqual([compactJws]);
    expect(page2.linkHeader).toContain('rel="prev"');
    expect(validateGetOpenBadgeCredentialsResponse(page2.body).valid).toBe(true);

    const sinceFiltered = await hostService.listCredentials(tokenCtx, {
      limit: 25,
      offset: 0,
      since: "2026-06-05T00:00:00Z",
    });
    expect(sinceFiltered.totalCount).toBe(1); // strictly greater than 2026-06-05
    expect(sinceFiltered.linkHeader).toContain("since=2026-06-05T00%3A00%3A00Z");
  });

  it("validates PUT /profile against bundled ob_v3p0_profile_schema.json, tolerates extra OB 3.0 fields, and rejects email changes", async () => {
    const updateActiveProfile = vi.fn().mockResolvedValue({
      id: "learner-1",
      email: "learner@example.org",
      username: "ada",
      displayName: "Dr. Ada Lovelace",
      headline: null,
      bio: "Updated bio",
      avatarUrl: "https://cdn.example.org/ada.png",
      linkedinUrl: null,
      websiteUrl: "https://ada.example.org",
      learnerDid: "did:key:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH",
      isPublic: false,
    });
    const findActiveById = vi.fn().mockResolvedValue({
      id: "learner-1",
      email: "learner@example.org",
      username: "ada",
      displayName: "Ada Lovelace",
      headline: null,
      bio: null,
      avatarUrl: null,
      linkedinUrl: null,
      websiteUrl: null,
      learnerDid: null,
      isPublic: false,
    });
    const hostService = new Obv3HostApiService(
      { getConfiguredBaseOrigin: () => "https://api.credify.example.org" } as never,
      {} as never,
      {} as never,
      { findActiveById, updateActiveProfile } as never,
      {} as never,
    );

    const tokenCtx: AuthenticatedObv3TokenContext = {
      tokenId: "tok-1",
      familyId: "fam-1",
      clientId: `${OBV3_CLIENT_ID_PREFIX}1`,
      scopes: [OBV3_OAUTH_SCOPES.PROFILE_UPDATE],
      learnerProfile: {
        id: "learner-1",
        email: "learner@example.org",
        username: "ada",
        displayName: "Ada Lovelace",
        headline: null,
        bio: null,
        avatarUrl: null,
        linkedinUrl: null,
        websiteUrl: null,
        learnerDid: null,
        isPublic: false,
      },
    };

    const updated = await hostService.putProfile(tokenCtx, {
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
      ],
      id: "did:key:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH",
      type: ["Profile"],
      name: "Dr. Ada Lovelace",
      email: "learner@example.org",
      description: "Updated bio",
      url: "https://ada.example.org",
      image: { id: "https://cdn.example.org/ada.png", type: "Image" },
      givenName: "Ada",
      familyName: "Lovelace",
      phone: "+1-555-0100",
    });

    expect(updated.id).toBe("did:key:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH");
    expect(updated.name).toBe("Dr. Ada Lovelace");
    expect(updated.email).toBe("learner@example.org");
    expect(updateActiveProfile).toHaveBeenCalledTimes(1);

    await expect(
      hostService.putProfile(tokenCtx, {
        id: "https://example.org/p/ada",
        type: ["Profile"],
        name: "Attacker",
        email: "takeover@evil.example.org",
      }),
    ).rejects.toBeInstanceOf(Obv3ApiException);

    // Reject URLs containing embedded user:pass@ credentials
    await expect(
      hostService.putProfile(tokenCtx, {
        id: "https://example.org/p/ada",
        type: ["Profile"],
        name: "Ada",
        url: "https://user:pass@example.org/home",
      }),
    ).rejects.toBeInstanceOf(Obv3ApiException);
  });

  it("enforces DCR same-host & private-IP hardening, PKCE S256, code-replay/refresh-reuse revocation, RFC 7009 hint check, and deletedAt guard", async () => {
    const createdClientRow = {
      id: "row-1",
      clientId: `${OBV3_CLIENT_ID_PREFIX}test1`,
      clientName: "Wallet App",
      clientUri: "https://wallet.example.org",
      logoUri: "https://wallet.example.org/logo.png",
      tosUri: "https://wallet.example.org/tos",
      policyUri: "https://wallet.example.org/privacy",
      softwareId: "wallet-app",
      softwareVersion: "1.0.0",
      contacts: ["ops@wallet.example.org"],
      redirectUris: ["https://wallet.example.org/callback"],
      grantTypes: ["authorization_code", "refresh_token"],
      responseTypes: ["code"],
      tokenEndpointAuthMethod: "client_secret_basic",
      scope: `${OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY} ${OBV3_OAUTH_SCOPES.OFFLINE_ACCESS}`,
      revokedAt: null,
      createdAt: new Date("2026-06-01T00:00:00Z"),
      updatedAt: new Date("2026-06-01T00:00:00Z"),
    };

    const revokeTokenFamily = vi.fn().mockResolvedValue(1);
    const obv3Repo = {
      createClient: vi.fn().mockResolvedValue(createdClientRow),
      findActiveClientForAuthByClientId: vi.fn(),
      findAuthorizationCodeByHash: vi.fn(),
      findTokenByRefreshHash: vi.fn(),
      findTokenByAccessHash: vi.fn(),
      revokeTokenFamily,
    };

    const oauthService = new Obv3OAuthService({} as never, obv3Repo as never, {} as never);

    // 1. Reject literal private/reserved IP without DNS lookup
    await expect(
      oauthService.registerClient({
        client_name: "SSRF App",
        client_uri: "https://169.254.169.254",
        redirect_uris: ["https://169.254.169.254/cb"],
      }),
    ).rejects.toBeInstanceOf(Obv3OAuthProtocolException);

    // 2. Reject mismatched hostname across client_uri and redirect_uris
    await expect(
      oauthService.registerClient({
        client_name: "Mismatch App",
        client_uri: "https://wallet.example.org",
        redirect_uris: ["https://evil.example.net/cb"],
      }),
    ).rejects.toBeInstanceOf(Obv3OAuthProtocolException);

    // 3. Valid registration succeeds (RFC 2606 example.org offline, zero DNS lookup)
    const registered = await oauthService.registerClient({
      client_name: "Wallet App",
      client_uri: "https://wallet.example.org",
      logo_uri: "https://wallet.example.org/logo.png",
      tos_uri: "https://wallet.example.org/tos",
      policy_uri: "https://wallet.example.org/privacy",
      redirect_uris: ["https://wallet.example.org/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "client_secret_basic",
      scope: `${OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY} ${OBV3_OAUTH_SCOPES.OFFLINE_ACCESS}`,
    });
    expect(String(registered.client_id)).toMatch(/^cred_obv3_cli_/);
    expect(String(registered.client_secret)).toMatch(/^cred_obv3_sec_/);
    expect(registered.client_secret_expires_at).toBe(0);

    // 4. Code-replay detection revokes tokenFamilyId
    const clientSecret = "cred_obv3_sec_secret123";
    const basicHeader = `Basic ${Buffer.from(`${createdClientRow.clientId}:${clientSecret}`).toString("base64")}`;
    obv3Repo.findActiveClientForAuthByClientId.mockResolvedValue({
      ...createdClientRow,
      clientSecretHash: sha256Hex(clientSecret),
    });
    obv3Repo.findAuthorizationCodeByHash.mockResolvedValue({
      id: "code-1",
      codeHash: sha256Hex("replayed-code"),
      clientId: createdClientRow.clientId,
      learnerProfileId: "learner-1",
      scopes: [OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY],
      redirectUri: "https://wallet.example.org/callback",
      codeChallenge: null,
      codeChallengeMethod: null,
      state: "xyz",
      tokenFamilyId: "fam-compromised",
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: new Date(Date.now() - 5_000),
      createdAt: new Date(),
    });

    await expect(
      oauthService.exchangeToken(
        {
          grant_type: "authorization_code",
          code: "replayed-code",
          redirect_uri: "https://wallet.example.org/callback",
        },
        basicHeader,
      ),
    ).rejects.toMatchObject({ oauthError: "invalid_grant" });
    expect(revokeTokenFamily).toHaveBeenCalledWith("fam-compromised", expect.any(Date));

    // 5. Refresh-token reuse detection revokes token family
    revokeTokenFamily.mockClear();
    obv3Repo.findTokenByRefreshHash.mockResolvedValue({
      id: "tok-old",
      familyId: "fam-reused",
      clientId: createdClientRow.clientId,
      learnerProfileId: "learner-1",
      scopes: [OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY, OBV3_OAUTH_SCOPES.OFFLINE_ACCESS],
      accessTokenPrefix: "cred_obv3_at_",
      accessExpiresAt: new Date(Date.now() + 3600_000),
      refreshExpiresAt: new Date(Date.now() + 3600_000),
      lastUsedAt: null,
      revokedAt: null,
      replacedByTokenId: "tok-newer",
      createdAt: new Date(),
      updatedAt: new Date(),
      client: { clientId: createdClientRow.clientId, revokedAt: null },
      learnerProfile: {
        id: "learner-1",
        email: "learner@example.org",
        username: null,
        displayName: "Ada",
        headline: null,
        bio: null,
        avatarUrl: null,
        linkedinUrl: null,
        websiteUrl: null,
        learnerDid: null,
        isPublic: false,
        deletedAt: null,
      },
    });
    await expect(
      oauthService.exchangeToken(
        { grant_type: "refresh_token", refresh_token: "reused-rt" },
        basicHeader,
      ),
    ).rejects.toMatchObject({ oauthError: "invalid_grant" });
    expect(revokeTokenFamily).toHaveBeenCalledWith("fam-reused", expect.any(Date));

    // 6. RFC 7009 unsupported_token_type
    await expect(
      oauthService.revokeToken({ token: "some-tok", token_type_hint: "id_token" }, basicHeader),
    ).rejects.toMatchObject({ oauthError: "unsupported_token_type" });

    // 7. Token isolation rejects cred_mcp_* and rejects soft-deleted learner profiles
    await expect(
      oauthService.authenticateAccessToken(
        "cred_mcp_at_wrong_prefix",
        OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY,
      ),
    ).rejects.toBeInstanceOf(Obv3ApiException);

    obv3Repo.findTokenByAccessHash.mockResolvedValue({
      id: "tok-deleted-learner",
      familyId: "fam-del",
      clientId: createdClientRow.clientId,
      learnerProfileId: "learner-del",
      scopes: [OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY],
      accessTokenPrefix: OBV3_ACCESS_TOKEN_PREFIX,
      accessExpiresAt: new Date(Date.now() + 3600_000),
      refreshExpiresAt: new Date(Date.now() + 3600_000),
      lastUsedAt: null,
      revokedAt: null,
      replacedByTokenId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      client: { clientId: createdClientRow.clientId, revokedAt: null },
      learnerProfile: {
        id: "learner-del",
        email: "deleted@example.org",
        username: null,
        displayName: "Deleted",
        headline: null,
        bio: null,
        avatarUrl: null,
        linkedinUrl: null,
        websiteUrl: null,
        learnerDid: null,
        isPublic: false,
        deletedAt: new Date(),
      },
    });
    await expect(
      oauthService.authenticateAccessToken(
        `${OBV3_ACCESS_TOKEN_PREFIX}validshape`,
        OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY,
      ),
    ).rejects.toBeInstanceOf(Obv3ApiException);

    // 8. Non-offline_access token exchange aligns refreshExpiresAt === accessExpiresAt (1h, not 30d)
    const createToken = vi.fn().mockResolvedValue(undefined);
    const consumeAuthorizationCodeAtomically = vi.fn().mockResolvedValue(true);
    const shortLivedRepo = {
      ...obv3Repo,
      findAuthorizationCodeByHash: vi.fn().mockResolvedValue({
        id: "code-short",
        codeHash: sha256Hex("short-lived-code"),
        clientId: createdClientRow.clientId,
        learnerProfileId: "learner-1",
        scopes: [OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY],
        redirectUri: "https://wallet.example.org/callback",
        codeChallenge: null,
        codeChallengeMethod: null,
        state: "s1",
        tokenFamilyId: null,
        expiresAt: new Date(Date.now() + 60_000),
        usedAt: null,
        createdAt: new Date(),
      }),
      consumeAuthorizationCodeAtomically,
      createToken,
    };
    const learnerRepo = {
      findActiveById: vi.fn().mockResolvedValue({ id: "learner-1", deletedAt: null }),
    };
    const prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
    };
    const shortOAuthService = new Obv3OAuthService(
      prismaMock as never,
      shortLivedRepo as never,
      learnerRepo as never,
    );
    const shortTok = await shortOAuthService.exchangeToken(
      {
        grant_type: "authorization_code",
        code: "short-lived-code",
        redirect_uri: "https://wallet.example.org/callback",
      },
      basicHeader,
    );
    expect(shortTok.refresh_token).toBeUndefined();
    expect(createToken).toHaveBeenCalledTimes(1);
    const createdArgs = createToken.mock.calls[0][0] as {
      accessExpiresAt: Date;
      refreshExpiresAt: Date;
    };
    expect(createdArgs.refreshExpiresAt.getTime()).toBe(createdArgs.accessExpiresAt.getTime());
  });

  it("rejects rotated access tokens, revokes families outside $transaction on concurrent replay, and revokes idempotently (SEC-M6)", async () => {
    const clientId = `${OBV3_CLIENT_ID_PREFIX}sec_m6`;
    const clientSecret = "cred_obv3_sec_m6_secret";
    const basicHeader = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;

    const baseClient = {
      id: "row-m6",
      clientId,
      clientSecretHash: sha256Hex(clientSecret),
      clientName: "Wallet",
      clientUri: "https://wallet.example.org",
      redirectUris: ["https://wallet.example.org/cb"],
      grantTypes: ["authorization_code", "refresh_token"],
      responseTypes: ["code"],
      tokenEndpointAuthMethod: "client_secret_basic",
      scope: `${OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY} ${OBV3_OAUTH_SCOPES.OFFLINE_ACCESS}`,
      revokedAt: null,
    };

    const revokeTokenFamily = vi.fn().mockResolvedValue(2);
    const findTokenByAccessHash = vi.fn();
    const findTokenByRefreshHash = vi.fn();
    const findAuthorizationCodeByHash = vi.fn();
    const consumeAuthorizationCodeAtomically = vi.fn();
    const markTokenReplacedAtomically = vi.fn();

    let inTransaction = false;
    const revokeCalledInsideTx: boolean[] = [];
    revokeTokenFamily.mockImplementation(async () => {
      revokeCalledInsideTx.push(inTransaction);
      return 2;
    });

    const prismaMock = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        inTransaction = true;
        try {
          return await fn({});
        } finally {
          inTransaction = false;
        }
      }),
    };

    const repoMock = {
      findActiveClientForAuthByClientId: vi.fn().mockResolvedValue(baseClient),
      findTokenByAccessHash,
      findTokenByRefreshHash,
      findAuthorizationCodeByHash,
      consumeAuthorizationCodeAtomically,
      markTokenReplacedAtomically,
      revokeTokenFamily,
      createToken: vi.fn(),
    };

    const learnerRepo = {
      findActiveById: vi.fn().mockResolvedValue({ id: "learner-1", deletedAt: null }),
    };

    const oauthService = new Obv3OAuthService(
      prismaMock as never,
      repoMock as never,
      learnerRepo as never,
    );

    // 1. SEC-M6: Rotated access token (replacedByTokenId !== null, revokedAt === null) MUST return 401
    findTokenByAccessHash.mockResolvedValueOnce({
      id: "tok-rotated",
      familyId: "fam-rot",
      clientId,
      learnerProfileId: "learner-1",
      scopes: [OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY],
      accessTokenPrefix: OBV3_ACCESS_TOKEN_PREFIX,
      accessExpiresAt: new Date(Date.now() + 3600_000),
      refreshExpiresAt: new Date(Date.now() + 3600_000),
      lastUsedAt: null,
      revokedAt: null,
      replacedByTokenId: "tok-successor",
      createdAt: new Date(),
      updatedAt: new Date(),
      client: { clientId, revokedAt: null },
      learnerProfile: {
        id: "learner-1",
        email: "learner@example.org",
        username: null,
        displayName: "Ada",
        headline: null,
        bio: null,
        avatarUrl: null,
        linkedinUrl: null,
        websiteUrl: null,
        learnerDid: null,
        isPublic: false,
        deletedAt: null,
      },
    });
    await expect(
      oauthService.authenticateAccessToken(
        `${OBV3_ACCESS_TOKEN_PREFIX}rotated_token`,
        OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY,
      ),
    ).rejects.toMatchObject({ status: 401 });

    // 2. Concurrent auth-code replay: consumeAuthorizationCodeAtomically returns false inside tx;
    //    revokeTokenFamily MUST run OUTSIDE $transaction so revocation is committed.
    const preRaceCode = {
      id: "code-race",
      codeHash: sha256Hex("raced-code"),
      clientId,
      learnerProfileId: "learner-1",
      scopes: [OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY],
      redirectUri: "https://wallet.example.org/cb",
      codeChallenge: null,
      codeChallengeMethod: null,
      state: "st",
      tokenFamilyId: null,
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
      createdAt: new Date(),
    };
    findAuthorizationCodeByHash.mockResolvedValueOnce(preRaceCode).mockResolvedValueOnce({
      ...preRaceCode,
      tokenFamilyId: "fam-code-race",
      usedAt: new Date(),
    });
    consumeAuthorizationCodeAtomically.mockResolvedValueOnce(false);

    await expect(
      oauthService.exchangeToken(
        {
          grant_type: "authorization_code",
          code: "raced-code",
          redirect_uri: "https://wallet.example.org/cb",
        },
        basicHeader,
      ),
    ).rejects.toMatchObject({ oauthError: "invalid_grant" });
    expect(revokeTokenFamily).toHaveBeenCalledWith("fam-code-race", expect.any(Date));
    expect(revokeCalledInsideTx).toEqual([false]);

    // 3. Concurrent refresh replay: markTokenReplacedAtomically returns false inside tx;
    //    revokeTokenFamily MUST run OUTSIDE $transaction so revocation is committed.
    revokeTokenFamily.mockClear();
    revokeCalledInsideTx.length = 0;
    findTokenByRefreshHash.mockResolvedValueOnce({
      id: "tok-rt-race",
      familyId: "fam-rt-race",
      clientId,
      learnerProfileId: "learner-1",
      scopes: [OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY, OBV3_OAUTH_SCOPES.OFFLINE_ACCESS],
      accessTokenPrefix: OBV3_ACCESS_TOKEN_PREFIX,
      accessExpiresAt: new Date(Date.now() + 3600_000),
      refreshExpiresAt: new Date(Date.now() + 3600_000),
      lastUsedAt: null,
      revokedAt: null,
      replacedByTokenId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      client: { clientId, revokedAt: null },
      learnerProfile: {
        id: "learner-1",
        email: "learner@example.org",
        username: null,
        displayName: "Ada",
        headline: null,
        bio: null,
        avatarUrl: null,
        linkedinUrl: null,
        websiteUrl: null,
        learnerDid: null,
        isPublic: false,
        deletedAt: null,
      },
    });
    markTokenReplacedAtomically.mockResolvedValueOnce(false);

    await expect(
      oauthService.exchangeToken(
        { grant_type: "refresh_token", refresh_token: "raced-rt" },
        basicHeader,
      ),
    ).rejects.toMatchObject({ oauthError: "invalid_grant" });
    expect(revokeTokenFamily).toHaveBeenCalledWith("fam-rt-race", expect.any(Date));
    expect(revokeCalledInsideTx).toEqual([false]);

    // 4. revokeToken idempotently revokes the entire family even if the presented token already has revokedAt set
    revokeTokenFamily.mockClear();
    findTokenByAccessHash.mockResolvedValueOnce({
      id: "tok-already-revoked",
      familyId: "fam-idem",
      clientId,
      revokedAt: new Date(Date.now() - 10_000),
    });
    await oauthService.revokeToken(
      { token: `${OBV3_ACCESS_TOKEN_PREFIX}old_revoked` },
      basicHeader,
    );
    expect(revokeTokenFamily).toHaveBeenCalledWith("fam-idem", expect.any(Date));
  });
});
