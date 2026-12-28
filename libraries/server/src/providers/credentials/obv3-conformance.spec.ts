import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Ajv2019 } from "ajv/dist/2019.js";
import addFormatsMod from "ajv-formats";
import { afterEach, describe, expect, it } from "vitest";
import {
  PortalUrlService,
  resolveAbsoluteCredentialAssetUrl,
  sanitizeIssuerProfileUrl,
} from "../../domains/portal/portal-url.service.js";
import {
  signDocumentEddsaRdfc2022,
  verifyDocumentDataIntegrityEddsa,
} from "./data-integrity-eddsa.util.js";
import { extractEd25519PublicMaterial } from "./ed25519-multikey.util.js";
import {
  createLocalPemCredentialSigner,
  createLocalPemSigningMaterial,
} from "./local-credential-signer.js";
import { OpenBadgesV3Provider } from "./open-badges-v3.provider.js";

const addFormats = ("default" in addFormatsMod ? addFormatsMod.default : addFormatsMod) as (
  ajv: Ajv2019,
) => Ajv2019;

const achievementCredentialSchema = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL("./obv3-schemas/ob_v3p0_achievementcredential_schema.json", import.meta.url),
    ),
    "utf8",
  ),
) as Record<string, unknown>;

const profileSchema = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./obv3-schemas/ob_v3p0_profile_schema.json", import.meta.url)),
    "utf8",
  ),
) as Record<string, unknown>;

const ajv = addFormats(new Ajv2019({ strict: false, allErrors: true }));
const validateAchievementCredential = ajv.compile(achievementCredentialSchema);
const validateProfile = ajv.compile(profileSchema);

function createEphemeralKey(issuerDid = "did:web:certs.example.org") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const { publicKeyMultibase } = extractEd25519PublicMaterial(publicKey);
  const privateKeyPkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  return createLocalPemSigningMaterial({
    keyId: "key-1",
    issuerDid,
    verificationMethodId: `${issuerDid}#key-1`,
    publicKeyMultibase,
    privateKeyPkcs8Pem,
    algorithm: "Ed25519",
  });
}

describe("F025 Open Badges 3.0 Core Conformance (Ajv2019, OB-IMPL-30 §9 & safe: true)", () => {
  const provider = new OpenBadgesV3Provider();
  const savedEnv = {
    ALLOW_HTTP_DID_WEB: process.env.ALLOW_HTTP_DID_WEB,
    FRONTEND_URL: process.env.FRONTEND_URL,
    MAIN_URL: process.env.MAIN_URL,
  };

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  });

  it("validates minimal, full (with normalized relative local storage assets), and GDPR-erased OB 3.0 credentials against official Draft 2019-09 schemas", async () => {
    const key = createEphemeralKey("did:web:certs.example.org:orgs:acme");
    const baseOrigin = "https://api.example.org";

    // 1. Minimal credential
    const minimal = await provider.sign({
      credentialId: "cred-min-1",
      credentialUri: `${baseOrigin}/api/public/credentials/cred-min-1`,
      issuer: {
        did: key.issuerDid,
        name: "Acme Academy",
        url: "https://acme.example.org",
      },
      subject: {
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@example.org",
        achievementName: "Foundations of Computing",
        achievementDescription: "Completed foundational computing coursework.",
        issuedAt: new Date("2026-12-01T00:00:00.000Z"),
      },
      signingKey: key,
    });
    const minimalDoc = minimal.signedPayloadJson!;
    expect(
      validateAchievementCredential(minimalDoc),
      JSON.stringify(validateAchievementCredential.errors),
    ).toBe(true);
    expect(validateProfile(minimalDoc.issuer), JSON.stringify(validateProfile.errors)).toBe(true);

    // 2. Full credential including self-hosted relative /api/storage/public/... URLs normalized to absolute URLs
    const normalizedLogo = resolveAbsoluteCredentialAssetUrl(
      "/api/storage/public/orgs/acme/logo.png",
      baseOrigin,
    );
    const normalizedBadgeImg = resolveAbsoluteCredentialAssetUrl(
      "/api/storage/public/orgs/acme/badge.png",
      baseOrigin,
    );
    expect(normalizedLogo).toBe("https://api.example.org/api/storage/public/orgs/acme/logo.png");
    expect(normalizedBadgeImg).toBe(
      "https://api.example.org/api/storage/public/orgs/acme/badge.png",
    );

    const full = await provider.sign({
      credentialId: "cred-full-1",
      credentialUri: `${baseOrigin}/api/public/credentials/cred-full-1`,
      issuer: {
        did: key.issuerDid,
        name: "Acme Academy",
        url: "https://acme.example.org",
        imageUrl: normalizedLogo,
        email: "badges@acme.example.org",
      },
      subject: {
        recipientName: "Grace Hopper",
        recipientEmail: "grace@example.org",
        achievementName: "Systems Architecture",
        achievementDescription: "Designed fault-tolerant systems.",
        achievementCriteriaNarrative: "Passed oral defense and capstone project.",
        achievementImageUrl: normalizedBadgeImg,
        issuedAt: new Date("2026-12-01T00:00:00.000Z"),
        expiresAt: new Date("2028-12-01T00:00:00.000Z"),
        statusListEntry: {
          id: `${baseOrigin}/orgs/acme/status-lists/list-1#42`,
          statusListCredential: `${baseOrigin}/orgs/acme/status-lists/list-1`,
          statusListIndex: "42",
          statusPurpose: "revocation",
        },
        evidence: [
          {
            id: "https://portfolio.example.org/capstone/123",
            name: "Capstone Report",
            narrative: "Peer-reviewed technical report.",
          },
        ],
      },
      signingKey: key,
    });
    const fullDoc = full.signedPayloadJson!;
    expect(
      validateAchievementCredential(fullDoc),
      JSON.stringify(validateAchievementCredential.errors),
    ).toBe(true);
    expect(validateProfile(fullDoc.issuer), JSON.stringify(validateProfile.errors)).toBe(true);

    // 3. GDPR-erased credential (redacted recipient name & placeholder email, preserved status list)
    const erased = await provider.sign({
      credentialId: "cred-erased-1",
      credentialUri: `${baseOrigin}/api/public/credentials/cred-erased-1`,
      issuer: {
        did: key.issuerDid,
        name: "Acme Academy",
        url: "https://acme.example.org",
      },
      subject: {
        recipientName: "Redacted Recipient",
        recipientEmail: "erased-0123456789abcdef@erased.invalid",
        achievementName: "Systems Architecture",
        achievementDescription: "Designed fault-tolerant systems.",
        issuedAt: new Date("2026-12-01T00:00:00.000Z"),
        statusListEntry: {
          id: `${baseOrigin}/orgs/acme/status-lists/list-1#43`,
          statusListCredential: `${baseOrigin}/orgs/acme/status-lists/list-1`,
          statusListIndex: "43",
          statusPurpose: "revocation",
        },
      },
      signingKey: key,
    });
    expect(
      validateAchievementCredential(erased.signedPayloadJson),
      JSON.stringify(validateAchievementCredential.errors),
    ).toBe(true);
  });

  it("reproduces 1EdTech OB-IMPL-30 §9 Linked Data Proof Test Vector deterministically", async () => {
    // Published OB-IMPL-30 §9.1 Ed25519 seed bytes (32 bytes, zero PEM headers in source)
    const seedHex = "6241a409e6707bb640a0140a8a32bc3d193c33a661747284d6adfa4ed4180be4";
    const expectedPubHex = "4bdeafde2ea8beefadd8c699b5c7e0704cf51154d52e17b20b71337ca04cc5a5";
    const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
    const pkcs8Der = Buffer.concat([pkcs8Prefix, Buffer.from(seedHex, "hex")]);
    const privateKey = createPrivateKey({ key: pkcs8Der, format: "der", type: "pkcs8" });
    const publicKey = createPublicKey(privateKey);

    const extracted = extractEd25519PublicMaterial(publicKey);
    expect(extracted.rawPublicKey.toString("hex")).toBe(expectedPubHex);
    expect(extracted.publicKeyMultibase).toBe("z6MkjZRZv3aez3r18pB1RBFJR1kwUVJ5jHt92JmQwXbd5hwi");

    const verificationMethodId =
      "https://example.edu/issuers/565049#z6MkjZRZv3aez3r18pB1RBFJR1kwUVJ5jHt92JmQwXbd5hwi";
    const document: Record<string, unknown> = {
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
      ],
      id: "http://example.com/credentials/3527",
      type: ["VerifiableCredential", "OpenBadgeCredential"],
      issuer: {
        id: "https://example.edu/issuers/565049",
        type: ["Profile"],
        url: "https://www.imsglobal.org",
        name: "Example Corp",
      },
      validFrom: "2010-01-01T00:00:00Z",
      name: "Teamwork Badge",
      credentialSubject: {
        id: "did:example:ebfeb1f712ebc6f1c276e12ec21",
        type: ["AchievementSubject"],
        achievement: {
          id: "https://example.com/achievements/21st-century-skills/teamwork",
          type: ["Achievement"],
          criteria: {
            narrative:
              "Team members are nominated for this badge by their peers and recognized upon review by Example Corp management.",
          },
          description:
            "This badge recognizes the development of the capacity to collaborate within a group environment.",
          name: "Teamwork",
        },
      },
    };

    const vectorSigner = createLocalPemCredentialSigner({
      keyId: "key-vector",
      verificationMethodId,
      issuerDid: "https://example.edu/issuers/565049",
      algorithm: "Ed25519",
      publicKeyMultibase: extracted.publicKeyMultibase,
      privateKeyPkcs8Pem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    });
    const { signedDocument, proof } = await signDocumentEddsaRdfc2022({
      document,
      verificationMethodId,
      signer: vectorSigner,
      created: "2010-01-01T19:23:24Z",
    });

    expect(proof.proofValue).toBe(
      "z5x9aCBYovW3CQCbKdNyhEm7ffYSw1YpEdPywQJoNbzDD2gkzQDKJ1sYKJaWvqZtkMtSbz35HcbgXVEDYHxCzgkCr",
    );

    const verified = await verifyDocumentDataIntegrityEddsa({
      payload: signedDocument,
      resolveVerificationMethod: async (vmId) =>
        vmId === verificationMethodId
          ? {
              id: vmId,
              controller: "https://example.edu/issuers/565049",
              publicKeyMultibase: extracted.publicKeyMultibase,
              revoked: false,
            }
          : null,
    });
    expect(verified.signatureValid).toBe(true);
    expect(verified.cryptosuite).toBe("eddsa-rdfc-2022");
  });

  it("enforces JSON-LD safe: true rejecting unmapped properties and relative @id IRIs during signing and verification", async () => {
    const key = createEphemeralKey("did:web:certs.example.org");
    const validBaseDoc: Record<string, unknown> = {
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
      ],
      id: "https://certs.example.org/api/public/credentials/safe-1",
      type: ["VerifiableCredential", "OpenBadgeCredential"],
      issuer: {
        id: key.issuerDid,
        type: ["Profile"],
        name: "Acme Academy",
      },
      validFrom: "2026-12-01T00:00:00.000Z",
      credentialSubject: {
        type: ["AchievementSubject"],
        name: "Ada",
        achievement: {
          id: "urn:uuid:11111111-1111-4111-8111-111111111111",
          type: ["Achievement"],
          name: "Safe Mode Honors",
          description: "Strict JSON-LD safe mode test.",
        },
      },
    };

    // Unmapped property fails safe: true during signing
    await expect(
      signDocumentEddsaRdfc2022({
        document: { ...validBaseDoc, unmappedSneakyField: "dropped-if-unsafe" },
        verificationMethodId: key.verificationMethodId,
        signer: key.signer,
      }),
    ).rejects.toThrow();

    // Relative @id IRI fails safe: true during signing
    await expect(
      signDocumentEddsaRdfc2022({
        document: {
          ...validBaseDoc,
          issuer: {
            id: key.issuerDid,
            type: ["Profile"],
            name: "Acme Academy",
            image: { id: "/api/storage/public/orgs/acme/logo.png", type: "Image" },
          },
        },
        verificationMethodId: key.verificationMethodId,
        signer: key.signer,
      }),
    ).rejects.toThrow();

    // Unmapped property injected after signing fails safe: true during verification
    const { signedDocument } = await signDocumentEddsaRdfc2022({
      document: validBaseDoc,
      verificationMethodId: key.verificationMethodId,
      signer: key.signer,
    });
    const verified = await verifyDocumentDataIntegrityEddsa({
      payload: { ...signedDocument, unmappedAfterSign: "tamper" },
      resolveVerificationMethod: async (vmId) => ({
        id: vmId,
        controller: key.issuerDid,
        publicKeyMultibase: key.publicKeyMultibase,
      }),
    });
    expect(verified.signatureValid).toBe(false);
    expect(verified.checks.some((c) => c.name === "canonicalization" && !c.passed)).toBe(true);
  });

  it("enforces sanitizeIssuerProfileUrl, resolveAbsoluteCredentialAssetUrl, and PortalUrlService.resolveIssuerProfileUrl precedence", async () => {
    delete process.env.ALLOW_HTTP_DID_WEB;
    process.env.FRONTEND_URL = "https://app.example.com/";

    expect(sanitizeIssuerProfileUrl("https://acme.edu/")).toBe("https://acme.edu");
    expect(sanitizeIssuerProfileUrl("https://acme.edu/badges?x=1")).toBe(
      "https://acme.edu/badges?x=1",
    );
    expect(sanitizeIssuerProfileUrl("https://user:pass@acme.edu")).toBeUndefined();
    expect(sanitizeIssuerProfileUrl("javascript:alert(1)")).toBeUndefined();
    expect(sanitizeIssuerProfileUrl("http://localhost:3000")).toBeUndefined();

    process.env.ALLOW_HTTP_DID_WEB = "true";
    expect(sanitizeIssuerProfileUrl("http://localhost:3000/")).toBe("http://localhost:3000");
    expect(sanitizeIssuerProfileUrl("http://certs.acme.test")).toBeUndefined();
    expect(
      sanitizeIssuerProfileUrl("http://certs.acme.test/", { allowHttpForVerifiedHost: true }),
    ).toBe("http://certs.acme.test");

    // Relative /api/storage/public/... asset normalization in self-hosted mode
    expect(
      resolveAbsoluteCredentialAssetUrl(
        "/api/storage/public/orgs/acme/logo.png",
        "http://localhost:4000/",
      ),
    ).toBe("http://localhost:4000/api/storage/public/orgs/acme/logo.png");
    expect(resolveAbsoluteCredentialAssetUrl("javascript:alert(1)", "https://api.acme.edu")).toBe(
      undefined,
    );

    // Precedence: issuerWebsiteUrl -> verified primary custom domain -> FRONTEND_URL/MAIN_URL
    delete process.env.ALLOW_HTTP_DID_WEB;
    const withCustomDomain = new PortalUrlService({
      resolveOrganizationSlugByHost: async () => null,
      resolveOrganizationByHost: async () => null,
      resolvePrimaryDomainByOrganizationId: async () => "certs.acme.edu",
    });
    expect(await withCustomDomain.resolveIssuerProfileUrl("org-1", "https://www.acme.edu/")).toBe(
      "https://www.acme.edu",
    );
    expect(await withCustomDomain.resolveIssuerProfileUrl("org-1", null)).toBe(
      "https://certs.acme.edu",
    );

    const withoutCustomDomain = new PortalUrlService({
      resolveOrganizationSlugByHost: async () => null,
      resolveOrganizationByHost: async () => null,
      resolvePrimaryDomainByOrganizationId: async () => null,
    });
    expect(await withoutCustomDomain.resolveIssuerProfileUrl("org-1", null)).toBe(
      "https://app.example.com",
    );

    // When FRONTEND_URL is http:// in prod (ALLOW_HTTP_DID_WEB unset), omit url cleanly (never API_BASE_URL)
    process.env.FRONTEND_URL = "http://localhost:3000";
    expect(await withoutCustomDomain.resolveIssuerProfileUrl("org-1", null)).toBeUndefined();
  });
});
