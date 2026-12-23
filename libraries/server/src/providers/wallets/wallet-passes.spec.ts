import { createHash, createPublicKey, createVerify, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FontRegistryService } from "../../rendering/font-registry.service.js";
import { ApplePassKitProvider } from "./apple-passkit.provider.js";
import { GoogleWalletProvider } from "./google-wallet.provider.js";
import { LinkedInDeepLinkProvider } from "./linkedin-deeplink.provider.js";
import {
  createDetachedPkcs7Signature,
  verifyDetachedPkcs7Signature,
} from "./pkcs7-detached-signer.js";
import { buildZipArchive, readZipArchive } from "./zip-archive.util.js";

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
    der(0xa0, der(0x02, Buffer.from([0x02]))), // v3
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

describe("F017 Apple .pkpass & Google Wallet Providers (Zero-Subprocess Pure ESM)", () => {
  const originalEnv = { ...process.env };
  const signer = createEphemeralSelfSignedCert("Credify Pass Signer", 0x11);
  const wwdr = createEphemeralSelfSignedCert("Apple WWDR Test Intermediate", 0x22);
  const google = createEphemeralSelfSignedCert("Google Wallet SA", 0x33);

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      JWT_SECRET: "test-jwt-secret-minimum-32-chars-for-f017",
      BILLING_ENABLED: "false",
      APPLE_WALLET_PASS_TYPE_ID: "pass.dev.credify.credential",
      APPLE_WALLET_TEAM_ID: "AB12CD34EF",
      APPLE_WALLET_SIGNER_CERT_PEM: signer.certPem.replace(/\n/g, "\\n"),
      APPLE_WALLET_SIGNER_KEY_PEM: signer.keyPem.replace(/\n/g, "\\n"),
      APPLE_WALLET_WWDR_CERT_PEM: Buffer.from(wwdr.certPem, "utf8").toString("base64"),
      GOOGLE_WALLET_ISSUER_ID: "3388000000022222222",
      GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: "wallet@credify.iam.gserviceaccount.com",
      GOOGLE_WALLET_PRIVATE_KEY_PEM: google.keyPem.replace(/\n/g, "\\n"),
    };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("creates and cryptographically verifies pure-TS DER PKCS#7 detached signature and ZIP archive (AC-2)", () => {
    const manifest = Buffer.from(JSON.stringify({ "pass.json": "deadbeef" }), "utf8");
    const sig = createDetachedPkcs7Signature({
      manifestBytes: manifest,
      signerCertPem: signer.certPem,
      signerKeyPem: signer.keyPem,
      wwdrCertPem: wwdr.certPem,
    });

    const ok = verifyDetachedPkcs7Signature(manifest, sig, wwdr.certPem);
    expect(ok.valid).toBe(true);
    expect(ok.certificateCount).toBe(2);
    expect(ok.wwdrIncluded).toBe(true);

    const tampered = verifyDetachedPkcs7Signature(Buffer.from('{"pass.json":"0000"}'), sig);
    expect(tampered.valid).toBe(false);

    const zip = buildZipArchive([
      { name: "manifest.json", data: manifest },
      { name: "signature", data: sig },
    ]);
    const extracted = readZipArchive(zip);
    expect(extracted.get("manifest.json")?.equals(manifest)).toBe(true);
    expect(extracted.get("signature")?.equals(sig)).toBe(true);
  });

  it("ApplePassKitProvider generates valid .pkpass with rgb() colors, SHA-1 manifest, PKCS#7 signature, voided flag, and stable HKDF auth token (AC-1, AC-2, AC-4)", async () => {
    const provider = new ApplePassKitProvider(new FontRegistryService());

    // Law #3 parity: identical applicability for BILLING_ENABLED=false and true; omits expired/revoked/test
    const activeInput = {
      organizationId: "org-1",
      credentialId: "cred-1",
      recipientName: "Ada Lovelace",
      achievementName: "Distributed Systems",
      issuerName: "Acme Academy",
      brandPrimaryColor: "#1d4ed8",
      apiBaseUrl: "https://api.credify.io/api",
      status: "ACTIVE" as const,
      isTest: false,
      issuedAt: new Date("2026-11-29T00:00:00.000Z"),
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
      portalUrl: "https://certs.acme.edu/c/cred-1",
    };
    expect(provider.isApplicable(activeInput)).toBe(true);
    process.env.BILLING_ENABLED = "true";
    expect(provider.isApplicable(activeInput)).toBe(true);
    expect(
      provider.isApplicable({ ...activeInput, expiresAt: new Date("2020-01-01T00:00:00Z") }),
    ).toBe(false);
    expect(provider.isApplicable({ ...activeInput, status: "REVOKED" })).toBe(false);
    expect(provider.isApplicable({ ...activeInput, isTest: true })).toBe(false);

    // Token derivation is deterministic on credentialId alone (survives PATCH identitySalt rotation)
    const token1 = provider.derivePassAuthToken("cred-1");
    const token2 = provider.derivePassAuthToken("cred-1");
    const otherToken = provider.derivePassAuthToken("cred-2");
    expect(token1).toHaveLength(64);
    expect(token1).toBe(token2);
    expect(token1).not.toBe(otherToken);
    expect(provider.verifyPassAuthToken("cred-1", token1)).toBe(true);
    expect(provider.verifyPassAuthToken("cred-1", otherToken)).toBe(false);

    const pkpass = await provider.generatePkpassBuffer({
      organizationId: "org-1",
      credentialId: "cred-1",
      recipientName: "Ada Lovelace",
      achievementName: "Distributed Systems",
      achievementDescription: "Completed with honors.",
      issuerName: "Acme Academy",
      brandPrimaryColor: "#1d4ed8",
      apiBaseUrl: "https://api.credify.io/api",
      canonicalPortalUrl: "https://certs.acme.edu/c/cred-1",
      status: "ACTIVE",
      effectiveStatus: "ACTIVE",
      issuedAt: new Date("2026-11-29T00:00:00.000Z"),
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
    });

    const entries = readZipArchive(pkpass);
    expect(entries.has("icon.png")).toBe(true);
    expect(entries.has("icon@2x.png")).toBe(true);
    expect(entries.has("logo.png")).toBe(true);
    expect(entries.has("logo@2x.png")).toBe(true);
    expect(entries.has("pass.json")).toBe(true);
    expect(entries.has("manifest.json")).toBe(true);
    expect(entries.has("signature")).toBe(true);

    // Check PNG magic bytes
    expect(entries.get("icon.png")?.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");

    const passJson = JSON.parse(entries.get("pass.json")!.toString("utf8")) as Record<
      string,
      unknown
    >;
    expect(passJson.backgroundColor).toBe("rgb(29, 78, 216)");
    expect(passJson.foregroundColor).toBe("rgb(255, 255, 255)");
    expect(passJson.webServiceURL).toBe("https://api.credify.io/api/public/wallet/apple");
    expect(passJson.authenticationToken).toBe(token1);
    expect(passJson.expirationDate).toBe("2030-01-01T00:00:00.000Z");
    expect(passJson.voided).toBe(false);

    const manifestBytes = entries.get("manifest.json")!;
    const manifestJson = JSON.parse(manifestBytes.toString("utf8")) as Record<string, string>;
    for (const [name, expectedSha1] of Object.entries(manifestJson)) {
      const actualSha1 = createHash("sha1").update(entries.get(name)!).digest("hex");
      expect(actualSha1).toBe(expectedSha1);
    }

    const sigCheck = verifyDetachedPkcs7Signature(
      manifestBytes,
      entries.get("signature")!,
      wwdr.certPem,
    );
    expect(sigCheck.valid).toBe(true);
    expect(sigCheck.wwdrIncluded).toBe(true);

    // Revoked pass includes voided: true and REVOCATION REASON
    const revokedPkpass = await provider.generatePkpassBuffer({
      organizationId: "org-1",
      credentialId: "cred-1",
      recipientName: "Ada Lovelace",
      achievementName: "Distributed Systems",
      achievementDescription: "Completed with honors.",
      issuerName: "Acme Academy",
      brandPrimaryColor: "#ffffff",
      apiBaseUrl: "https://api.credify.io/api",
      canonicalPortalUrl: "https://certs.acme.edu/c/cred-1",
      status: "REVOKED",
      effectiveStatus: "REVOKED",
      issuedAt: new Date("2026-11-29T00:00:00.000Z"),
      expiresAt: null,
      revocationReason: "Issued in error",
    });
    const revokedPass = JSON.parse(
      readZipArchive(revokedPkpass).get("pass.json")!.toString("utf8"),
    ) as {
      voided: boolean;
      foregroundColor: string;
      generic: { backFields: Array<{ key: string; value: string }> };
    };
    expect(revokedPass.voided).toBe(true);
    expect(revokedPass.foregroundColor).toBe("rgb(15, 23, 42)");
    expect(revokedPass.generic.backFields.find((f) => f.key === "revocationReason")?.value).toBe(
      "Issued in error",
    );
  });

  it("GoogleWalletProvider signs a compact RS256 savetowallet JWT verifiable with the SA public key (AC-3)", async () => {
    const provider = new GoogleWalletProvider();
    const url = await provider.buildSaveToWalletUrl({
      organizationId: "org-1",
      credentialId: "cred-1",
      recipientName: "Ada Lovelace",
      achievementName: "Distributed Systems",
      achievementDescription: "Completed with honors.",
      issuerName: "Acme Academy",
      brandPrimaryColor: "#1d4ed8",
      apiBaseUrl: "https://api.credify.io/api",
      canonicalPortalUrl: "https://certs.acme.edu/c/cred-1",
      status: "ACTIVE",
      effectiveStatus: "ACTIVE",
      issuedAt: new Date("2026-11-29T00:00:00.000Z"),
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
    });

    expect(url.startsWith("https://pay.google.com/gp/v/save/")).toBe(true);
    const jwt = url.slice("https://pay.google.com/gp/v/save/".length);
    expect(jwt.length).toBeLessThan(1800);

    const [h, p, s] = jwt.split(".") as [string, string, string];
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${h}.${p}`);
    verifier.end();
    expect(verifier.verify(createPublicKey(google.publicKeyPem), Buffer.from(s, "base64url"))).toBe(
      true,
    );

    const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as {
      iss: string;
      aud: string;
      typ: string;
      origins: string[];
      payload: {
        genericObjects: Array<{
          hexBackgroundColor: string;
          barcode: { type: string; value: string };
        }>;
      };
    };
    expect(claims.iss).toBe("wallet@credify.iam.gserviceaccount.com");
    expect(claims.aud).toBe("google");
    expect(claims.typ).toBe("savetowallet");
    expect(claims.origins).toEqual(["https://certs.acme.edu"]);
    expect(claims.payload.genericObjects[0]?.hexBackgroundColor).toBe("#1d4ed8");
    expect(claims.payload.genericObjects[0]?.barcode).toEqual({
      type: "QR_CODE",
      value: "https://certs.acme.edu/c/cred-1",
    });
  });

  it("enforces F032 SUSPENDED and NOT_YET_VALID containment across Apple, Google, and LinkedIn providers and emits voided+suspensionReason on Apple .pkpass", async () => {
    const apple = new ApplePassKitProvider(new FontRegistryService());
    const googleWallet = new GoogleWalletProvider();
    const linkedin = new LinkedInDeepLinkProvider();

    const baseShare = {
      organizationId: "org_0196f8a2b3c47abc8def012345",
      credentialId: "crd_0196f8a2b3c47abc8def012345",
      recipientName: "Ada Lovelace",
      achievementName: "Licensed Architect",
      issuerName: "Acme Board",
      brandPrimaryColor: "#1d4ed8",
      apiBaseUrl: "https://api.credify.io/api",
      status: "ACTIVE" as const,
      effectiveStatus: "ACTIVE" as const,
      isTest: false,
      issuedAt: new Date("2026-11-29T00:00:00.000Z"),
      validFrom: new Date("2026-11-29T00:00:00.000Z"),
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
      portalUrl: "https://certs.acme.edu/c/7xKpQ9mN2bR4",
    };

    expect(apple.isApplicable(baseShare)).toBe(true);
    expect(googleWallet.isApplicable(baseShare)).toBe(true);
    expect(linkedin.isApplicable(baseShare)).toBe(true);

    const suspendedShare = {
      ...baseShare,
      status: "SUSPENDED" as const,
      effectiveStatus: "SUSPENDED" as const,
    };
    expect(apple.isApplicable(suspendedShare)).toBe(false);
    expect(googleWallet.isApplicable(suspendedShare)).toBe(false);
    expect(linkedin.isApplicable(suspendedShare)).toBe(false);

    const futureShare = {
      ...baseShare,
      effectiveStatus: "NOT_YET_VALID" as const,
      validFrom: new Date("2030-06-01T00:00:00.000Z"),
    };
    expect(apple.isApplicable(futureShare)).toBe(false);
    expect(googleWallet.isApplicable(futureShare)).toBe(false);
    expect(linkedin.isApplicable(futureShare)).toBe(false);

    // Suspended Apple pass update emits voided: true and suspensionReason back-field
    const suspendedPkpass = await apple.generatePkpassBuffer({
      organizationId: baseShare.organizationId,
      credentialId: baseShare.credentialId,
      recipientName: baseShare.recipientName,
      achievementName: baseShare.achievementName,
      achievementDescription: "Renewable professional license.",
      issuerName: baseShare.issuerName,
      brandPrimaryColor: baseShare.brandPrimaryColor,
      apiBaseUrl: baseShare.apiBaseUrl,
      canonicalPortalUrl: baseShare.portalUrl,
      status: "SUSPENDED",
      effectiveStatus: "SUSPENDED",
      issuedAt: baseShare.issuedAt,
      validFrom: baseShare.validFrom,
      expiresAt: baseShare.expiresAt,
      suspendedAt: new Date("2026-12-23T12:00:00.000Z"),
      suspensionReason: "Pending renewal audit",
    });

    const passJson = JSON.parse(
      readZipArchive(suspendedPkpass).get("pass.json")!.toString("utf8"),
    ) as {
      voided: boolean;
      generic: { backFields: Array<{ key: string; label: string; value: string }> };
    };
    expect(passJson.voided).toBe(true);
    expect(passJson.generic.backFields.find((f) => f.key === "suspensionReason")?.value).toBe(
      "Pending renewal audit",
    );
  });
});
