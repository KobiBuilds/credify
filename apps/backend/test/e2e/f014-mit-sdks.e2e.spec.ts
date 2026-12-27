import { createElement } from "react";
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AutoShrinkText,
  Certificate,
  QrCodeSlot,
  TextField,
  compileCertificateTemplate,
} from "@credify/react-certificate";
import { CertifierCompatClient, CredifyClient, verifyWebhookSignature } from "@credify/sdk";
import { PrismaService, RolesService, WebhooksService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");

describe("F014/F030 MIT SDKs, /api/v1/designs CRUD & Cookie-Free Embed CORS Live E2E", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let webhooksService: WebhooksService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.BILLING_ENABLED = "false";
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
    live = await createLiveBackendApp();
    process.env.API_BASE_URL = `${live.baseUrl}/api`;
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    webhooksService = live.app.get(WebhooksService);
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
    process.env.API_BASE_URL = `${live.baseUrl}/api`;
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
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
    if (live) {
      await live.close();
    }
  });

  it("compiles JSX design, runs /api/v1/designs CRUD + preview, issues via CertifierCompatClient, checks CORS + revocation + webhook HMAC, and verifies SDK bundle budgets", async () => {
    // Verify compiled MIT SDK dist bundles strictly stay < 40 KB raw and < 15 KB gzipped
    for (const pkgRel of [
      "sdks/sdk/dist/index.js",
      "sdks/react-verify/dist/index.js",
      "sdks/react-certificate/dist/index.js",
    ]) {
      const buf = readFileSync(path.join(repoRoot, pkgRel));
      expect(buf.byteLength).toBeLessThan(40 * 1024);
      expect(gzipSync(buf).byteLength).toBeLessThan(15 * 1024);
    }

    // Bootstrap owner + org + live API key with designs:manage & achievements:manage
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "sdk-owner@example.edu",
        name: "SDK Owner",
        password: "Password123!",
      }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, "sdk-owner@example.edu");
    const { accessToken } = (await reg.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name: "SDK University", slug: "sdk-uni" }),
    });
    expect(orgRes.status).toBe(201);
    const orgJson = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };

    const keyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
        "x-credify-org": orgJson.organization.id,
        "x-credify-workspace": orgJson.defaultWorkspace.id,
      },
      body: JSON.stringify({
        name: "SDK Live Key",
        mode: "LIVE",
        scopes: [
          "credentials:read",
          "credentials:write",
          "credentials:revoke",
          "designs:read",
          "designs:manage",
          "achievements:read",
          "achievements:manage",
          "webhooks:read",
          "webhooks:manage",
        ],
      }),
    });
    expect(keyRes.status).toBe(201);
    const { rawKey } = (await keyRes.json()) as { rawKey: string };
    expect(rawKey).toMatch(/^cred_live_/);

    const sdk = new CredifyClient({
      apiKey: rawKey,
      baseUrl: `${live.baseUrl}/api/v1`,
    });

    // 1. Compile JSX <Certificate> with dot-notation bindings -> create & preview via /api/v1/designs
    const compiled = compileCertificateTemplate(
      createElement(
        Certificate,
        {
          name: "MIT SDK Certificate",
        },
        createElement(AutoShrinkText, {
          id: "recipient",
          binding: "recipient.name",
          x: 120,
          y: 420,
          width: 1440,
          height: 110,
        }),
        createElement(TextField, {
          id: "achievement",
          binding: "achievement.name",
          x: 120,
          y: 560,
          width: 1440,
          height: 80,
          fontSize: 36,
        }),
        createElement(QrCodeSlot, { id: "qr", x: 1460, y: 960, size: 140 }),
      ),
    );

    const createdDesign = await sdk.designs.create(compiled, { idempotencyKey: "des-create-1" });
    expect(createdDesign.kind).toBe("CERTIFICATE");
    expect(createdDesign.widthPx).toBe(1684);
    expect(createdDesign.heightPx).toBe(1191);

    // Idempotent replay returns exact same design id
    const replayedDesign = await sdk.designs.create(compiled, { idempotencyKey: "des-create-1" });
    expect(replayedDesign.id).toBe(createdDesign.id);

    const fetchedDesign = await sdk.designs.get(createdDesign.id);
    expect(fetchedDesign.name).toBe("MIT SDK Certificate");

    const updatedDesign = await sdk.designs.update(createdDesign.id, {
      name: "MIT SDK Certificate v2",
    });
    expect(updatedDesign.name).toBe("MIT SDK Certificate v2");

    const preview = await sdk.designs.preview(createdDesign.id, {
      format: "svg",
      sampleData: { recipientName: "Katherine Johnson" },
    });
    expect(preview.contentType).toBe("image/svg+xml");
    expect(preview.dataUrlOrSvg).toContain("<svg");
    expect(preview.dataUrlOrSvg).not.toContain("recipient.name");

    // 2. Issue via CertifierCompatClient + verify via sdk.verify.json & cookie-free CORS
    const compat = new CertifierCompatClient({
      apiKey: rawKey,
      baseUrl: `${live.baseUrl}/api/v1`,
    });
    const issued = await compat.credentials.createAndIssue({
      recipient: { name: "Katherine Johnson", email: "katherine@example.edu" },
      designId: createdDesign.id,
      achievementName: "Open Badges Engineer",
      achievementDescription: "Mastered Open Badges 3.0 & Credify MIT SDKs.",
    });
    expect(issued.status).toBe("ACTIVE");
    expect(issued.certificateDesignId).toBe(createdDesign.id);

    expect(issued.signedPayloadJson).toBeTruthy();
    const verified = await sdk.verify.json(issued.signedPayloadJson!);
    expect(verified.valid).toBe(true);
    expect(verified.status).toBe("VALID");

    // Cookie-free public embed CORS on /api/public/portal/credentials/:id & /api/verify
    const corsOpt = await fetch(`${live.baseUrl}/api/public/portal/credentials/${issued.id}`, {
      method: "OPTIONS",
      headers: { Origin: "https://employer.example" },
    });
    expect(corsOpt.status).toBe(204);
    expect(corsOpt.headers.get("access-control-allow-origin")).toBe("*");
    expect(corsOpt.headers.get("access-control-allow-credentials")).toBeNull();

    const portalRes = await fetch(`${live.baseUrl}/api/public/portal/credentials/${issued.id}`, {
      headers: { Origin: "https://employer.example" },
    });
    expect(portalRes.status).toBe(200);
    expect(portalRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(portalRes.headers.get("access-control-allow-credentials")).toBeNull();

    // 3. Spin up local webhook receiver, revoke credential, deliver webhook & verify X-Credify-Signature via MIT SDK!
    let receivedRawBody = "";
    let receivedSigHeader = "";
    const receiver = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        receivedRawBody = Buffer.concat(chunks).toString("utf8");
        receivedSigHeader = String(req.headers["x-credify-signature"] ?? "");
        res.statusCode = 200;
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    const receiverPort = (receiver.address() as AddressInfo).port;

    try {
      const endpointRes = await sdk.webhooks.createEndpoint({
        url: `http://127.0.0.1:${receiverPort}/webhook`,
        events: ["credential.revoked"],
      });

      const revoked = await sdk.credentials.revoke(issued.id, {
        reason: "Revoked during F014 E2E",
      });
      expect(revoked.status).toBe("REVOKED");

      const deliveries = await sdk.webhooks.listDeliveries(endpointRes.endpoint.id);
      expect(deliveries.data.length).toBeGreaterThanOrEqual(1);
      await webhooksService.deliverAttempt(deliveries.data[0]!.id, 1);

      expect(receivedSigHeader).toContain("t=");
      const sigCheck = await verifyWebhookSignature({
        payload: receivedRawBody,
        signatureHeader: receivedSigHeader,
        secret: endpointRes.secret,
      });
      expect(sigCheck.timestamp).toBeGreaterThan(0);

      const verifiedAfterRevoke = await sdk.verify.json(issued.signedPayloadJson!);
      expect(verifiedAfterRevoke.valid).toBe(false);
      expect(verifiedAfterRevoke.status).toBe("REVOKED");
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }

    // 4. Delete design via /api/v1/designs/:id
    const del = await sdk.designs.delete(createdDesign.id);
    expect(del).toEqual({ deleted: true });
    await expect(sdk.designs.get(createdDesign.id)).rejects.toThrow();
  });
});
