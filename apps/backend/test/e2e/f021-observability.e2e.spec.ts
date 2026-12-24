import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  EmailService,
  MetricsService,
  PrismaService,
  RolesService,
  startMetricsServer,
  type MetricsServerHandle,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F021 Observability Spine — X-Request-Id, Internal Prometheus /metrics & Domain Counters (Live E2E)", () => {
  const originalEnv = { ...process.env };
  let live: LiveBackendApp;
  let metricsServer: MetricsServerHandle;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let emailService: EmailService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.EMAIL_PROVIDER = "console";

    live = await createLiveBackendApp();
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;

    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    emailService = live.app.get(EmailService);
    const metricsService = live.app.get(MetricsService);

    metricsServer = await startMetricsServer({
      metricsService,
      host: "127.0.0.1",
      port: 0,
    });
  });

  beforeEach(async () => {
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
    process.env = { ...originalEnv };
    if (metricsServer) {
      await metricsServer.close();
    }
    if (live) {
      await live.close();
    }
  });

  it("propagates/generates X-Request-Id, blocks /metrics on public port, and increments internal Prometheus RED & domain metrics (AC-2, AC-4)", async () => {
    // 1. X-Request-Id propagation and generation
    const inboundId = "req-trace-f021-123";
    const healthEcho = await fetch(`${live.baseUrl}/api/health/live`, {
      headers: { "X-Request-Id": inboundId },
    });
    expect(healthEcho.status).toBe(200);
    expect(healthEcho.headers.get("x-request-id")).toBe(inboundId);

    const generatedRes = await fetch(`${live.baseUrl}/api/health/live`, {
      headers: { "X-Request-Id": "unsafe id with spaces!" },
    });
    const generatedId = generatedRes.headers.get("x-request-id");
    expect(generatedId).toBeTruthy();
    expect(generatedId).not.toBe("unsafe id with spaces!");

    // 2. Public backend port MUST NOT expose /metrics or /api/metrics
    const pubMetrics = await fetch(`${live.baseUrl}/metrics`);
    expect(pubMetrics.status).toBe(404);
    const pubApiMetrics = await fetch(`${live.baseUrl}/api/metrics`);
    expect(pubApiMetrics.status).toBe(404);

    // 3. Issue, verify & send email to increment domain counters
    const regRes = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "obs-owner@example.com",
        name: "Obs Owner",
        password: "Password123!",
      }),
    });
    expect(regRes.status).toBe(201);
    await verifyE2eUserEmail(live.app, "obs-owner@example.com");
    const { accessToken } = (await regRes.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name: "Obs Academy", slug: "obs-academy" }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };

    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
        "x-credify-org": orgBody.organization.id,
        "x-credify-workspace": orgBody.defaultWorkspace.id,
      },
      body: JSON.stringify({
        recipientName: "Grace Hopper",
        recipientEmail: "grace@example.com",
        achievementName: "Observability Expert",
        achievementDescription: "Mastered distributed tracing and Prometheus RED metrics.",
      }),
    });
    expect(issueRes.status).toBe(201);
    const issued = (await issueRes.json()) as { id: string; signedPayloadJson: unknown };

    // Hit parameterized route with real UUID — route label must use template, NOT raw UUID!
    const pubCredRes = await fetch(`${live.baseUrl}/api/public/credentials/${issued.id}`);
    expect(pubCredRes.status).toBe(200);

    // Hit unmatched unknown UUID path — must collapse to /__unmatched!
    const randomMissingUuid = "99999999-9999-4999-8999-999999999999";
    await fetch(`${live.baseUrl}/api/unknown/${randomMissingUuid}`);

    // Verify credential
    const verifyRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: issued.signedPayloadJson }),
    });
    expect(verifyRes.status).toBe(200);

    // Send email via EmailService
    await emailService.sendForOrganization(orgBody.organization.id, {
      to: "grace@example.com",
      subject: "Credential Issued",
      html: "<p>Congratulations!</p>",
      text: "Congratulations!",
    });

    // 4. Scrape dedicated internal /metrics server and assert RED + domain metrics + bounded cardinality
    const scrapeRes = await fetch(`http://${metricsServer.host}:${metricsServer.port}/metrics`);
    expect(scrapeRes.status).toBe(200);
    const metricsText = await scrapeRes.text();

    expect(metricsText).toContain(
      'credify_http_requests_total{method="GET",route="/api/health/live",status_class="2xx"}',
    );
    expect(metricsText).toContain('route="/api/public/credentials/:id"');
    expect(metricsText).toContain('route="/__unmatched"');
    expect(metricsText).not.toContain(issued.id);
    expect(metricsText).not.toContain(randomMissingUuid);
    expect(metricsText).toContain(
      'credify_credentials_issued_total{standard="OBV3",mode="live"} 1',
    );
    expect(metricsText).toContain('credify_credential_verifications_total{status="VALID"} 1');
    // 1 best-effort email verification on register (F036) + 1 issued credential email
    expect(metricsText).toContain(
      'credify_email_deliveries_total{provider="console",status="succeeded"} 2',
    );
  });
});
