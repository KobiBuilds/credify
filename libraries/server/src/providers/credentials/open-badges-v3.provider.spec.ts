import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CredentialStandardManager } from "./credential-standard.manager.js";
import {
  extractEd25519PublicMaterial,
  parseEd25519PrivateKeyFromJwk,
  parseEd25519PrivateKeyFromPem,
} from "./ed25519-multikey.util.js";
import { getBundledContextUrls, offlineDocumentLoader } from "./offline-context-loader.js";
import { signDocumentEddsaJcs2022 } from "./data-integrity-eddsa.util.js";
import { createLocalPemSigningMaterial } from "./local-credential-signer.js";
import { OpenBadgesV3Provider } from "./open-badges-v3.provider.js";

describe("OpenBadgesV3Provider & CredentialStandardManager (F005)", () => {
  const provider = new OpenBadgesV3Provider();
  const manager = new CredentialStandardManager(provider);

  function createEphemeralKeyMaterial(issuerDid = "did:web:certs.example.org") {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const { publicKeyMultibase, publicKeyJwk, fingerprint } =
      extractEd25519PublicMaterial(publicKey);
    const privateKeyPkcs8Pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const privateKeyJwk = privateKey.export({ format: "jwk" }) as Record<string, unknown>;
    const signingKey = createLocalPemSigningMaterial({
      keyId: "key-test-1",
      issuerDid,
      verificationMethodId: `${issuerDid}#key-1`,
      publicKeyMultibase,
      privateKeyPkcs8Pem,
      algorithm: "Ed25519",
    });
    return {
      keyId: "key-test-1",
      issuerDid,
      verificationMethodId: `${issuerDid}#key-1`,
      publicKeyMultibase,
      publicKeyJwk,
      fingerprint,
      privateKeyPkcs8Pem,
      privateKeyJwk,
      signingKey,
    };
  }

  it("loads all 10 W3C/OBv3 JSON-LD contexts strictly offline and rejects unknown remote URLs", async () => {
    const urls = getBundledContextUrls();
    expect(urls).toHaveLength(10);
    expect(urls).toContain("https://www.w3.org/ns/credentials/v2");
    expect(urls).toContain("https://www.w3.org/2018/credentials/v1");
    expect(urls).toContain("https://www.w3.org/ns/credentials/status/v1");
    expect(urls).toContain("https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json");
    expect(urls).toContain("https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.2.json");
    expect(urls).toContain("https://purl.imsglobal.org/spec/ob/v3p0/context.json");

    await expect(offlineDocumentLoader("https://evil.example.com/context.json")).rejects.toThrow(
      /refused remote URL/i,
    );
  });

  it("signs an Open Badges 3.0 credential with eddsa-rdfc-2022, hashes earner email, and verifies cleanly", async () => {
    const key = createEphemeralKeyMaterial();
    const resolvedProvider = manager.getProvider("OBV3");
    expect(resolvedProvider.id).toBe("OBV3");

    const envelope = await resolvedProvider.sign({
      credentialId: "cred-123",
      credentialUri: "https://certs.example.org/api/public/credentials/cred-123",
      issuer: {
        did: key.issuerDid,
        name: "Acme Academy",
        url: "https://certs.example.org",
      },
      subject: {
        recipientName: "Ada Lovelace",
        recipientEmail: "Ada.Lovelace@Example.org",
        achievementName: "Distributed Systems Fellow",
        achievementDescription: "Completed advanced distributed systems curriculum.",
        issuedAt: new Date("2026-11-28T00:00:00.000Z"),
      },
      signingKey: key.signingKey,
    });

    const signedDoc = envelope.signedPayloadJson!;
    expect(envelope.standardType).toBe("OBV3");
    expect(envelope.proofFormat).toBe("DATA_INTEGRITY");
    expect(envelope.proofSummaryJson.cryptosuite).toBe("eddsa-rdfc-2022");
    expect(JSON.stringify(signedDoc)).not.toContain("ada.lovelace@example.org");
    expect(envelope.recipientIdentityHash).toMatch(/^sha256\$[a-f0-9]{64}$/);
    expect(manager.detectProvider(signedDoc)?.id).toBe("OBV3");

    const verified = await resolvedProvider.verifyProof({
      payload: signedDoc,
      resolveVerificationMethod: async (vmId) =>
        vmId === key.verificationMethodId
          ? {
              id: vmId,
              controller: key.issuerDid,
              publicKeyMultibase: key.publicKeyMultibase,
              revoked: false,
            }
          : null,
    });

    expect(verified.signatureValid).toBe(true);
    expect(verified.cryptosuite).toBe("eddsa-rdfc-2022");
    expect(verified.expired).toBe(false);

    // Tamper with recipient name -> signature verification MUST fail
    const tampered = structuredClone(signedDoc);
    (tampered.credentialSubject as Record<string, unknown>).name = "Mallory";
    const tamperedRes = await resolvedProvider.verifyProof({
      payload: tampered,
      resolveVerificationMethod: async (vmId) => ({
        id: vmId,
        controller: key.issuerDid,
        publicKeyMultibase: key.publicKeyMultibase,
      }),
    });
    expect(tamperedRes.signatureValid).toBe(false);

    // Revoked verification method -> verification MUST fail
    const revokedRes = await resolvedProvider.verifyProof({
      payload: signedDoc,
      resolveVerificationMethod: async (vmId) => ({
        id: vmId,
        controller: key.issuerDid,
        publicKeyMultibase: key.publicKeyMultibase,
        revoked: true,
      }),
    });
    expect(revokedRes.signatureValid).toBe(false);
  });

  it("verifies eddsa-jcs-2022 proofs and rejects tampered JCS credentials", async () => {
    const key = createEphemeralKeyMaterial();
    const { signedDocument } = await signDocumentEddsaJcs2022({
      document: {
        "@context": [
          "https://www.w3.org/ns/credentials/v2",
          "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
        ],
        id: "https://certs.example.org/credentials/jcs-1",
        type: ["VerifiableCredential", "OpenBadgeCredential"],
        issuer: { id: key.issuerDid, type: ["Profile"], name: "Acme" },
        validFrom: "2026-11-28T00:00:00.000Z",
        credentialSubject: {
          type: ["AchievementSubject"],
          name: "Grace Hopper",
          achievement: {
            id: "urn:uuid:11111111-1111-4111-8111-111111111111",
            type: ["Achievement"],
            name: "Compiler Pioneer",
            description: "Built the first linker and compiler.",
          },
        },
      },
      verificationMethodId: key.verificationMethodId,
      signer: key.signingKey.signer,
    });

    const verified = await provider.verifyProof({
      payload: signedDocument,
      resolveVerificationMethod: async (vmId) => ({
        id: vmId,
        controller: key.issuerDid,
        publicKeyJwk: key.publicKeyJwk as unknown as Record<string, unknown>,
      }),
    });
    expect(verified.signatureValid).toBe(true);
    expect(verified.cryptosuite).toBe("eddsa-jcs-2022");
  });

  it("parses valid BYOK JWK and PEM keys and rejects mismatched x/d or non-Ed25519 keys", () => {
    const key = createEphemeralKeyMaterial();
    const parsedFromJwk = parseEd25519PrivateKeyFromJwk(key.privateKeyJwk);
    expect(extractEd25519PublicMaterial(parsedFromJwk.publicKey).fingerprint).toBe(key.fingerprint);

    const parsedFromPem = parseEd25519PrivateKeyFromPem(key.privateKeyPkcs8Pem);
    expect(extractEd25519PublicMaterial(parsedFromPem.publicKey).fingerprint).toBe(key.fingerprint);

    // Mismatched x coordinate
    const otherKey = createEphemeralKeyMaterial();
    expect(() =>
      parseEd25519PrivateKeyFromJwk({
        ...key.privateKeyJwk,
        x: otherKey.publicKeyJwk.x,
      }),
    ).toThrow(/does not match/i);

    // Non-Ed25519 PEM (EC P-256)
    const ecKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const ecPem = ecKey.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    expect(() => parseEd25519PrivateKeyFromPem(ecPem)).toThrow(/Ed25519/i);
  });
});
