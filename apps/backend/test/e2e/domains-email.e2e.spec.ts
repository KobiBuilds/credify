import { createServer, type AddressInfo, type Server } from "node:net";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AwsSesV2IdentityProvider,
  DNS_LOOKUP_PORT,
  EmailService,
  PrismaService,
  type DnsLookupPort,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
} from "./helpers/e2e-app.js";

function startMockSmtpServer(): Promise<{
  server: Server;
  port: number;
  receivedData: string[];
}> {
  const receivedData: string[] = [];
  const server = createServer((socket) => {
    let inData = false;
    let currentData = "";
    socket.write("220 mock.smtp.local ESMTP Ready\r\n");

    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      while (buffer.includes("\r\n")) {
        const idx = buffer.indexOf("\r\n");
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);

        if (inData) {
          if (line === ".") {
            inData = false;
            receivedData.push(currentData);
            currentData = "";
            socket.write("250 2.0.0 Ok: queued as MOCK-MSG-1\r\n");
          } else {
            currentData += `${line}\r\n`;
          }
          continue;
        }

        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
          socket.write("250-mock.smtp.local\r\n250 OK\r\n");
        } else if (upper.startsWith("MAIL FROM:") || upper.startsWith("RCPT TO:")) {
          socket.write("250 OK\r\n");
        } else if (upper === "DATA") {
          inData = true;
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
        } else if (upper === "QUIT") {
          socket.write("221 Bye\r\n");
          socket.end();
        } else {
          socket.write("250 OK\r\n");
        }
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, port: addr.port, receivedData });
    });
  });
}

describe("F009 Live E2E: Custom Domains, Branding & Per-Org Email", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let smtpMock: { server: Server; port: number; receivedData: string[] };

  const txtRecords = new Map<string, string[][]>();
  const cnameRecords = new Map<string, string[]>();

  const originalEnv = { ...process.env };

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
  }

  async function registerAndCreateOrg(
    email: string,
    orgName: string,
    orgSlug: string,
  ): Promise<{ accessToken: string; orgId: string }> {
    const regRes = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `${orgName} Owner`,
        email,
        password: "SuperSecretPassword123!",
      }),
    });
    expect(regRes.status).toBe(201);
    const regBody = (await regRes.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regBody.accessToken}`,
      },
      body: JSON.stringify({ name: orgName, slug: orgSlug }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as { organization: { id: string } };
    return { accessToken: regBody.accessToken, orgId: orgBody.organization.id };
  }

  beforeAll(async () => {
    process.env.DOMAIN_PROVIDER = "caddy";
    process.env.CADDY_CNAME_TARGET = "edge.credify.test";
    process.env.CADDY_ASK_SECRET = "test-caddy-ask-secret-32-chars-minimum";
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.FORCE_REDIS_IN_TESTS = "true";

    smtpMock = await startMockSmtpServer();
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);

    // Override DNS_LOOKUP_PORT methods on the live singleton adapter for deterministic DNS checks
    const dnsAdapter = live.app.get<DnsLookupPort>(DNS_LOOKUP_PORT);
    dnsAdapter.resolveTxt = async (host: string) => {
      const found = txtRecords.get(host.toLowerCase());
      if (!found) throw new Error(`ENOTFOUND ${host}`);
      return found;
    };
    dnsAdapter.resolveCname = async (host: string) => {
      const found = cnameRecords.get(host.toLowerCase());
      if (!found) throw new Error(`ENOTFOUND ${host}`);
      return found;
    };
    dnsAdapter.lookupAll = async (host: string) => {
      if (host === "127.0.0.1" || host === "mock.smtp.local") {
        return [{ address: "127.0.0.1", family: 4 }];
      }
      return [{ address: "93.184.216.34", family: 4 }];
    };
  });

  afterAll(async () => {
    await live.close();
    await new Promise<void>((resolve) => smtpMock.server.close(() => resolve()));
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    txtRecords.clear();
    cnameRecords.clear();
    smtpMock.receivedData.length = 0;
    process.env.ALLOW_PRIVATE_SMTP_TARGETS = "false";
    process.env.BILLING_ENABLED = "false";
    await resetDbAndRedis();
  });

  it("AC-1..AC-4: manages custom domains, Caddy ask secret, root did:web (with & without :port), dynamic CORS & org soft-delete cache invalidation", async () => {
    const orgA = await registerAndCreateOrg("a@acme.edu", "Acme University", "acme-u");
    const orgB = await registerAndCreateOrg("b@beta.edu", "Beta College", "beta-c");

    // Reject invalid hostnames (IP, wildcard, localhost)
    for (const badHost of ["127.0.0.1", "*.acme.edu", "localhost", "singlelabel"]) {
      const badRes = await fetch(`${live.baseUrl}/api/orgs/current/domains`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${orgA.accessToken}`,
          "x-credify-org": orgA.orgId,
        },
        body: JSON.stringify({ hostname: badHost }),
      });
      expect(badRes.status).toBe(400);
    }

    // Create domain on Org A
    const createRes = await fetch(`${live.baseUrl}/api/orgs/current/domains`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({ hostname: "certs.acme.edu" }),
    });
    expect(createRes.status).toBe(201);
    const { domain: d1 } = (await createRes.json()) as {
      domain: {
        id: string;
        hostname: string;
        status: string;
        isPrimary: boolean;
        dnsRecords: Array<{ type: string; name: string; value: string }>;
      };
    };
    expect(d1.status).toBe("PENDING_DNS");
    expect(d1.isPrimary).toBe(false);

    // Duplicate active hostname on Org B returns 409
    const dupRes = await fetch(`${live.baseUrl}/api/orgs/current/domains`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgB.accessToken}`,
        "x-credify-org": orgB.orgId,
      },
      body: JSON.stringify({ hostname: "certs.acme.edu" }),
    });
    expect(dupRes.status).toBe(409);

    // Caddy ask rejects PENDING_DNS (403) and wrong-length secret (403, never 500)
    const askShortSecret = await fetch(
      `${live.baseUrl}/api/domains/caddy/ask?domain=certs.acme.edu&secret=short`,
    );
    expect(askShortSecret.status).toBe(403);

    const askPending = await fetch(`${live.baseUrl}/api/domains/caddy/ask?domain=certs.acme.edu`, {
      headers: { "x-credify-caddy-secret": process.env.CADDY_ASK_SECRET! },
    });
    expect(askPending.status).toBe(403);

    // Populate matching DNS records & verify -> ACTIVE + auto-promoted isPrimary
    const txtRecord = d1.dnsRecords.find((r) => r.type === "TXT")!;
    txtRecords.set(txtRecord.name.toLowerCase(), [[txtRecord.value]]);
    cnameRecords.set("certs.acme.edu", ["edge.credify.test"]);

    const verifyRes = await fetch(`${live.baseUrl}/api/orgs/current/domains/${d1.id}/verify`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
    });
    expect(verifyRes.status).toBe(200);
    const verifiedBody = (await verifyRes.json()) as {
      domain: { status: string; isPrimary: boolean };
    };
    expect(verifiedBody.domain.status).toBe("ACTIVE");
    expect(verifiedBody.domain.isPrimary).toBe(true);

    // Caddy ask now returns 200 for ACTIVE domain
    const askActive = await fetch(`${live.baseUrl}/api/domains/caddy/ask?domain=certs.acme.edu`, {
      headers: { "x-credify-caddy-secret": process.env.CADDY_ASK_SECRET! },
    });
    expect(askActive.status).toBe(200);

    // Rotate/generate a key on Org A & check SigningKeyService + /.well-known/did.json (with and without :443)
    const keyRotateRes = await fetch(`${live.baseUrl}/api/orgs/current/keys/rotate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({}),
    });
    expect(keyRotateRes.status).toBe(201);

    const keysRes = await fetch(`${live.baseUrl}/api/orgs/current/keys`, {
      headers: {
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
    });
    expect(keysRes.status).toBe(200);
    const keysSummary = (await keysRes.json()) as {
      activeDidUri: string;
      rootDidDocumentUrl: string | null;
    };
    expect(keysSummary.activeDidUri).toBe("did:web:certs.acme.edu");
    expect(keysSummary.rootDidDocumentUrl).toBe("https://certs.acme.edu/.well-known/did.json");

    // Resolve /.well-known/did.json with Host: certs.acme.edu and Host: certs.acme.edu:443
    for (const hostHeader of ["certs.acme.edu", "certs.acme.edu:443"]) {
      const didRes = await request(live.app.getHttpServer())
        .get("/.well-known/did.json")
        .set("Host", hostHeader);
      expect(didRes.status).toBe(200);
      expect((didRes.body as { id: string }).id).toBe("did:web:certs.acme.edu");
    }

    // Dynamic CORS allows cookie-free CORS for verified custom domain on public/health routes only (SEC-M1)
    const allowedCors = await fetch(`${live.baseUrl}/api/health`, {
      headers: { Origin: "https://certs.acme.edu" },
    });
    expect(allowedCors.headers.get("access-control-allow-origin")).toBe("https://certs.acme.edu");
    expect(allowedCors.headers.get("access-control-allow-credentials")).toBeNull();

    const publicPortalCors = await fetch(`${live.baseUrl}/api/public/portal/host-context`, {
      headers: { Origin: "https://certs.acme.edu" },
    });
    expect(publicPortalCors.headers.get("access-control-allow-origin")).toBe(
      "https://certs.acme.edu",
    );
    expect(publicPortalCors.headers.get("access-control-allow-credentials")).toBeNull();
    expect((publicPortalCors.headers.get("vary") ?? "").toLowerCase()).toContain("origin");
    expect((publicPortalCors.headers.get("vary") ?? "").toLowerCase()).toContain("host");
    expect((publicPortalCors.headers.get("vary") ?? "").toLowerCase()).toContain(
      "x-credify-portal-host",
    );

    // Custom domain origin MUST NOT receive ACAO on authenticated issuer/auth endpoints
    const authMeCors = await fetch(`${live.baseUrl}/api/auth/me`, {
      headers: { Origin: "https://certs.acme.edu" },
    });
    expect(authMeCors.headers.get("access-control-allow-origin")).toBeNull();
    expect(authMeCors.headers.get("access-control-allow-credentials")).toBeNull();

    const orgsCors = await fetch(`${live.baseUrl}/api/orgs/current`, {
      headers: { Origin: "https://certs.acme.edu" },
    });
    expect(orgsCors.headers.get("access-control-allow-origin")).toBeNull();

    const rejectedCors = await fetch(`${live.baseUrl}/api/health`, {
      headers: { Origin: "https://unverified.evil.example" },
    });
    expect(rejectedCors.headers.get("access-control-allow-origin")).toBeNull();

    const trailingDotCors = await fetch(`${live.baseUrl}/api/health`, {
      headers: { Origin: "https://certs.acme.edu." },
    });
    expect(trailingDotCors.headers.get("access-control-allow-origin")).toBeNull();

    // Caddy ask endpoint MUST fail closed with 403 when CADDY_ASK_SECRET is unset (SEC-M10)
    const savedAskSecret = process.env.CADDY_ASK_SECRET;
    try {
      delete process.env.CADDY_ASK_SECRET;
      const askUnconfigured = await fetch(
        `${live.baseUrl}/api/domains/caddy/ask?domain=certs.acme.edu`,
      );
      expect(askUnconfigured.status).toBe(403);
    } finally {
      process.env.CADDY_ASK_SECRET = savedAskSecret;
    }

    // Add second custom domain -> 409 DOMAIN_NOT_ACTIVE on PATCH /primary while PENDING_DNS
    const createD2Res = await fetch(`${live.baseUrl}/api/orgs/current/domains`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({ hostname: "badges.acme.edu" }),
    });
    expect(createD2Res.status).toBe(201);
    const { domain: d2 } = (await createD2Res.json()) as {
      domain: {
        id: string;
        dnsRecords: Array<{ type: string; name: string; value: string }>;
      };
    };

    const promotePendingRes = await fetch(
      `${live.baseUrl}/api/orgs/current/domains/${d2.id}/primary`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${orgA.accessToken}`,
          "x-credify-org": orgA.orgId,
        },
      },
    );
    expect(promotePendingRes.status).toBe(409);

    // Verify second domain -> switch primary -> DELETE second domain & verify cache invalidation
    const txtRecord2 = d2.dnsRecords.find((r) => r.type === "TXT")!;
    txtRecords.set(txtRecord2.name.toLowerCase(), [[txtRecord2.value]]);
    cnameRecords.set("badges.acme.edu", ["edge.credify.test"]);

    const verifyD2Res = await fetch(`${live.baseUrl}/api/orgs/current/domains/${d2.id}/verify`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
    });
    expect(verifyD2Res.status).toBe(200);

    const promoteActiveRes = await fetch(
      `${live.baseUrl}/api/orgs/current/domains/${d2.id}/primary`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${orgA.accessToken}`,
          "x-credify-org": orgA.orgId,
        },
      },
    );
    expect(promoteActiveRes.status).toBe(200);
    const promotedD2 = (await promoteActiveRes.json()) as { domain: { isPrimary: boolean } };
    expect(promotedD2.domain.isPrimary).toBe(true);

    const deleteD2Res = await fetch(`${live.baseUrl}/api/orgs/current/domains/${d2.id}`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
    });
    expect(deleteD2Res.status).toBe(200);

    const askDeletedD2 = await fetch(
      `${live.baseUrl}/api/domains/caddy/ask?domain=badges.acme.edu`,
      {
        headers: { "x-credify-caddy-secret": process.env.CADDY_ASK_SECRET! },
      },
    );
    expect(askDeletedD2.status).toBe(403);

    // Soft-delete Org A -> immediately invalidates Redis caches so /.well-known/did.json & Caddy ask fail
    const delOrgRes = await fetch(`${live.baseUrl}/api/orgs/current`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
    });
    expect(delOrgRes.status).toBe(200);

    const didAfterDelete = await request(live.app.getHttpServer())
      .get("/.well-known/did.json")
      .set("Host", "certs.acme.edu");
    expect(didAfterDelete.status).toBe(404);

    const askAfterDelete = await fetch(
      `${live.baseUrl}/api/domains/caddy/ask?domain=certs.acme.edu`,
      {
        headers: { "x-credify-caddy-secret": process.env.CADDY_ASK_SECRET! },
      },
    );
    expect(askAfterDelete.status).toBe(403);
  });

  it("AC-5..AC-8: enforces SMTP encryption/SSRF/activation, SESv2 exclusivity/verification, sendForOrganization, and zero-paywall branding", async () => {
    const orgA = await registerAndCreateOrg("mail-a@acme.edu", "Acme Mail", "acme-mail");
    const orgB = await registerAndCreateOrg("mail-b@beta.edu", "Beta Mail", "beta-mail");

    // 1. Branding CRUD works even when BILLING_ENABLED="true" (Law #3)
    process.env.BILLING_ENABLED = "true";
    const brandPatch = await fetch(`${live.baseUrl}/api/orgs/current/branding`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({
        logoUrl: "https://cdn.acme.edu/logo.png",
        brandPrimaryColor: "#1a2b3c",
        hideCredifyBranding: true,
        portalFooterText: "Acme University Official Credentials",
      }),
    });
    expect(brandPatch.status).toBe(200);
    const brandBody = (await brandPatch.json()) as {
      branding: { brandPrimaryColor: string | null; hideCredifyBranding: boolean };
    };
    expect(brandBody.branding.brandPrimaryColor).toBe("#1a2b3c");
    expect(brandBody.branding.hideCredifyBranding).toBe(true);

    // Clearing field with null
    const brandClear = await fetch(`${live.baseUrl}/api/orgs/current/branding`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({ brandPrimaryColor: null }),
    });
    expect(brandClear.status).toBe(200);
    const brandClearBody = (await brandClear.json()) as {
      branding: { brandPrimaryColor: string | null };
    };
    expect(brandClearBody.branding.brandPrimaryColor).toBeNull();
    process.env.BILLING_ENABLED = "false";

    // 2. Private SMTP target blocked when ALLOW_PRIVATE_SMTP_TARGETS=false
    const ssrfRes = await fetch(`${live.baseUrl}/api/orgs/current/email-config/smtp`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({
        smtpHost: "127.0.0.1",
        smtpPort: smtpMock.port,
        smtpSecure: false,
        fromName: "Acme Mail",
        fromAddress: "certs@acme.edu",
      }),
    });
    expect(ssrfRes.status).toBe(400);

    // 3. Allow private loopback SMTP for mock server test
    process.env.ALLOW_PRIVATE_SMTP_TARGETS = "true";
    const saveSmtpRes = await fetch(`${live.baseUrl}/api/orgs/current/email-config/smtp`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({
        smtpHost: "127.0.0.1",
        smtpPort: smtpMock.port,
        smtpSecure: false,
        fromName: "Acme Mail",
        fromAddress: "certs@acme.edu",
      }),
    });
    expect(saveSmtpRes.status).toBe(200);
    const savedSmtpBody = (await saveSmtpRes.json()) as {
      config: { activeMode: string; verificationStatus: string; encryptedPassword?: unknown };
    };
    expect(savedSmtpBody.config.activeMode).toBe("PLATFORM_DEFAULT");
    expect(savedSmtpBody.config.verificationStatus).toBe("PENDING");
    expect(savedSmtpBody.config.encryptedPassword).toBeUndefined();

    // Test delivery against live loopback SMTP server activates CUSTOM_SMTP
    const testSmtpRes = await fetch(`${live.baseUrl}/api/orgs/current/email-config/smtp/test`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({ testRecipientEmail: "admin@acme.edu", activateOnSuccess: true }),
    });
    expect(testSmtpRes.status).toBe(200);
    const testedBody = (await testSmtpRes.json()) as {
      ok: boolean;
      config: { activeMode: string; verificationStatus: string };
    };
    expect(testedBody.ok).toBe(true);
    expect(testedBody.config.activeMode).toBe("CUSTOM_SMTP");
    expect(testedBody.config.verificationStatus).toBe("VERIFIED");
    expect(smtpMock.receivedData.length).toBe(1);

    // EmailService.sendForOrganization delivers through live CUSTOM_SMTP
    const emailService = live.app.get(EmailService);
    const orgSend = await emailService.sendForOrganization(orgA.orgId, {
      to: "earner@example.com",
      subject: "Credential Issued",
      html: "<p>Congrats</p>",
      text: "Congrats",
    });
    expect(orgSend.provider).toBe("nodemailer");
    expect(smtpMock.receivedData.length).toBe(2);

    // Revert to platform default
    const revertRes = await fetch(`${live.baseUrl}/api/orgs/current/email-config/revert-default`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({ clearSavedConfig: false }),
    });
    expect(revertRes.status).toBe(200);
    const revertedBody = (await revertRes.json()) as { config: { activeMode: string } };
    expect(revertedBody.config.activeMode).toBe("PLATFORM_DEFAULT");

    // 4. AWS SESv2 Easy DKIM init + cross-org exclusivity + TXT/DKIM verify
    const sesProvider = live.app.get(AwsSesV2IdentityProvider);
    sesProvider.setClientForTesting({
      send: async () => ({
        VerifiedForSendingStatus: true,
        DkimAttributes: { Status: "SUCCESS", Tokens: ["t1", "t2", "t3"] },
      }),
    });

    const sesInitA = await fetch(`${live.baseUrl}/api/orgs/current/email-config/ses/init`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({
        sesDomain: "acme.edu",
        fromName: "Acme Mail",
        fromAddress: "certs@mail.acme.edu",
      }),
    });
    expect(sesInitA.status).toBe(201);
    const sesInitBody = (await sesInitA.json()) as {
      config: {
        dkimRecords: Array<{ type: string; name: string; value: string; purpose: string }>;
      };
    };
    const ownershipRec = sesInitBody.config.dkimRecords.find((r) => r.purpose === "ownership")!;
    expect(ownershipRec).toBeDefined();

    // Org B attempting overlapping subdomain returns 409
    const sesOverlapB = await fetch(`${live.baseUrl}/api/orgs/current/email-config/ses/init`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${orgB.accessToken}`,
        "x-credify-org": orgB.orgId,
      },
      body: JSON.stringify({
        sesDomain: "sub.acme.edu",
        fromName: "Beta",
        fromAddress: "certs@sub.acme.edu",
      }),
    });
    expect(sesOverlapB.status).toBe(409);

    // Verify SESv2 fails PENDING without ownership TXT, then succeeds once TXT is set
    const sesVerifyFail = await fetch(`${live.baseUrl}/api/orgs/current/email-config/ses/verify`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
    });
    expect(sesVerifyFail.status).toBe(200);
    const sesFailBody = (await sesVerifyFail.json()) as {
      config: { activeMode: string; verificationStatus: string };
    };
    expect(sesFailBody.config.verificationStatus).toBe("PENDING");
    expect(sesFailBody.config.activeMode).toBe("PLATFORM_DEFAULT");

    txtRecords.set(ownershipRec.name.toLowerCase(), [[ownershipRec.value]]);
    const sesVerifyOk = await fetch(`${live.baseUrl}/api/orgs/current/email-config/ses/verify`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${orgA.accessToken}`,
        "x-credify-org": orgA.orgId,
      },
    });
    expect(sesVerifyOk.status).toBe(200);
    const sesOkBody = (await sesVerifyOk.json()) as {
      config: { activeMode: string; verificationStatus: string };
    };
    expect(sesOkBody.config.verificationStatus).toBe("VERIFIED");
    expect(sesOkBody.config.activeMode).toBe("SES_DKIM");
    sesProvider.setClientForTesting(null);
  });
});
