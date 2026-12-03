import {
  createHmac,
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  randomUUID,
  type JsonWebKeyInput,
} from "node:crypto";
import http from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaService, RolesService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
} from "./helpers/e2e-app.js";

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function verifyRs256JwtWithJwks(
  jwt: string,
  jwks: { keys: Array<Record<string, unknown>> },
  expected: { issuer: string; audience: string },
): { header: Record<string, unknown>; payload: Record<string, unknown> } {
  const parts = jwt.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid JWT format");
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
  const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    throw new Error(`No JWK found for kid=${String(header.kid)}`);
  }
  const pubKey = createPublicKey({ key: jwk as JsonWebKeyInput["key"], format: "jwk" });
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  if (!verifier.verify(pubKey, Buffer.from(sigB64, "base64url"))) {
    throw new Error("RS256 signature verification failed");
  }
  if (payload.iss !== expected.issuer || payload.aud !== expected.audience) {
    throw new Error("Unexpected iss/aud claims");
  }
  return { header, payload };
}

describe("F016 Live E2E: Native LTI 1.3 OIDC, Deep Linking 2.0, AGS Grade Gate, Concurrency Lock & Law #8 Webhooks", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  const originalEnv = { ...process.env };

  // Mock LMS platform server state
  const platformKeyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const platformKid = "mock-lms-key-1";
  const platformPublicJwk = {
    ...(platformKeyPair.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
    kty: "RSA",
    alg: "RS256",
    use: "sig",
    kid: platformKid,
  };
  let mockLmsServer: http.Server;
  let mockLmsBaseUrl: string;
  let mockAgsScore = 0.65;

  async function resetDbAndRedis(): Promise<void> {
    const schema = resolveE2eDatabaseSchema();
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      `SELECT tablename FROM pg_tables WHERE schemaname = '${schema}' AND tablename NOT IN ('_prisma_migrations', 'roles')`,
    );
    if (tables.length > 0) {
      const quoted = tables.map((t) => `"${schema}"."${t.tablename}"`).join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
    }
    await flushE2eRedis();
    await rolesService.ensureSystemRoles();
  }

  async function bootstrapWorkspace() {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "LMS Admin",
        email: "lms-admin@acme.edu",
        password: "SuperSecretPassword123!",
      }),
    });
    expect(reg.status).toBe(201);
    const { accessToken } = (await reg.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name: "LTI University", slug: "lti-university" }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };

    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
      "x-credify-org": orgBody.organization.id,
      "x-credify-workspace": orgBody.defaultWorkspace.id,
    };

    const tplRes = await fetch(`${live.baseUrl}/api/templates`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "CS101 Official Certificate",
        format: "CERTIFICATE_A4_LANDSCAPE",
        widthPx: 1684,
        heightPx: 1191,
        defaultAchievementName: "CS101 Distributed Systems",
        defaultAchievementDescription: "Completed CS101 with honors.",
        elements: [],
      }),
    });
    expect(tplRes.status).toBe(201);
    const tpl = (await tplRes.json()) as { id: string };

    return {
      headers,
      orgId: orgBody.organization.id,
      workspaceId: orgBody.defaultWorkspace.id,
      templateId: tpl.id,
    };
  }

  async function signPlatformIdToken(claims: Record<string, unknown>): Promise<string> {
    const nowSec = Math.floor(Date.now() / 1000);
    const headerB64 = toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: platformKid }));
    const payloadB64 = toBase64Url(
      JSON.stringify({
        ...claims,
        iss: mockLmsBaseUrl,
        aud: "lms-client-1",
        iat: nowSec,
        exp: nowSec + 300,
      }),
    );
    const signer = createSign("RSA-SHA256");
    signer.update(`${headerB64}.${payloadB64}`);
    signer.end();
    const sigB64 = toBase64Url(signer.sign(platformKeyPair.privateKey));
    return `${headerB64}.${payloadB64}.${sigB64}`;
  }

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
    process.env.BILLING_ENABLED = "false";

    mockLmsServer = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json");
      if (url.pathname === "/jwks.json") {
        res.end(JSON.stringify({ keys: [platformPublicJwk] }));
        return;
      }
      if (url.pathname === "/oauth2/token") {
        res.end(JSON.stringify({ access_token: "mock-ags-access-token", token_type: "Bearer" }));
        return;
      }
      if (url.pathname === "/courses/cs101/lineitems/1/results") {
        // Verify Moodle ?type_id=1 query parameter was preserved alongside user_id!
        if (url.searchParams.get("type_id") !== "1") {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "Missing Moodle type_id=1 query param" }));
          return;
        }
        const userId = url.searchParams.get("user_id") ?? "learner-1";
        res.end(
          JSON.stringify([
            {
              id: "res-1",
              userId,
              resultScore: mockAgsScore,
              resultMaximum: 1,
            },
          ]),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Not found" }));
    });

    await new Promise<void>((resolve) => mockLmsServer.listen(0, "127.0.0.1", () => resolve()));
    const addr = mockLmsServer.address();
    mockLmsBaseUrl = addr && typeof addr !== "string" ? `http://127.0.0.1:${addr.port}` : "";

    live = await createLiveBackendApp();
    process.env.API_BASE_URL = `${live.baseUrl}/api`;
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    process.env.FRONTEND_URL = "http://localhost:3000";
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
  });

  afterAll(async () => {
    await live.close();
    await new Promise<void>((resolve) => mockLmsServer.close(() => resolve()));
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
    process.env.API_BASE_URL = `${live.baseUrl}/api`;
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    mockAgsScore = 0.65;
    await resetDbAndRedis();
  });

  it("AC-1..AC-5: runs full LTI 1.3 OIDC + Deep Linking 2.0 + AGS score gate + concurrent double-click lock + replay rejection + Law #8 webhook + soft-delete cascade", async () => {
    const { headers, workspaceId, templateId } = await bootstrapWorkspace();

    // 1. AC-1: Create LMS Registration (deploymentId: null to verify learner-first pinning)
    const createRegRes = await fetch(`${live.baseUrl}/api/lms/registrations`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Acme Mock LMS",
        issuer: mockLmsBaseUrl,
        clientId: "lms-client-1",
        deploymentId: null,
        authLoginUrl: `${mockLmsBaseUrl}/oidc/auth`,
        authTokenUrl: `${mockLmsBaseUrl}/oauth2/token`,
        jwksUrl: `${mockLmsBaseUrl}/jwks.json`,
        platformInstanceOrigin: mockLmsBaseUrl,
      }),
    });
    expect(createRegRes.status).toBe(201);
    const registration = (await createRegRes.json()) as {
      id: string;
      toolKeyKid: string;
      toolUrls: { oidcLoginUrl: string; launchUrl: string; jwksUrl: string };
    };
    expect("encryptedToolPrivateKey" in registration).toBe(false);

    // Verify per-registration JWKS and /.well-known/lti-jwks.json
    const regJwksRes = await fetch(registration.toolUrls.jwksUrl);
    expect(regJwksRes.status).toBe(200);
    const regJwks = (await regJwksRes.json()) as { keys: Array<{ kid: string }> };
    expect(regJwks.keys).toHaveLength(1);
    expect(regJwks.keys[0]?.kid).toBe(registration.toolKeyKid);

    const wellKnownJwksRes = await fetch(`${live.baseUrl}/.well-known/lti-jwks.json`);
    expect(wellKnownJwksRes.status).toBe(200);
    const wellKnownJwks = (await wellKnownJwksRes.json()) as { keys: Array<{ kid: string }> };
    expect(wellKnownJwks.keys.some((k) => k.kid === registration.toolKeyKid)).toBe(true);

    // Helper: initiate OIDC login with extra vendor params (must not trigger ValidationPipe 400!)
    async function runOidcLogin(targetUri: string): Promise<{ state: string; nonce: string }> {
      const loginUrl = new URL(registration.toolUrls.oidcLoginUrl);
      loginUrl.searchParams.set("login_hint", "hint-user-1");
      loginUrl.searchParams.set("lti_message_hint", "opaque-msg-1");
      loginUrl.searchParams.set("target_link_uri", targetUri);
      loginUrl.searchParams.set("lti_storage_target", "_parent");
      loginUrl.searchParams.set("canvas_region", "us-east-1");

      const res = await fetch(loginUrl.toString(), { redirect: "manual" });
      expect(res.status).toBe(302);
      const location = new URL(res.headers.get("location")!);
      expect(location.searchParams.get("login_hint")).toBe("hint-user-1");
      expect(location.searchParams.get("lti_message_hint")).toBe("opaque-msg-1");
      return {
        state: location.searchParams.get("state")!,
        nonce: location.searchParams.get("nonce")!,
      };
    }

    // 2. AC-3: Instructor LtiDeepLinkingRequest posted to /api/lti/launch (Moodle/Open edX behavior)
    const dlLogin = await runOidcLogin(registration.toolUrls.launchUrl);
    const dlIdToken = await signPlatformIdToken({
      sub: "instructor-1",
      name: "Prof Ada",
      email: "prof@acme.edu",
      nonce: dlLogin.nonce,
      jti: randomUUID(),
      "https://purl.imsglobal.org/spec/lti/claim/message_type": "LtiDeepLinkingRequest",
      "https://purl.imsglobal.org/spec/lti/claim/version": "1.3.0",
      "https://purl.imsglobal.org/spec/lti/claim/deployment_id": "deploy-prod-1",
      "https://purl.imsglobal.org/spec/lti/claim/target_link_uri": registration.toolUrls.launchUrl,
      "https://purl.imsglobal.org/spec/lti/claim/roles": [
        "http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor",
      ],
      "https://purl.imsglobal.org/spec/lti/claim/context": {
        id: "course-cs101",
        title: "CS101 Distributed Systems",
      },
      "https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings": {
        deep_link_return_url: `${mockLmsBaseUrl}/deep_link/return`,
        data: "csrf-123",
      },
      "https://purl.imsglobal.org/spec/lti-ags/claim/endpoint": {
        lineitem: `${mockLmsBaseUrl}/courses/cs101/lineitems/1?type_id=1`,
        scope: ["https://purl.imsglobal.org/spec/lti-ags/scope/result.readonly"],
      },
    });

    const dlForm = new URLSearchParams({
      id_token: dlIdToken,
      state: dlLogin.state,
      utf8: "✓",
    });
    const dlLaunchRes = await fetch(registration.toolUrls.launchUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: dlForm.toString(),
      redirect: "manual",
    });
    expect(dlLaunchRes.status).toBe(303);
    const dlRedirect = dlLaunchRes.headers.get("location")!;
    expect(dlRedirect).toContain("/lti/deep-link#session=");
    const sessionJwt = decodeURIComponent(dlRedirect.split("#session=")[1]!);

    // Verify HKDF isolation: credify-lti-deep-link JWT gets 401 on /api/orgs & /api/learner/backpack
    const orgProbe = await fetch(`${live.baseUrl}/api/orgs`, {
      headers: { Authorization: `Bearer ${sessionJwt}` },
    });
    expect(orgProbe.status).toBe(401);

    const backpackProbe = await fetch(`${live.baseUrl}/api/learner/backpack`, {
      headers: { Authorization: `Bearer ${sessionJwt}` },
    });
    expect(backpackProbe.status).toBe(401);

    // Complete Deep Linking with minimumScorePct: 80
    const completeRes = await fetch(`${live.baseUrl}/api/lti/deep-link/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionJwt}`,
      },
      body: JSON.stringify({
        templateId,
        minimumScorePct: 80,
      }),
    });
    expect(completeRes.status).toBe(200);
    const completed = (await completeRes.json()) as {
      rule: { id: string };
      deepLinkReturnUrl: string;
      jwt: string;
    };
    const verifiedDl = verifyRs256JwtWithJwks(completed.jwt, regJwks, {
      issuer: "lms-client-1",
      audience: mockLmsBaseUrl,
    });
    expect(verifiedDl.payload["https://purl.imsglobal.org/spec/lti-dl/claim/data"]).toBe(
      "csrf-123",
    );

    // Verify deploymentId was pinned on first verified launch!
    const pinnedReg = await prisma.lmsRegistration.findUnique({
      where: { id: registration.id },
      select: { deploymentId: true },
    });
    expect(pinnedReg?.deploymentId).toBe("deploy-prod-1");

    // 3. AC-4: Learner launch with AGS score 65% (< 80%) -> SKIPPED_SCORE & 0 credentials
    const lowLogin = await runOidcLogin(registration.toolUrls.launchUrl);
    const lowToken = await signPlatformIdToken({
      sub: "learner-1",
      name: "Grace Learner",
      email: "grace@acme.edu",
      nonce: lowLogin.nonce,
      jti: randomUUID(),
      "https://purl.imsglobal.org/spec/lti/claim/message_type": "LtiResourceLinkRequest",
      "https://purl.imsglobal.org/spec/lti/claim/version": "1.3.0",
      "https://purl.imsglobal.org/spec/lti/claim/deployment_id": "deploy-prod-1",
      "https://purl.imsglobal.org/spec/lti/claim/target_link_uri": registration.toolUrls.launchUrl,
      "https://purl.imsglobal.org/spec/lti/claim/roles": [
        "http://purl.imsglobal.org/vocab/lis/v2/membership#Learner",
      ],
      "https://purl.imsglobal.org/spec/lti/claim/context": { id: "course-cs101" },
      "https://purl.imsglobal.org/spec/lti/claim/custom": { credify_rule_id: completed.rule.id },
    });

    const lowLaunchRes = await fetch(registration.toolUrls.launchUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ id_token: lowToken, state: lowLogin.state }).toString(),
      redirect: "manual",
    });
    expect(lowLaunchRes.status).toBe(200);
    expect(await lowLaunchRes.text()).toContain("65.0%");
    expect(await prisma.issuedCredential.count({ where: { workspaceId } })).toBe(0);

    // 4. AC-4: Update mock AGS score to 92% and fire TWO concurrent launches for learner-1!
    mockAgsScore = 0.92;
    const [loginA, loginB] = await Promise.all([
      runOidcLogin(registration.toolUrls.launchUrl),
      runOidcLogin(registration.toolUrls.launchUrl),
    ]);
    const [tokenA, tokenB] = await Promise.all([
      signPlatformIdToken({
        sub: "learner-1",
        name: "Grace Learner",
        email: "grace@acme.edu",
        nonce: loginA.nonce,
        jti: randomUUID(),
        "https://purl.imsglobal.org/spec/lti/claim/message_type": "LtiResourceLinkRequest",
        "https://purl.imsglobal.org/spec/lti/claim/version": "1.3.0",
        "https://purl.imsglobal.org/spec/lti/claim/deployment_id": "deploy-prod-1",
        "https://purl.imsglobal.org/spec/lti/claim/target_link_uri":
          registration.toolUrls.launchUrl,
        "https://purl.imsglobal.org/spec/lti/claim/roles": [
          "http://purl.imsglobal.org/vocab/lis/v2/membership#Learner",
        ],
        "https://purl.imsglobal.org/spec/lti/claim/context": { id: "course-cs101" },
        "https://purl.imsglobal.org/spec/lti/claim/custom": { credify_rule_id: completed.rule.id },
      }),
      signPlatformIdToken({
        sub: "learner-1",
        name: "Grace Learner",
        email: "grace@acme.edu",
        nonce: loginB.nonce,
        jti: randomUUID(),
        "https://purl.imsglobal.org/spec/lti/claim/message_type": "LtiResourceLinkRequest",
        "https://purl.imsglobal.org/spec/lti/claim/version": "1.3.0",
        "https://purl.imsglobal.org/spec/lti/claim/deployment_id": "deploy-prod-1",
        "https://purl.imsglobal.org/spec/lti/claim/target_link_uri":
          registration.toolUrls.launchUrl,
        "https://purl.imsglobal.org/spec/lti/claim/roles": [
          "http://purl.imsglobal.org/vocab/lis/v2/membership#Learner",
        ],
        "https://purl.imsglobal.org/spec/lti/claim/context": { id: "course-cs101" },
        "https://purl.imsglobal.org/spec/lti/claim/custom": { credify_rule_id: completed.rule.id },
      }),
    ]);

    const [resA, resB] = await Promise.all([
      fetch(registration.toolUrls.launchUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ id_token: tokenA, state: loginA.state }).toString(),
        redirect: "manual",
      }),
      fetch(registration.toolUrls.launchUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ id_token: tokenB, state: loginB.state }).toString(),
        redirect: "manual",
      }),
    ]);

    const statuses = [resA.status, resB.status];
    expect(statuses).toContain(303);
    const redirectLocation =
      resA.status === 303 ? resA.headers.get("location") : resB.headers.get("location");
    expect(redirectLocation).toMatch(/\/c\/.+\?embed=1$/);
    // Atomic PROCESSING lock guarantees at most 1 IssuedCredential!
    expect(await prisma.issuedCredential.count({ where: { workspaceId } })).toBe(1);

    // Replaying captured id_token + state is rejected (401)
    const replayRes = await fetch(registration.toolUrls.launchUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ id_token: tokenA, state: loginA.state }).toString(),
      redirect: "manual",
    });
    expect(replayRes.status).toBe(401);

    // 5. AC-5: Create rule via API (returning one-time webhook secret), send signed webhook, test tampered t & soft-delete cascade
    const ruleRes = await fetch(`${live.baseUrl}/api/lms/rules`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        registrationId: registration.id,
        templateId,
        contextId: "course-moodle-202",
        contextTitle: "Moodle Security Track",
      }),
    });
    expect(ruleRes.status).toBe(201);
    const createdRule = (await ruleRes.json()) as {
      rule: { id: string };
      webhookUrl: string;
      webhookSecret: string;
    };

    const webhookBody = JSON.stringify({
      eventId: "moodle-evt-1",
      lmsUserSub: "moodle-learner-7",
      recipientName: "Alan Turing",
      recipientEmail: "alan@acme.edu",
      contextId: "course-moodle-202",
      extraVendorField: "ignored-safely-under-law-8",
    });
    const ts = Math.floor(Date.now() / 1000);
    const hmac = createHmac("sha256", createdRule.webhookSecret)
      .update(`${ts}.${webhookBody}`, "utf8")
      .digest("hex");

    // Valid signed webhook -> 200 ISSUED
    const whOk = await fetch(createdRule.webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Credify-Lms-Signature": `t=${ts},v1=${hmac}`,
      },
      body: webhookBody,
    });
    expect(whOk.status).toBe(200);
    const whOkBody = (await whOk.json()) as {
      status: string;
      duplicate: boolean;
      credentialId: string;
    };
    expect(whOkBody.status).toBe("ISSUED");
    expect(whOkBody.duplicate).toBe(false);
    expect(whOkBody.credentialId).toBeTruthy();

    // Duplicate learner webhook -> 200 duplicate: true (0 extra credentials)
    const whDup = await fetch(createdRule.webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Credify-Lms-Signature": `t=${ts},v1=${hmac}`,
      },
      body: webhookBody,
    });
    expect(whDup.status).toBe(200);
    const whDupBody = (await whDup.json()) as { duplicate: boolean };
    expect(whDupBody.duplicate).toBe(true);
    expect(await prisma.issuedCredential.count({ where: { workspaceId } })).toBe(2);

    // Tampered t with same signature -> 400
    const whTampered = await fetch(createdRule.webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Credify-Lms-Signature": `t=${ts + 5},v1=${hmac}`,
      },
      body: webhookBody,
    });
    expect(whTampered.status).toBe(400);

    // AC-3 edge case: Learner attempting LtiDeepLinkingRequest is rejected with 403 HTML card
    const learnerDlLogin = await runOidcLogin(registration.toolUrls.launchUrl);
    const learnerDlToken = await signPlatformIdToken({
      sub: "learner-dl-1",
      name: "Learner Attempt",
      email: "learner-dl@acme.edu",
      nonce: learnerDlLogin.nonce,
      jti: randomUUID(),
      "https://purl.imsglobal.org/spec/lti/claim/message_type": "LtiDeepLinkingRequest",
      "https://purl.imsglobal.org/spec/lti/claim/version": "1.3.0",
      "https://purl.imsglobal.org/spec/lti/claim/deployment_id": "deploy-prod-1",
      "https://purl.imsglobal.org/spec/lti/claim/target_link_uri": registration.toolUrls.launchUrl,
      "https://purl.imsglobal.org/spec/lti/claim/roles": [
        "http://purl.imsglobal.org/vocab/lis/v2/membership#Learner",
      ],
      "https://purl.imsglobal.org/spec/lti/claim/context": {
        id: "course-cs101",
        title: "CS101",
      },
      "https://purl.imsglobal.org/spec/lti-dl/claim/deep_linking_settings": {
        deep_link_return_url: `${mockLmsBaseUrl}/deep_link/return`,
        data: "csrf-learner",
      },
    });
    const learnerDlRes = await fetch(registration.toolUrls.launchUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        id_token: learnerDlToken,
        state: learnerDlLogin.state,
      }).toString(),
      redirect: "manual",
    });
    expect(learnerDlRes.status).toBe(403);
    expect(await learnerDlRes.text()).toContain("Instructor");

    // AC-5 edge case: Cloud quota exhaustion on webhook records sanitized FAILED LmsIssuanceEvent without throwing
    const currentOrgId = headers["x-credify-org"]!;
    const prevBilling = process.env.BILLING_ENABLED;
    process.env.BILLING_ENABLED = "true";
    try {
      await prisma.organization.update({
        where: { id: currentOrgId },
        data: {
          planTier: "FREE",
          periodCredentialsIssued: 1000,
          annualCredentialsIssued: 1000,
          annualPeriodStart: new Date(Date.now() - 86_400_000),
          annualPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
        },
      });
      const quotaBody = JSON.stringify({
        eventId: "moodle-evt-quota",
        lmsUserSub: "moodle-learner-quota",
        recipientName: "Quota Learner",
        recipientEmail: "quota-learner@acme.edu",
        contextId: "course-moodle-202",
      });
      const quotaTs = Math.floor(Date.now() / 1000);
      const quotaHmac = createHmac("sha256", createdRule.webhookSecret)
        .update(`${quotaTs}.${quotaBody}`, "utf8")
        .digest("hex");
      const whQuota = await fetch(createdRule.webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Credify-Lms-Signature": `t=${quotaTs},v1=${quotaHmac}`,
        },
        body: quotaBody,
      });
      expect(whQuota.status).toBe(200);
      const whQuotaBody = (await whQuota.json()) as { status: string; errorMessage?: string };
      expect(whQuotaBody.status).toBe("FAILED");
      const failedEvent = await prisma.lmsIssuanceEvent.findFirst({
        where: { ruleId: createdRule.rule.id, lmsUserSub: "moodle-learner-quota" },
        select: { status: true, errorMessage: true },
      });
      expect(failedEvent?.status).toBe("FAILED");
      expect(failedEvent?.errorMessage).toBeTruthy();
    } finally {
      if (prevBilling === undefined) delete process.env.BILLING_ENABLED;
      else process.env.BILLING_ENABLED = prevBilling;
    }

    // Fallback /api/lti/login fails closed (400) when multiple active registrations share (iss, client_id)
    const ws2Res = await fetch(`${live.baseUrl}/api/workspaces`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Secondary LMS WS", slug: "secondary-lms-ws" }),
    });
    expect(ws2Res.status).toBe(201);
    const ws2Id = ((await ws2Res.json()) as { id: string }).id;
    const reg2Res = await fetch(`${live.baseUrl}/api/lms/registrations`, {
      method: "POST",
      headers: {
        ...headers,
        "x-credify-workspace": ws2Id,
      },
      body: JSON.stringify({
        name: "Second Canvas Registration",
        issuer: mockLmsBaseUrl,
        clientId: "lms-client-1",
        deploymentId: null,
        authLoginUrl: `${mockLmsBaseUrl}/oidc/auth`,
        authTokenUrl: `${mockLmsBaseUrl}/oauth2/token`,
        jwksUrl: `${mockLmsBaseUrl}/jwks.json`,
        platformInstanceOrigin: mockLmsBaseUrl,
      }),
    });
    expect(reg2Res.status).toBe(201);

    const ambiguousLoginRes = await fetch(
      `${live.baseUrl}/api/lti/login?iss=${encodeURIComponent(mockLmsBaseUrl)}&client_id=${encodeURIComponent("lms-client-1")}&login_hint=h1&target_link_uri=${encodeURIComponent(registration.toolUrls.launchUrl)}`,
      { redirect: "manual" },
    );
    expect(ambiguousLoginRes.status).toBe(400);

    // Soft-delete registration cascades to child rules -> subsequent webhook returns 404
    const delRegRes = await fetch(`${live.baseUrl}/api/lms/registrations/${registration.id}`, {
      method: "DELETE",
      headers,
    });
    expect(delRegRes.status).toBe(200);

    const whAfterDelete = await fetch(createdRule.webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Credify-Lms-Signature": `t=${ts},v1=${hmac}`,
      },
      body: webhookBody,
    });
    expect(whAfterDelete.status).toBe(404);
  });
});
