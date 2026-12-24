import { createHash, createPublicKey, createVerify, generateKeyPairSync, sign } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import {
  PrismaService,
  RolesService,
  readZipArchive,
  verifyDetachedPkcs7Signature,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let rem = len;
  while (rem > 0) {
    bytes.unshift(rem & 0xff);
    rem >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function der(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

function derSeq(parts: readonly Buffer[]): Buffer {
  return der(0x30, Buffer.concat(parts));
}

function derOid(oid: string): Buffer {
  const nums = oid.split(".").map((n) => Number.parseInt(n, 10));
  const out: number[] = [nums[0]! * 40 + nums[1]!];
  for (let i = 2; i < nums.length; i += 1) {
    let val = nums[i]!;
    if (val === 0) {
      out.push(0);
      continue;
    }
    const enc: number[] = [];
    while (val > 0) {
      enc.unshift(val & 0x7f);
      val >>= 7;
    }
    for (let j = 0; j < enc.length - 1; j += 1) {
      enc[j] = enc[j]! | 0x80;
    }
    out.push(...enc);
  }
  return der(0x06, Buffer.from(out));
}

function createEphemeralSelfSignedCert(commonName: string, serialByte: number) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const sha256RsaAlg = derSeq([derOid("1.2.840.113549.1.1.11"), Buffer.from([0x05, 0x00])]);
  const name = derSeq([
    der(0x31, derSeq([derOid("2.5.4.3"), der(0x0c, Buffer.from(commonName, "utf8"))])),
  ]);
  const validity = derSeq([
    der(0x17, Buffer.from("260101000000Z", "ascii")),
    der(0x17, Buffer.from("360101000000Z", "ascii")),
  ]);
  const tbsCert = derSeq([
    der(0xa0, der(0x02, Buffer.from([0x02]))),
    der(0x02, Buffer.from([serialByte])),
    sha256RsaAlg,
    name,
    validity,
    name,
    spkiDer,
  ]);
  const sig = sign("sha256", tbsCert, privateKey);
  const certDer = derSeq([
    tbsCert,
    sha256RsaAlg,
    der(0x03, Buffer.concat([Buffer.from([0x00]), sig])),
  ]);
  const b64 =
    certDer
      .toString("base64")
      .match(/.{1,64}/g)
      ?.join("\n") ?? "";
  const certPem = [
    ["-----BEGIN", "CERTIFICATE-----"].join(" "),
    b64,
    ["-----END", "CERTIFICATE-----"].join(" "),
  ].join("\n");
  const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  return { certPem, keyPem, publicKeyPem };
}

describe("F017 Live E2E: Apple .pkpass, Google Wallet JWT, PassKit Live Refresh & Revocation Voiding", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  const originalEnv = { ...process.env };

  const appleSigner = createEphemeralSelfSignedCert("Credify E2E Apple Signer", 0x41);
  const appleWwdr = createEphemeralSelfSignedCert("Credify E2E WWDR", 0x42);
  const googleSa = createEphemeralSelfSignedCert("Credify E2E Google SA", 0x43);
  const passTypeId = "pass.dev.credify.e2e";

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

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.BILLING_ENABLED = "false";
    process.env.APPLE_WALLET_PASS_TYPE_ID = passTypeId;
    process.env.APPLE_WALLET_TEAM_ID = "AB12CD34EF";
    process.env.APPLE_WALLET_SIGNER_CERT_PEM = appleSigner.certPem.replace(/\n/g, "\\n");
    process.env.APPLE_WALLET_SIGNER_KEY_PEM = appleSigner.keyPem.replace(/\n/g, "\\n");
    process.env.APPLE_WALLET_WWDR_CERT_PEM = appleWwdr.certPem.replace(/\n/g, "\\n");
    process.env.GOOGLE_WALLET_ISSUER_ID = "3388000000022222222";
    process.env.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL = "wallet-e2e@credify.iam.gserviceaccount.com";
    process.env.GOOGLE_WALLET_PRIVATE_KEY_PEM = googleSa.keyPem.replace(/\n/g, "\\n");

    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
  });

  beforeEach(async () => {
    await resetDbAndRedis();
  });

  afterAll(async () => {
    await live.close();
    process.env = { ...originalEnv };
  });

  it("AC-1..AC-5: issues live credential, serves Apple .pkpass + Google Wallet redirect, counts shares once, survives PATCH email, handles 304/204/voided revocation", async () => {
    // 1. Register user + org + workspace + API key
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Wallet Owner",
        email: "wallet-owner@acme.edu",
        password: "SuperSecretPassword123!",
      }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, "wallet-owner@acme.edu");
    const { accessToken } = (await reg.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name: "Wallet Academy", slug: "wallet-academy" }),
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

    // Create a LIVE API key for /api/v1/credentials/:id PATCH & revoke
    const keyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Wallet E2E Key",
        mode: "LIVE",
        scopes: ["credentials:read", "credentials:write", "credentials:revoke"],
      }),
    });
    expect(keyRes.status).toBe(201);
    const { rawKey } = (await keyRes.json()) as { rawKey: string };

    // 2. Issue an ACTIVE live credential, an EXPIRED live credential, and a TEST credential
    const activeRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawKey}`,
      },
      body: JSON.stringify({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@example.com",
        achievementName: "Wallet Engineering",
        achievementDescription: "Mastered digital wallet cryptography.",
        expiresAt: "2030-01-01T00:00:00.000Z",
        sendRecipientEmail: false,
      }),
    });
    expect(activeRes.status).toBe(201);
    const activeCred = (await activeRes.json()) as { id: string };

    const expiredRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawKey}`,
      },
      body: JSON.stringify({
        recipientName: "Expired Earner",
        recipientEmail: "expired@example.com",
        achievementName: "Old Cert",
        achievementDescription: "Expired cert.",
        expiresAt: "2030-01-01T00:00:00.000Z",
        sendRecipientEmail: false,
      }),
    });
    expect(expiredRes.status).toBe(201);
    const expiredCred = (await expiredRes.json()) as { id: string };
    await prisma.issuedCredential.update({
      where: { id: expiredCred.id },
      data: { expiresAt: new Date("2020-01-01T00:00:00.000Z") },
      select: { id: true },
    });

    const testKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Wallet Test Key",
        mode: "TEST",
        scopes: ["credentials:write"],
      }),
    });
    const { rawKey: testRawKey } = (await testKeyRes.json()) as { rawKey: string };
    const testCredRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${testRawKey}`,
      },
      body: JSON.stringify({
        recipientName: "Test Earner",
        recipientEmail: "test@example.com",
        achievementName: "Sandbox Cert",
        achievementDescription: "Sandbox.",
        sendRecipientEmail: false,
      }),
    });
    expect(testCredRes.status).toBe(201);
    const testCred = (await testCredRes.json()) as { id: string };

    // 3. AC-1: Portal shareActions includes apple_wallet & google_wallet for active, omits for expired & test
    const portalRes = await fetch(`${live.baseUrl}/api/public/portal/credentials/${activeCred.id}`);
    expect(portalRes.status).toBe(200);
    const portalBody = (await portalRes.json()) as {
      shareActions: Array<{ provider: string; url: string }>;
    };
    const providers = portalBody.shareActions.map((a) => a.provider);
    expect(providers).toContain("apple_wallet");
    expect(providers).toContain("google_wallet");

    const expiredPortal = (await (
      await fetch(`${live.baseUrl}/api/public/portal/credentials/${expiredCred.id}`)
    ).json()) as { shareActions: Array<{ provider: string }> };
    expect(expiredPortal.shareActions.map((a) => a.provider)).not.toContain("apple_wallet");
    expect(expiredPortal.shareActions.map((a) => a.provider)).not.toContain("google_wallet");

    // Direct downloads return 409 for EXPIRED and 400 for isTest
    const expiredApple = await fetch(
      `${live.baseUrl}/api/public/credentials/${expiredCred.id}/wallet/apple`,
    );
    expect(expiredApple.status).toBe(409);

    const testApple = await fetch(
      `${live.baseUrl}/api/public/credentials/${testCred.id}/wallet/apple`,
    );
    expect(testApple.status).toBe(400);

    // 4. AC-2: Download Apple .pkpass, check Last-Modified, unzip, verify rgb() + SHA-1 + PKCS#7 signature
    const appleRes = await fetch(
      `${live.baseUrl}/api/public/credentials/${activeCred.id}/wallet/apple`,
    );
    expect(appleRes.status).toBe(200);
    expect(appleRes.headers.get("content-type")).toBe("application/vnd.apple.pkpass");
    const lastModified = appleRes.headers.get("last-modified");
    expect(lastModified).toBeTruthy();

    const pkpassBuf = Buffer.from(await appleRes.arrayBuffer());
    const entries = readZipArchive(pkpassBuf);
    const passJson = JSON.parse(entries.get("pass.json")!.toString("utf8")) as {
      backgroundColor: string;
      authenticationToken: string;
      webServiceURL: string;
      voided: boolean;
    };
    expect(passJson.backgroundColor).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
    expect(passJson.webServiceURL).toContain("/public/wallet/apple");
    expect(passJson.voided).toBe(false);
    const authToken = passJson.authenticationToken;

    const manifestBytes = entries.get("manifest.json")!;
    const manifest = JSON.parse(manifestBytes.toString("utf8")) as Record<string, string>;
    for (const [fname, digest] of Object.entries(manifest)) {
      expect(createHash("sha1").update(entries.get(fname)!).digest("hex")).toBe(digest);
    }
    const sigVerify = verifyDetachedPkcs7Signature(
      manifestBytes,
      entries.get("signature")!,
      appleWwdr.certPem,
    );
    expect(sigVerify.valid).toBe(true);

    // 5. AC-3: Google Wallet 302 redirect + RS256 verification + authoritative sharesOtherCount === 2
    const googleRes = await fetch(
      `${live.baseUrl}/api/public/credentials/${activeCred.id}/wallet/google`,
      { redirect: "manual" },
    );
    expect(googleRes.status).toBe(302);
    const location = googleRes.headers.get("location")!;
    expect(location.startsWith("https://pay.google.com/gp/v/save/")).toBe(true);
    const gJwt = location.slice("https://pay.google.com/gp/v/save/".length);
    const [gh, gp, gs] = gJwt.split(".") as [string, string, string];
    const gVerify = createVerify("RSA-SHA256");
    gVerify.update(`${gh}.${gp}`);
    gVerify.end();
    expect(
      gVerify.verify(createPublicKey(googleSa.publicKeyPem), Buffer.from(gs, "base64url")),
    ).toBe(true);

    const analyticsRows = await prisma.credentialAnalyticsDaily.findMany({
      where: { credentialId: activeCred.id },
      select: { sharesOtherCount: true },
    });
    const totalOtherShares = analyticsRows.reduce((acc, r) => acc + r.sharesOtherCount, 0);
    expect(totalOtherShares).toBe(2);

    // 6. AC-5: Device registration, invalid auth 401, wrong passTypeId 404, encryptedPushToken
    const badAuthReg = await fetch(
      `${live.baseUrl}/api/public/wallet/apple/v1/devices/ios-device-1/registrations/${passTypeId}/${activeCred.id}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "ApplePass invalid-token",
        },
        body: JSON.stringify({ pushToken: "apns-push-token-xyz" }),
      },
    );
    expect(badAuthReg.status).toBe(401);

    const wrongTypeReg = await fetch(
      `${live.baseUrl}/api/public/wallet/apple/v1/devices/ios-device-1/registrations/pass.wrong.id/${activeCred.id}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `ApplePass ${authToken}`,
        },
        body: JSON.stringify({ pushToken: "apns-push-token-xyz" }),
      },
    );
    expect(wrongTypeReg.status).toBe(404);

    const regDeviceRes = await fetch(
      `${live.baseUrl}/api/public/wallet/apple/v1/devices/ios-device-1/registrations/${passTypeId}/${activeCred.id}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `ApplePass ${authToken}`,
        },
        body: JSON.stringify({ pushToken: "apns-push-token-xyz" }),
      },
    );
    expect(regDeviceRes.status).toBe(201);

    const storedReg = await prisma.appleWalletDeviceRegistration.findFirst({
      where: { credentialId: activeCred.id },
      select: { encryptedPushToken: true },
    });
    expect(storedReg?.encryptedPushToken.startsWith("enc:v1:")).toBe(true);

    // Repeat registration returns 200
    const repeatRegRes = await fetch(
      `${live.baseUrl}/api/public/wallet/apple/v1/devices/ios-device-1/registrations/${passTypeId}/${activeCred.id}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `ApplePass ${authToken}`,
        },
        body: JSON.stringify({ pushToken: "apns-push-token-xyz-2" }),
      },
    );
    expect(repeatRegRes.status).toBe(200);

    // 7. AC-4: Whole-second If-Modified-Since returns 304 Not Modified!
    const notModRes = await fetch(
      `${live.baseUrl}/api/public/wallet/apple/v1/passes/${passTypeId}/${activeCred.id}`,
      {
        headers: {
          Authorization: `ApplePass ${authToken}`,
          "If-Modified-Since": lastModified!,
        },
      },
    );
    expect(notModRes.status).toBe(304);

    // 8. AC-4: PATCH recipientEmail (rotates identitySalt!) -> original authToken STILL authenticates (200)!
    const patchRes = await fetch(`${live.baseUrl}/api/v1/credentials/${activeCred.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawKey}`,
      },
      body: JSON.stringify({
        recipientEmail: "ada-new@example.com",
      }),
    });
    expect(patchRes.status).toBe(200);

    const postPatchPass = await fetch(
      `${live.baseUrl}/api/public/wallet/apple/v1/passes/${passTypeId}/${activeCred.id}`,
      {
        headers: {
          Authorization: `ApplePass ${authToken}`,
        },
      },
    );
    expect(postPatchPass.status).toBe(200);

    // 9. AC-4 & AC-5: Revoke credential -> list updated returns serialNumber, immediate re-poll returns 204,
    //    PassKit refresh returns 200 with voided: true, fresh portal download returns 409!
    const beforeRevokeIso = new Date(Date.now() - 5000).toISOString();
    const revokeRes = await fetch(`${live.baseUrl}/api/v1/credentials/${activeCred.id}/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawKey}`,
      },
      body: JSON.stringify({ reason: "Revoked during E2E test" }),
    });
    expect(revokeRes.status).toBe(200);

    const listUpdatedRes = await fetch(
      `${live.baseUrl}/api/public/wallet/apple/v1/devices/ios-device-1/registrations/${passTypeId}?passesUpdatedSince=${encodeURIComponent(beforeRevokeIso)}`,
    );
    expect(listUpdatedRes.status).toBe(200);
    const updatedBody = (await listUpdatedRes.json()) as {
      serialNumbers: string[];
      lastUpdated: string;
    };
    expect(updatedBody.serialNumbers).toEqual([activeCred.id]);

    // Immediate re-poll with lastUpdated returns 204 No Content
    const repollRes = await fetch(
      `${live.baseUrl}/api/public/wallet/apple/v1/devices/ios-device-1/registrations/${passTypeId}?passesUpdatedSince=${encodeURIComponent(updatedBody.lastUpdated)}`,
    );
    expect(repollRes.status).toBe(204);

    // PassKit live refresh returns 200 with voided: true and revocationReason
    const voidedRefreshRes = await fetch(
      `${live.baseUrl}/api/public/wallet/apple/v1/passes/${passTypeId}/${activeCred.id}`,
      {
        headers: { Authorization: `ApplePass ${authToken}` },
      },
    );
    expect(voidedRefreshRes.status).toBe(200);
    const voidedPassJson = JSON.parse(
      readZipArchive(Buffer.from(await voidedRefreshRes.arrayBuffer()))
        .get("pass.json")!
        .toString("utf8"),
    ) as { voided: boolean; generic: { backFields: Array<{ key: string; value: string }> } };
    expect(voidedPassJson.voided).toBe(true);
    expect(voidedPassJson.generic.backFields.find((f) => f.key === "revocationReason")?.value).toBe(
      "Revoked during E2E test",
    );

    // Fresh download on /wallet/apple now returns 409 Conflict
    const revokedDownloadRes = await fetch(
      `${live.baseUrl}/api/public/credentials/${activeCred.id}/wallet/apple`,
    );
    expect(revokedDownloadRes.status).toBe(409);

    // Cross-org custom domain Host returns 404 on /wallet/apple and /wallet/google (AC-4)
    const otherOrg = await prisma.organization.create({
      data: {
        id: generatePrefixedId("org"),
        name: "Other Issuer Org",
        slug: `other-wallet-org-${Date.now()}`,
      },
      select: { id: true },
    });
    const otherDomain = `certs-${Date.now()}.other-issuer.test`;
    await prisma.customDomain.create({
      data: {
        id: generatePrefixedId("dom"),
        organizationId: otherOrg.id,
        hostname: otherDomain,
        provider: "cloudflare",
        status: "ACTIVE",
        verificationToken: "tok-wallet-cross-org",
        cnameTarget: "portal.credify.dev",
        dnsRecordsJson: [],
        verifiedAt: new Date(),
      },
    });
    const crossAppleRes = await fetch(
      `${live.baseUrl}/api/public/credentials/${activeCred.id}/wallet/apple`,
      { headers: { "x-credify-portal-host": otherDomain } },
    );
    expect(crossAppleRes.status).toBe(404);
    const crossGoogleRes = await fetch(
      `${live.baseUrl}/api/public/credentials/${activeCred.id}/wallet/google`,
      { headers: { "x-credify-portal-host": otherDomain }, redirect: "manual" },
    );
    expect(crossGoogleRes.status).toBe(404);

    // Log endpoint + device unregister
    const logRes = await fetch(`${live.baseUrl}/api/public/wallet/apple/v1/log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ logs: ["Pass updated cleanly"] }),
    });
    expect(logRes.status).toBe(200);

    const delRes = await fetch(
      `${live.baseUrl}/api/public/wallet/apple/v1/devices/ios-device-1/registrations/${passTypeId}/${activeCred.id}`,
      {
        method: "DELETE",
        headers: { Authorization: `ApplePass ${authToken}` },
      },
    );
    expect(delRes.status).toBe(200);
  });
});
