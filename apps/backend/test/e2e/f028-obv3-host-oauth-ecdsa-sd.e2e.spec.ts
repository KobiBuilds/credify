import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OBV3_OAUTH_SCOPES, generatePrefixedId } from "@credify/helpers";
import {
  PrismaService,
  RolesService,
  decodeEcdsaSdProofValue,
  validateGetOpenBadgeCredentialsResponse,
  validateServiceDescriptionDocument,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

function extractCookieValue(setCookieHeader: string | null, cookieName: string): string {
  if (!setCookieHeader) return "";
  const escaped = cookieName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = setCookieHeader.match(new RegExp(`${escaped}=([^;]+)`));
  return match?.[1] ?? "";
}

function makePkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

function createExternalEd25519VcJwt(input: {
  credentialId: string;
  recipientEmail: string;
  achievementName: string;
  validFrom: string;
}): string {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pubJwk = publicKey.export({ format: "jwk" }) as {
    kty: string;
    crv: string;
    x: string;
  };
  const issuerDid = `did:jwk:${Buffer.from(
    JSON.stringify({ kty: pubJwk.kty, crv: pubJwk.crv, x: pubJwk.x }),
    "utf8",
  ).toString("base64url")}`;
  const header = {
    alg: "EdDSA",
    typ: "vc+jwt",
    kid: `${issuerDid}#0`,
  };
  const payload = {
    "@context": [
      "https://www.w3.org/ns/credentials/v2",
      "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
    ],
    id: input.credentialId,
    type: ["VerifiableCredential", "OpenBadgeCredential"],
    name: input.achievementName,
    issuer: {
      id: issuerDid,
      type: ["Profile"],
      name: "External JWS Academy",
    },
    validFrom: input.validFrom,
    credentialSubject: {
      type: ["AchievementSubject"],
      identifier: [
        {
          type: "IdentityObject",
          hashed: false,
          identityHash: input.recipientEmail,
          identityType: "emailAddress",
        },
      ],
      achievement: {
        id: "https://external-jws.example.org/achievements/1",
        type: ["Achievement"],
        name: input.achievementName,
        description: "External Open Badge 3.0 credential issued as VC-JWT.",
        criteria: { narrative: "Complete external course." },
      },
    },
  };
  const headerB64 = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingInput = `${headerB64}.${payloadB64}`;
  const sigB64 = sign(null, Buffer.from(signingInput, "ascii"), privateKey).toString("base64url");
  return `${signingInput}.${sigB64}`;
}

describe("F028 OB 3.0 Host/Wallet OAuth 2.0 API & W3C ecdsa-sd-2023 E2E", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.BILLING_ENABLED = "false";
    live = await createLiveBackendApp();
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    process.env.MAIN_URL = live.baseUrl;
    process.env.FRONTEND_URL = "http://localhost:3000";
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    process.env.MAIN_URL = live.baseUrl;
    process.env.FRONTEND_URL = "http://localhost:3000";
    const schema = resolveE2eDatabaseSchema();
    const quotedSchema = `"${schema.replace(/"/g, '""')}"`;
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      `SELECT tablename FROM pg_tables WHERE schemaname = '${schema}' AND tablename <> '_prisma_migrations'`,
    );
    if (tables.length > 0) {
      const joined = tables
        .map((t) => `${quotedSchema}."${t.tablename.replace(/"/g, '""')}"`)
        .join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${joined} RESTART IDENTITY CASCADE`);
    }
    await flushE2eRedis();
    await rolesService.ensureSystemRoles();
  });

  afterAll(async () => {
    process.env.BILLING_ENABLED = "false";
    if (live) {
      await live.close();
    }
  });

  async function bootstrapOrg(email: string, slug: string) {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name: `Owner ${slug}`, password: "Password123!" }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const regJson = (await reg.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.accessToken}`,
      },
      body: JSON.stringify({ name: `Org ${slug}`, slug }),
    });
    expect(orgRes.status).toBe(201);
    const orgJson = (await orgRes.json()) as {
      organization: { id: string; slug: string };
      defaultWorkspace: { id: string };
    };
    return {
      token: regJson.accessToken,
      orgId: orgJson.organization.id,
      orgSlug: orgJson.organization.slug,
      workspaceId: orgJson.defaultWorkspace.id,
    };
  }

  async function authenticateLearnerCookie(
    email: string,
  ): Promise<{ cookie: string; profileId: string }> {
    const rawToken = `e2e-f028-magic-${randomBytes(16).toString("hex")}`;
    await prisma.learnerMagicLinkToken.create({
      data: {
        id: generatePrefixedId("lml"),
        email: email.toLowerCase(),
        tokenHash: createHash("sha256").update(rawToken, "utf8").digest("hex"),
        expiresAt: new Date(Date.now() + 15 * 60_000),
      },
    });
    const verifyRes = await fetch(`${live.baseUrl}/api/learner/auth/verify-magic-link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: rawToken }),
    });
    expect(verifyRes.status).toBe(200);
    const body = (await verifyRes.json()) as { profile: { id: string } };
    const cookie = extractCookieValue(
      verifyRes.headers.get("set-cookie"),
      "credify_learner_session",
    );
    expect(cookie.length).toBeGreaterThan(20);
    return { cookie, profileId: body.profile.id };
  }

  it("covers /ims/ob/v3p0/discovery, OAuth 2.0 DCR/PKCE/Basic/refresh/revoke, profile immutability, upsertCredential, dedup, soft-delete re-import & atomic deleteProfile scrub", async () => {
    // 1. Discovery SDD + Cookie-free CORS + 405 Method Not Allowed Imsx_StatusInfo
    const discRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/discovery`);
    expect(discRes.status).toBe(200);
    const sdd = (await discRes.json()) as Record<string, unknown>;
    expect(validateServiceDescriptionDocument(sdd).valid).toBe(true);

    const optRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/credentials`, { method: "OPTIONS" });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(optRes.headers.get("access-control-allow-methods")).toContain("PUT");
    expect(optRes.headers.get("access-control-expose-headers")).toContain("X-Total-Count");
    expect(optRes.headers.get("access-control-expose-headers")).toContain("Link");

    const badMethodRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/discovery`, { method: "POST" });
    expect(badMethodRes.status).toBe(405);
    expect(badMethodRes.headers.get("allow")).toContain("GET");
    const badMethodJson = (await badMethodRes.json()) as { imsx_codeMajor: string };
    expect(badMethodJson.imsx_codeMajor).toBe("unsupported");

    // 2. Open RFC 7591 DCR (with extra unknown RFC fields cleanly ignored, private IP rejected)
    const badIpRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "SSRF",
        client_uri: "https://169.254.169.254",
        redirect_uris: ["https://169.254.169.254/cb"],
      }),
    });
    expect(badIpRes.status).toBe(400);

    const dcrRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Campus Wallet",
        client_uri: "https://wallet.example.org",
        logo_uri: "https://wallet.example.org/logo.png",
        tos_uri: "https://wallet.example.org/tos",
        policy_uri: "https://wallet.example.org/privacy",
        redirect_uris: ["https://wallet.example.org/callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "client_secret_basic",
        software_id: "campus-wallet-1",
        software_version: "2.4.0",
        contacts: ["support@wallet.example.org"],
        unknown_rfc7591_extension: "tolerated-by-rfc-pipe",
      }),
    });
    expect(dcrRes.status).toBe(201);
    const client = (await dcrRes.json()) as {
      client_id: string;
      client_secret: string;
      client_secret_expires_at: number;
    };
    expect(client.client_id).toMatch(/^cred_obv3_cli_/);
    expect(client.client_secret).toMatch(/^cred_obv3_sec_/);
    expect(client.client_secret_expires_at).toBe(0);

    // 3. Brand-new learner (zero prior credentials) can request magic link with valid oauthClientId + safe returnTo
    const newLearnerEmail = "new-oauth-learner@example.org";
    const allScopes = [
      OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY,
      OBV3_OAUTH_SCOPES.CREDENTIAL_UPSERT,
      OBV3_OAUTH_SCOPES.PROFILE_READONLY,
      OBV3_OAUTH_SCOPES.PROFILE_UPDATE,
      OBV3_OAUTH_SCOPES.OFFLINE_ACCESS,
    ].join(" ");
    const pkce = makePkcePair();

    const authRedirectRes = await fetch(
      `${live.baseUrl}/ims/ob/v3p0/oauth/authorize?client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent("https://wallet.example.org/callback")}&response_type=code&scope=${encodeURIComponent(allScopes)}&state=st-123&code_challenge=${encodeURIComponent(pkce.challenge)}&code_challenge_method=S256`,
      { redirect: "manual" },
    );
    expect(authRedirectRes.status).toBe(302);
    const consentLocation = authRedirectRes.headers.get("location") ?? "";
    expect(consentLocation).toContain("/backpack/oauth/authorize?");

    const magicReq = await fetch(`${live.baseUrl}/api/learner/auth/magic-link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: newLearnerEmail,
        oauthClientId: client.client_id,
        returnTo: `/backpack/oauth/authorize?client_id=${encodeURIComponent(client.client_id)}`,
      }),
    });
    expect(magicReq.status).toBe(200);
    // Verify a magic link token row was actually created for this brand-new learner
    const mlCount = await prisma.learnerMagicLinkToken.count({
      where: { email: newLearnerEmail },
    });
    expect(mlCount).toBe(1);

    const { cookie: learnerCookie, profileId } = await authenticateLearnerCookie(newLearnerEmail);

    // 4. Learner views OAuth consent context & approves
    const ctxRes = await fetch(
      `${live.baseUrl}/api/learner/oauth/authorize/context?client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent("https://wallet.example.org/callback")}&response_type=code&scope=${encodeURIComponent(allScopes)}&state=st-123&code_challenge=${encodeURIComponent(pkce.challenge)}&code_challenge_method=S256`,
      { headers: { Cookie: `credify_learner_session=${learnerCookie}` } },
    );
    expect(ctxRes.status).toBe(200);
    const ctxJson = (await ctxRes.json()) as {
      client: { clientName: string };
      requestedScopes: string[];
    };
    expect(ctxJson.client.clientName).toBe("Campus Wallet");
    expect(ctxJson.requestedScopes).toHaveLength(5);

    const approveRes = await fetch(`${live.baseUrl}/api/learner/oauth/authorize`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `credify_learner_session=${learnerCookie}`,
      },
      body: JSON.stringify({
        client_id: client.client_id,
        redirect_uri: "https://wallet.example.org/callback",
        response_type: "code",
        scope: allScopes,
        state: "st-123",
        code_challenge: pkce.challenge,
        code_challenge_method: "S256",
        approved: true,
      }),
    });
    expect(approveRes.status).toBe(200);
    const { redirectUrl } = (await approveRes.json()) as { redirectUrl: string };
    const parsedCb = new URL(redirectUrl);
    const authCode = parsedCb.searchParams.get("code") ?? "";
    expect(authCode).toMatch(/^cred_obv3_code_/);
    expect(parsedCb.searchParams.get("scope")).toBe(allScopes);
    expect(parsedCb.searchParams.get("state")).toBe("st-123");

    // 5. Exchange code via client_secret_basic + PKCE S256
    const basicAuth = `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}`;
    const tokenRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: basicAuth,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: authCode,
        redirect_uri: "https://wallet.example.org/callback",
        code_verifier: pkce.verifier,
      }).toString(),
    });
    expect(tokenRes.status).toBe(200);
    const tok1 = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      token_type: string;
    };
    expect(tok1.access_token).toMatch(/^cred_obv3_at_/);
    expect(tok1.refresh_token).toMatch(/^cred_obv3_rt_/);
    expect(tok1.token_type).toBe("Bearer");

    // Cross-isolation check: OB 3.0 token MUST be rejected by /api/v1/credentials and /api/mcp
    const crossV1 = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      headers: { Authorization: `Bearer ${tok1.access_token}` },
    });
    expect(crossV1.status).toBe(401);
    const crossMcp = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tok1.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(crossMcp.status).toBe(401);

    // 6. Refresh token rotation
    const refreshRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: basicAuth,
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tok1.refresh_token,
      }).toString(),
    });
    expect(refreshRes.status).toBe(200);
    const tok2 = (await refreshRes.json()) as { access_token: string; refresh_token: string };
    expect(tok2.access_token).not.toBe(tok1.access_token);
    expect(tok2.refresh_token).not.toBe(tok1.refresh_token);

    // SEC-M6: Rotated predecessor access token MUST immediately return 401
    const rotatedAccessRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/profile`, {
      headers: { Authorization: `Bearer ${tok1.access_token}` },
    });
    expect(rotatedAccessRes.status).toBe(401);

    // 7. GET & PUT /ims/ob/v3p0/profile (tolerates extra OB 3.0 fields, updates DID, blocks email change)
    const getProf = await fetch(`${live.baseUrl}/ims/ob/v3p0/profile`, {
      headers: { Authorization: `Bearer ${tok2.access_token}` },
    });
    expect(getProf.status).toBe(200);
    const profJson = (await getProf.json()) as { id: string; email: string; type: string[] };
    expect(profJson.email).toBe(newLearnerEmail);
    expect(profJson.type).toContain("Profile");

    const learnerDid = "did:key:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH";
    const putProfOk = await fetch(`${live.baseUrl}/ims/ob/v3p0/profile`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tok2.access_token}`,
      },
      body: JSON.stringify({
        "@context": [
          "https://www.w3.org/ns/credentials/v2",
          "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
        ],
        id: learnerDid,
        type: ["Profile"],
        name: "Grace Hopper",
        email: newLearnerEmail,
        description: "Compiler pioneer",
        url: "https://grace.example.org",
        givenName: "Grace",
        phone: "+1-555-0199",
      }),
    });
    expect(putProfOk.status).toBe(200);
    const putProfJson = (await putProfOk.json()) as { id: string; name: string };
    expect(putProfJson.id).toBe(learnerDid);
    expect(putProfJson.name).toBe("Grace Hopper");

    const putProfBadEmail = await fetch(`${live.baseUrl}/ims/ob/v3p0/profile`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tok2.access_token}`,
      },
      body: JSON.stringify({
        id: learnerDid,
        type: ["Profile"],
        name: "Attacker",
        email: "hijack@evil.example.org",
      }),
    });
    expect(putProfBadEmail.status).toBe(400);

    // 8. POST /ims/ob/v3p0/credentials: 415, 422 (EndorsementCredential), 201 VC-JWT, 200 update, 409 downgrade, dedup & soft-delete re-import
    const badMedia = await fetch(`${live.baseUrl}/ims/ob/v3p0/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/xml",
        Authorization: `Bearer ${tok2.access_token}`,
      },
      body: "<badge/>",
    });
    expect(badMedia.status).toBe(415);

    // Issue a real Credify credential + endorsement for this learner
    const issuerOrg = await bootstrapOrg("issuer@f028-host.test", "f028-host-org");
    const issuerHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${issuerOrg.token}`,
      "x-credify-org": issuerOrg.orgId,
      "x-credify-workspace": issuerOrg.workspaceId,
    };

    const endRes = await fetch(`${live.baseUrl}/api/endorsements`, {
      method: "POST",
      headers: issuerHeaders,
      body: JSON.stringify({
        name: "Org Endorsement",
        endorsedTargetId: `did:web:localhost:${issuerOrg.orgSlug}`,
        endorsedTargetType: "PROFILE",
        endorsementComment: "Approved",
      }),
    });
    expect(endRes.status).toBe(201);
    const endJson = (await endRes.json()) as { signedPayloadJson: Record<string, unknown> };

    const rejectEndorsement = await fetch(`${live.baseUrl}/ims/ob/v3p0/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tok2.access_token}`,
      },
      body: JSON.stringify(endJson.signedPayloadJson),
    });
    expect(rejectEndorsement.status).toBe(422);

    const credifyCredRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: issuerHeaders,
      body: JSON.stringify({
        recipientName: "Grace Hopper",
        recipientEmail: newLearnerEmail,
        achievementName: "Systems Mastery",
        achievementDescription: "Mastered distributed systems.",
      }),
    });
    expect(credifyCredRes.status).toBe(201);
    const credifyCred = (await credifyCredRes.json()) as {
      id: string;
      signedPayloadJson: Record<string, unknown>;
    };

    // Upserting an already-issued Credify credential returns 200 OK without duplicating into external rows
    const dedupRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/vc+ld+json",
        Authorization: `Bearer ${tok2.access_token}`,
      },
      body: JSON.stringify(credifyCred.signedPayloadJson),
    });
    expect(dedupRes.status).toBe(200);

    // Upsert external Compact JWS credential (201 insert → 200 newer update → 409 older downgrade)
    const extId = "https://external-jws.example.org/credentials/jws-1";
    const jwsV1 = createExternalEd25519VcJwt({
      credentialId: extId,
      recipientEmail: newLearnerEmail,
      achievementName: "External JWS Badge v1",
      validFrom: "2026-06-01T00:00:00Z",
    });
    const jwsV2 = createExternalEd25519VcJwt({
      credentialId: extId,
      recipientEmail: newLearnerEmail,
      achievementName: "External JWS Badge v2",
      validFrom: "2026-07-01T00:00:00Z",
    });
    // Use same issuer key for update/downgrade check by re-using jwsV1 vs jwsV2? Wait: did:jwk changes per keypair!
    // Generate one stable did:jwk keypair for insert -> upgrade -> downgrade test:
    const extKeyPair = generateKeyPairSync("ed25519");
    const extJwk = extKeyPair.publicKey.export({ format: "jwk" }) as {
      kty: string;
      crv: string;
      x: string;
    };
    const stableDidJwk = `did:jwk:${Buffer.from(
      JSON.stringify({ kty: extJwk.kty, crv: extJwk.crv, x: extJwk.x }),
      "utf8",
    ).toString("base64url")}`;
    const signStableJws = (validFrom: string, name: string) => {
      const h = Buffer.from(
        JSON.stringify({ alg: "EdDSA", typ: "vc+jwt", kid: `${stableDidJwk}#0` }),
        "utf8",
      ).toString("base64url");
      const p = Buffer.from(
        JSON.stringify({
          "@context": [
            "https://www.w3.org/ns/credentials/v2",
            "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
          ],
          id: extId,
          type: ["VerifiableCredential", "OpenBadgeCredential"],
          name,
          issuer: { id: stableDidJwk, type: ["Profile"], name: "Stable JWS Issuer" },
          validFrom,
          credentialSubject: {
            type: ["AchievementSubject"],
            identifier: [
              {
                type: "IdentityObject",
                hashed: false,
                identityHash: newLearnerEmail,
                identityType: "emailAddress",
              },
            ],
            achievement: {
              id: "https://external-jws.example.org/achievements/stable",
              type: ["Achievement"],
              name,
              description: "Stable external achievement.",
              criteria: { narrative: "Pass evaluation." },
            },
          },
        }),
        "utf8",
      ).toString("base64url");
      const sig = sign(null, Buffer.from(`${h}.${p}`, "ascii"), extKeyPair.privateKey).toString(
        "base64url",
      );
      return `${h}.${p}.${sig}`;
    };

    const stableV1 = signStableJws("2026-06-01T00:00:00Z", "External Stable v1");
    const stableV2 = signStableJws("2026-07-01T00:00:00Z", "External Stable v2");
    expect(jwsV1.length).toBeGreaterThan(20);
    expect(jwsV2.length).toBeGreaterThan(20);

    const insRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Authorization: `Bearer ${tok2.access_token}`,
      },
      body: stableV1,
    });
    expect(insRes.status).toBe(201);
    expect(insRes.headers.get("content-type")).toContain("text/plain");
    expect(await insRes.text()).toBe(stableV1);

    const updRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Authorization: `Bearer ${tok2.access_token}`,
      },
      body: stableV2,
    });
    expect(updRes.status).toBe(200);

    const downgradeRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Authorization: `Bearer ${tok2.access_token}`,
      },
      body: stableV1,
    });
    expect(downgradeRes.status).toBe(409);

    // 9. GET /ims/ob/v3p0/credentials returns both Credify JSON-LD & external Compact JWS cleanly
    const listRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/credentials?limit=25&offset=0`, {
      headers: { Authorization: `Bearer ${tok2.access_token}` },
    });
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("x-total-count")).toBe("2");
    expect(listRes.headers.get("link")).toContain('rel="first"');
    const listJson = (await listRes.json()) as {
      credential: Record<string, unknown>[];
      compactJwsString: string[];
    };
    expect(validateGetOpenBadgeCredentialsResponse(listJson).valid).toBe(true);
    expect(listJson.credential).toHaveLength(1);
    expect(listJson.compactJwsString).toEqual([stableV2]);

    // 10. Soft-delete external credential via Learner Backpack & cleanly re-import without P2002
    const backpackRes = await fetch(`${live.baseUrl}/api/learner/backpack`, {
      headers: { Cookie: `credify_learner_session=${learnerCookie}` },
    });
    expect(backpackRes.status).toBe(200);
    const backpack = (await backpackRes.json()) as {
      externalCredentials: Array<{ id: string; recipientVerified: boolean }>;
    };
    expect(backpack.externalCredentials).toHaveLength(1);
    expect(backpack.externalCredentials[0].recipientVerified).toBe(true);

    const delExtRes = await fetch(
      `${live.baseUrl}/api/learner/external-credentials/${backpack.externalCredentials[0].id}`,
      {
        method: "DELETE",
        headers: { Cookie: `credify_learner_session=${learnerCookie}` },
      },
    );
    expect(delExtRes.status).toBe(200);

    // Re-importing the exact same (credentialUri, issuerId) succeeds with 201 Created (partial unique index!)
    const reimportRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain",
        Authorization: `Bearer ${tok2.access_token}`,
      },
      body: stableV2,
    });
    expect(reimportRes.status).toBe(201);

    // 11. RFC 7009 revoke invalid hint returns 400 unsupported_token_type
    const badRevokeRes = await fetch(`${live.baseUrl}/ims/ob/v3p0/oauth/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: basicAuth,
      },
      body: new URLSearchParams({
        token: tok2.access_token,
        token_type_hint: "invalid_hint",
      }).toString(),
    });
    expect(badRevokeRes.status).toBe(400);
    const badRevokeJson = (await badRevokeRes.json()) as { error: string };
    expect(badRevokeJson.error).toBe("unsupported_token_type");

    // 12. DELETE /api/learner/profile atomically scrubs learnerDid, external credentials, and revokes OAuth tokens
    const delProfileRes = await fetch(`${live.baseUrl}/api/learner/profile`, {
      method: "DELETE",
      headers: { Cookie: `credify_learner_session=${learnerCookie}` },
    });
    expect(delProfileRes.status).toBe(200);

    const scrubbedProfile = await prisma.learnerProfile.findUnique({
      where: { id: profileId },
      select: { learnerDid: true, deletedAt: true },
    });
    expect(scrubbedProfile?.learnerDid).toBeNull();
    expect(scrubbedProfile?.deletedAt).not.toBeNull();

    const afterDeleteApi = await fetch(`${live.baseUrl}/ims/ob/v3p0/credentials`, {
      headers: { Authorization: `Bearer ${tok2.access_token}` },
    });
    expect(afterDeleteApi.status).toBe(401);
  });

  it("covers P-256 key isolation, ecdsa-sd-2023 public/holder boundary (zero hmacKey leak), holder derivation, derived verify skipping Step 3 refresh + live Step 4 revocation, PATCH & GDPR erasure fresh hmacKey", async () => {
    const org = await bootstrapOrg("issuer@f028-sd.test", "f028-sd-org");
    const issuerHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${org.token}`,
      "x-credify-org": org.orgId,
      "x-credify-workspace": org.workspaceId,
    };

    // 1. Rotate an explicit P-256 key alongside default Ed25519 key; both appear in did.json
    const rotEd = await fetch(`${live.baseUrl}/api/orgs/current/keys/rotate`, {
      method: "POST",
      headers: issuerHeaders,
      body: JSON.stringify({ algorithm: "Ed25519", keyFragment: "ed-primary" }),
    });
    expect(rotEd.status).toBe(201);

    const rotP256 = await fetch(`${live.baseUrl}/api/orgs/current/keys/rotate`, {
      method: "POST",
      headers: issuerHeaders,
      body: JSON.stringify({ algorithm: "P-256", keyFragment: "p256-sd-1" }),
    });
    expect(rotP256.status).toBe(201);
    const p256Key = (await rotP256.json()) as {
      algorithm: string;
      publicKeyJwk: { kty: string; crv: string; x: string; y?: string };
    };
    expect(p256Key.algorithm).toBe("P-256");
    expect(p256Key.publicKeyJwk.kty).toBe("EC");
    expect(p256Key.publicKeyJwk.crv).toBe("P-256");
    expect(typeof p256Key.publicKeyJwk.y).toBe("string");

    const didRes = await fetch(`${live.baseUrl}/orgs/${org.orgId}/did.json`);
    expect(didRes.status).toBe(200);
    const didDoc = (await didRes.json()) as {
      verificationMethod: Array<{ id: string; publicKeyMultibase: string }>;
    };
    expect(didDoc.verificationMethod.some((vm) => vm.id.endsWith("#ed-primary"))).toBe(true);
    expect(didDoc.verificationMethod.some((vm) => vm.id.endsWith("#p256-sd-1"))).toBe(true);

    // 2. Create achievement with defaultCryptosuite = "ecdsa-sd-2023"
    const achRes = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers: issuerHeaders,
      body: JSON.stringify({
        name: "Privacy-Preserving Degree",
        description: "W3C ecdsa-sd-2023 selective disclosure achievement.",
        defaultCryptosuite: "ecdsa-sd-2023",
      }),
    });
    expect(achRes.status).toBe(201);
    const ach = (await achRes.json()) as { id: string; defaultCryptosuite: string };
    expect(ach.defaultCryptosuite).toBe("ecdsa-sd-2023");

    // 3. Issue two ecdsa-sd-2023 credentials (one for derive+revoke, one for GDPR erasure)
    const learnerEmail = "sd-holder@example.org";
    const issueCred = async (role: string) => {
      const res = await fetch(`${live.baseUrl}/api/credentials`, {
        method: "POST",
        headers: issuerHeaders,
        body: JSON.stringify({
          recipientName: "Ada Lovelace",
          recipientEmail: learnerEmail,
          achievementName: "Privacy-Preserving Degree",
          achievementDescription: "W3C ecdsa-sd-2023 selective disclosure achievement.",
          cryptosuite: "ecdsa-sd-2023",
          subjectMetadata: {
            role,
            creditsEarned: 12,
          },
          evidence: [
            {
              id: "https://portfolio.example.org/capstone",
              name: "Capstone Project",
              narrative: "Built a privacy-preserving credential engine.",
            },
          ],
        }),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as {
        id: string;
        cryptosuite: string;
        signedPayloadJson: Record<string, unknown>;
      };
    };

    const cred1 = await issueCred("Principal Cryptographer");
    const cred2 = await issueCred("Security Auditor");
    expect(cred1.cryptosuite).toBe("ecdsa-sd-2023");
    const baseProofValue1 = (cred1.signedPayloadJson.proof as { proofValue: string }).proofValue;
    const decodedBase1 = decodeEcdsaSdProofValue(baseProofValue1);
    expect(decodedBase1.kind).toBe("base");

    // 4. Strict Public Boundary: /api/public/credentials/:id NEVER exposes 0xd9 0x5d 0x00 base proof or hmacKey!
    const pubJsonRes = await fetch(`${live.baseUrl}/api/public/credentials/${cred1.id}`);
    expect(pubJsonRes.status).toBe(200);
    const pubJson = (await pubJsonRes.json()) as {
      proof: { proofValue: string; cryptosuite: string };
      credentialSubject: Record<string, unknown>;
      evidence?: unknown;
    };
    expect(pubJson.proof.cryptosuite).toBe("ecdsa-sd-2023");
    const decodedPub = decodeEcdsaSdProofValue(pubJson.proof.proofValue);
    expect(decodedPub.kind).toBe("derived");
    expect(pubJson.credentialSubject.role).toBeUndefined();
    expect(pubJson.evidence).toBeUndefined();

    // Public verification of public derived artifact succeeds cleanly
    const verifyPubRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: pubJson }),
    });
    expect(verifyPubRes.status).toBe(200);
    const verifyPub = (await verifyPubRes.json()) as {
      valid: boolean;
      status: string;
      cryptosuite: string;
      refreshed: boolean;
      selectiveDisclosure: { isDerivedProof: boolean; isBaseProof: boolean };
    };
    expect(verifyPub.valid).toBe(true);
    expect(verifyPub.status).toBe("VALID");
    expect(verifyPub.cryptosuite).toBe("ecdsa-sd-2023");
    expect(verifyPub.refreshed).toBe(false);
    expect(verifyPub.selectiveDisclosure.isDerivedProof).toBe(true);

    // 5. Holder authenticates, sees canDeriveSelectiveDisclosure = true, and derives revealing /credentialSubject/role ONLY
    const { cookie: holderCookie } = await authenticateLearnerCookie(learnerEmail);
    const bpRes = await fetch(`${live.baseUrl}/api/learner/backpack`, {
      headers: { Cookie: `credify_learner_session=${holderCookie}` },
    });
    expect(bpRes.status).toBe(200);
    const bpJson = (await bpRes.json()) as {
      credentials: Array<{
        id: string;
        cryptosuite: string;
        canDeriveSelectiveDisclosure: boolean;
        disclosablePointers: string[];
      }>;
    };
    const bpCred1 = bpJson.credentials.find((c) => c.id === cred1.id);
    expect(bpCred1?.canDeriveSelectiveDisclosure).toBe(true);
    expect(bpCred1?.disclosablePointers).toContain("/credentialSubject/role");

    const deriveRes = await fetch(`${live.baseUrl}/api/learner/credentials/${cred1.id}/derive`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `credify_learner_session=${holderCookie}`,
      },
      body: JSON.stringify({ selectivePointers: ["/credentialSubject/role"] }),
    });
    expect(deriveRes.status).toBe(200);
    const derived = (await deriveRes.json()) as {
      cryptosuite: string;
      derivedCredential: {
        credentialSubject: { role?: string; creditsEarned?: number };
        evidence?: unknown;
        proof: { proofValue: string };
      };
    };
    expect(derived.cryptosuite).toBe("ecdsa-sd-2023");
    expect(derived.derivedCredential.credentialSubject.role).toBe("Principal Cryptographer");
    expect(derived.derivedCredential.credentialSubject.creditsEarned).toBeUndefined();
    expect(derived.derivedCredential.evidence).toBeUndefined();
    expect(decodeEcdsaSdProofValue(derived.derivedCredential.proof.proofValue).kind).toBe(
      "derived",
    );

    // Verify derived credential: passes, skips Step 3 refresh, preserves revealed role
    const verifyDerived = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: derived.derivedCredential }),
    });
    expect(verifyDerived.status).toBe(200);
    const verifyDerivedJson = (await verifyDerived.json()) as {
      valid: boolean;
      status: string;
      refreshed: boolean;
      selectiveDisclosure: { isDerivedProof: boolean };
    };
    expect(verifyDerivedJson.valid).toBe(true);
    expect(verifyDerivedJson.status).toBe("VALID");
    expect(verifyDerivedJson.refreshed).toBe(false);
    expect(verifyDerivedJson.selectiveDisclosure.isDerivedProof).toBe(true);

    // 6. Live PATCH preserves ecdsa-sd-2023 and regenerates derived publicSignedPayloadJson
    const patchRes = await fetch(`${live.baseUrl}/api/credentials/${cred1.id}`, {
      method: "PATCH",
      headers: issuerHeaders,
      body: JSON.stringify({ achievementName: "Privacy-Preserving Degree (Honors)" }),
    });
    expect(patchRes.status).toBe(200);
    const patchedPub = await fetch(`${live.baseUrl}/api/public/credentials/${cred1.id}`);
    const patchedPubJson = (await patchedPub.json()) as {
      proof: { proofValue: string };
      credentialSubject: { achievement: { name: string } };
    };
    expect(patchedPubJson.credentialSubject.achievement.name).toBe(
      "Privacy-Preserving Degree (Honors)",
    );
    expect(decodeEcdsaSdProofValue(patchedPubJson.proof.proofValue).kind).toBe("derived");

    // 7. Revoke cred1 → previously derived copy IMMEDIATELY verifies as REVOKED via live Step 4 Bitstring check
    const revokeRes = await fetch(`${live.baseUrl}/api/credentials/${cred1.id}/revoke`, {
      method: "POST",
      headers: issuerHeaders,
      body: JSON.stringify({ reason: "Revoked during E2E test" }),
    });
    expect(revokeRes.status).toBe(200);

    const verifyAfterRevoke = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: derived.derivedCredential }),
    });
    expect(verifyAfterRevoke.status).toBe(200);
    const verifyRevokedJson = (await verifyAfterRevoke.json()) as {
      valid: boolean;
      status: string;
    };
    expect(verifyRevokedJson.valid).toBe(false);
    expect(verifyRevokedJson.status).toBe("REVOKED");

    // 8. GDPR Erasure re-signs cred2 with a fresh hmacKey (zero correlation across erasure!)
    const beforeEraseBase = decodeEcdsaSdProofValue(
      (cred2.signedPayloadJson.proof as { proofValue: string }).proofValue,
    );
    expect(beforeEraseBase.kind).toBe("base");

    const eraseRes = await fetch(`${live.baseUrl}/api/orgs/current/privacy/dsar/erase`, {
      method: "POST",
      headers: issuerHeaders,
      body: JSON.stringify({
        email: learnerEmail,
        confirmEmail: learnerEmail,
        reason: "GDPR Article 17 erasure test",
      }),
    });
    expect(eraseRes.status).toBe(200);

    const afterEraseRow = await prisma.issuedCredential.findUnique({
      where: { id: cred2.id },
      select: { signedPayloadJson: true, publicSignedPayloadJson: true, cryptosuite: true },
    });
    expect(afterEraseRow?.cryptosuite).toBe("ecdsa-sd-2023");
    const afterEraseBase = decodeEcdsaSdProofValue(
      (
        (afterEraseRow?.signedPayloadJson as Record<string, unknown>).proof as {
          proofValue: string;
        }
      ).proofValue,
    );
    expect(afterEraseBase.kind).toBe("base");
    if (beforeEraseBase.kind === "base" && afterEraseBase.kind === "base") {
      expect(Buffer.from(afterEraseBase.hmacKey).equals(Buffer.from(beforeEraseBase.hmacKey))).toBe(
        false,
      );
    }
    const afterErasePublic = decodeEcdsaSdProofValue(
      (
        (afterEraseRow?.publicSignedPayloadJson as Record<string, unknown>).proof as {
          proofValue: string;
        }
      ).proofValue,
    );
    expect(afterErasePublic.kind).toBe("derived");
  });
});
