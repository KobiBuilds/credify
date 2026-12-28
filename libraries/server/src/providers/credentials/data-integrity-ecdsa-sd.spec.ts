import { generateKeyPairSync } from "node:crypto";
import { encode as cborEncode, Tagged } from "cborg";
import { describe, expect, it } from "vitest";
import {
  CORE_ECDSA_SD_MANDATORY_POINTERS,
  decodeEcdsaSdProofValue,
  deriveDocumentEcdsaSd2023,
  ECDSA_SD_BASE_PROOF_HEADER,
  ECDSA_SD_DERIVED_PROOF_HEADER,
  isEcdsaSd2023BaseProof,
  isEcdsaSd2023DerivedProof,
  listDisclosablePointers,
  resolveEffectiveMandatoryPointers,
  SelectiveDisclosurePointerError,
  selectPaths,
  signDocumentEcdsaSd2023Base,
  verifyDocumentEcdsaRdfc2019,
  verifyDocumentEcdsaSd2023,
  type JsonLdDocumentLoader,
} from "./data-integrity-ecdsa-sd.util.js";
import { createLocalPemCredentialSigner } from "./local-credential-signer.js";
import {
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  offlineDocumentLoader,
  W3C_VC_V2_CONTEXT_URL,
} from "./offline-context-loader.js";
import {
  decodeP256PublicKeyMultibase,
  decodeP256PublicKeyMulticodecBytes,
  encodeP256PublicKeyMultibase,
  encodeP256PublicKeyMulticodecBytes,
  extractP256PublicMaterial,
  p256PublicKeyObjectFromJwk,
  p256PublicKeyObjectFromMultibase,
  parseP256PrivateKeyFromJwk,
  parseP256PrivateKeyFromPem,
} from "./p256-multikey.util.js";

/**
 * Test-only offline JSON-LD loader that extends Credify's bundled contexts with the
 * two W3C Data Integrity ECDSA v1.0 Appendix A.1 / A.7 example contexts without
 * touching production `offlineDocumentLoader` or making network calls.
 */
const W3C_TEST_VECTOR_DOCUMENT_LOADER: JsonLdDocumentLoader = async (url) => {
  if (url === "https://www.w3.org/ns/credentials/examples/v2") {
    return {
      contextUrl: null,
      documentUrl: url,
      document: {
        "@context": {
          "@protected": true,
          AlumniCredential: "https://www.w3.org/ns/credentials/examples#AlumniCredential",
          alumniOf: "https://www.w3.org/ns/credentials/examples#alumniOf",
        },
      },
    };
  }
  if (url === "https://w3id.org/citizenship/v4rc1") {
    return {
      contextUrl: null,
      documentUrl: url,
      document: {
        "@context": {
          "@protected": true,
          EmploymentAuthorizationDocumentCredential:
            "https://w3id.org/citizenship#EmploymentAuthorizationDocumentCredential",
          EmploymentAuthorizationDocument:
            "https://w3id.org/citizenship#EmploymentAuthorizationDocument",
          Person: "https://schema.org/Person",
          EmployablePerson: "https://w3id.org/citizenship#EmployablePerson",
          givenName: "https://schema.org/givenName",
          additionalName: "https://schema.org/additionalName",
          familyName: "https://schema.org/familyName",
          gender: "https://schema.org/gender",
          image: {
            "@id": "https://schema.org/image",
            "@type": "@id",
          },
          birthDate: {
            "@id": "https://schema.org/birthDate",
            "@type": "http://www.w3.org/2001/XMLSchema#dateTime",
          },
          birthCountry: "https://w3id.org/citizenship#birthCountry",
          residentSince: {
            "@id": "https://w3id.org/citizenship#residentSince",
            "@type": "http://www.w3.org/2001/XMLSchema#dateTime",
          },
          employmentAuthorizationDocument:
            "https://w3id.org/citizenship#employmentAuthorizationDocument",
          identifier: "https://schema.org/identifier",
          lprCategory: "https://w3id.org/citizenship#lprCategory",
          lprNumber: "https://w3id.org/citizenship#lprNumber",
        },
      },
    };
  }
  return offlineDocumentLoader(url);
};

// Official W3C Data Integrity ECDSA Cryptosuites v1.0 Appendix A.1 signed credential
const W3C_A1_PUBLIC_KEY_MULTIBASE = "zDnaepBuvsQ8cpsWrVKw8fbpGpvPeNSjVPTWoq6cRqaYzBKVP";
const W3C_A1_SIGNED_CREDENTIAL: Record<string, unknown> = {
  "@context": [
    "https://www.w3.org/ns/credentials/v2",
    "https://www.w3.org/ns/credentials/examples/v2",
  ],
  id: "urn:uuid:58172aac-d8ba-11ed-83dd-0b3aef56cc33",
  type: ["VerifiableCredential", "AlumniCredential"],
  name: "Alumni Credential",
  description: "A minimum viable example of an Alumni Credential.",
  issuer: "https://vc.example/issuers/5678",
  validFrom: "2023-01-01T00:00:00Z",
  credentialSubject: {
    id: "did:example:abcdefgh",
    alumniOf: "The School of Examples",
  },
  proof: {
    type: "DataIntegrityProof",
    cryptosuite: "ecdsa-rdfc-2019",
    created: "2023-02-24T23:36:38Z",
    verificationMethod:
      "did:key:zDnaepBuvsQ8cpsWrVKw8fbpGpvPeNSjVPTWoq6cRqaYzBKVP#zDnaepBuvsQ8cpsWrVKw8fbpGpvPeNSjVPTWoq6cRqaYzBKVP",
    proofPurpose: "assertionMethod",
    proofValue:
      "zaHXrr7AQdydBk3ahpCDpWbxfLokDqmCToYm2dyWvpcFVyWooC2he63w1f7UNQoAMKdhaRtcnaE2KTo5o5vTCcfw",
  },
};

// Official W3C Data Integrity ECDSA Cryptosuites v1.0 Appendix A.7 base & derived proofs
const W3C_A7_BASE_SIGNED_CREDENTIAL: Record<string, unknown> = {
  "@context": ["https://www.w3.org/ns/credentials/v2", "https://w3id.org/citizenship/v4rc1"],
  type: ["VerifiableCredential", "EmploymentAuthorizationDocumentCredential"],
  issuer: {
    id: "did:key:zDnaegE6RR3atJtHKwTRTWHsJ3kNHqFwv7n9YjTgmU7TyfU76",
    image:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2NgUPr/HwADaAIhG61j/AAAAABJRU5ErkJggg==",
  },
  credentialSubject: {
    type: ["Person", "EmployablePerson"],
    givenName: "JOHN",
    additionalName: "JACOB",
    familyName: "SMITH",
    image:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2Ng+M/wHwAEAQH/7yMK/gAAAABJRU5ErkJggg==",
    gender: "Male",
    residentSince: "2015-01-01",
    birthCountry: "Bahamas",
    birthDate: "1999-07-17",
    employmentAuthorizationDocument: {
      type: "EmploymentAuthorizationDocument",
      identifier: "83627465",
      lprCategory: "C09",
      lprNumber: "999-999-999",
    },
  },
  name: "Employment Authorization Document",
  description: "Example Employment Authorization Document.",
  validFrom: "2019-12-03T00:00:00Z",
  validUntil: "2029-12-03T00:00:00Z",
  proof: {
    type: "DataIntegrityProof",
    cryptosuite: "ecdsa-sd-2023",
    created: "2023-08-15T23:36:38Z",
    verificationMethod:
      "did:key:zDnaepBuvsQ8cpsWrVKw8fbpGpvPeNSjVPTWoq6cRqaYzBKVP#zDnaepBuvsQ8cpsWrVKw8fbpGpvPeNSjVPTWoq6cRqaYzBKVP",
    proofPurpose: "assertionMethod",
    proofValue:
      "u2V0AhVhAuNxVr-tkJ6mQ6dYMDTY7ZUMG2ScD5QNiEMopYZ2O0gQZS6PYbjHNvJn07p1fJfDMHB9E9fo5q-yaUM31GbRX4FgjgCQCKnLOGbY_FuM-ASpSkkOxsIR2E8n7Ml2q1UQ6tEwzi5NYIAARIjNEVWZ3iJmqu8zd7v8AESIzRFVmd4iZqrvM3e7_lFhA_ZHsSLNSSWX3oUU-n_oGcFTspvfWM4qEUl6zKIuwyvepZR8C_uFNbTPuFnmqiCg0jMxXThlNf1f8qL41TBsw91hAyS5upfZTQ8cErJRQ2k1V-HNCgpubrXr6zoMAoIebyZcuxIee67qv_ZrZ4_kdKRlxyP_l12hJfWL6JyVqfgO_mVhAXZj32ACuKqYpJ6ZeA0WlrgLfBByc0m3hUlpjQxuTYMJCFnN9I3TQeJ1OQKzdC_dbB3wGU0ptJYCErYvrFJmA1lhAyNcO3meGSzIZ3LPDgxQBygaaxfjbnicU1fV_Nnx2Mg0eCp-kkXVRrdgRpBXhm8wywBfvW6Augf7WcscnESMLEFhAOmJjWQq3-8Tl73vGw_a5zdipbHxNmh8SBhIhPKOaUPOde1bWNl6tYFS9vkuXGydp1hhBo_cjanQ05fGw9uLo_FhA9fH-KZCvWTYczUhjNZQFFkzmoIB9_t0tGXKCbmt57gUd8W9d_EPVftDVd0O5TE9X3VeE-7BKm_K2tyWPXFlVJFhARLaDMNGxLO7GwH7VYFh7a_1JyDH6kMGoclpBo-MkfylQvP5RoLJr9CLpT4EQAdwXsbk7P4JCNFesxcGfIU2l4VhAwpdEub-2iiUOsXqvSUFqinel7tAb4YwyeKN4Tbj2cxvaPalWhVvCfzvJHj-DMTceEAci_CI77LRwcqRbdlO-CFhAK2bSlvLQn_KA1M3sHQK2w4Bl7TbJm220CpqAD0-upGGHx7QsbLIytRA7yIRF9eHzLIlpIHFUbzFqg2zTGpefjVhAAW_fJBia3vp3PCatLgSCrr90p7uNWhQnI9Q9GK3AScQI-q_c74uxHNycco2PdGrjLgMZd2e7Gqkf1hqPxJk6vlhA5-5CCqAnukZxuSbCnixXT5RGFmCgs9bIKMzlAxTZ4eTDRu0Rk1Kt9hQcZuL85KLLdIbD-BzELjiKX5IShWd9lFhA_1FuHFme8jd5zdWmrjSn2xodJEUU0yMIqAl1LmwtES5ae0czYMC4yvJ5SaoWHRCHbRnHe1DnYWBzbx6kz976olhAyFNzACx3-yXniAwbLfLi-mwl3s9WOwqIMy5GVHc7CLkoa2Xv_gD4aJ3wPfbi381Fde_yOgjJK9Ng4oXCK_orXVhACekfid_QolL3mpcMrsVYFM1XCo5B7CrCXDO9iv5HmnC450TTY7x9qjE2JdDLTB6oxkyHV3g16bdBa0YVu4Le-VhAsYGYbvLPt3tx8nz7Q2W4hgeZ2ehMPfYrOGMxklDVepHUKcsVEnEiw2_TSpLqB0W0pkFFTFYcVcN3Qe4keoZiZFhAE9AqnK8Nlrn77Dl9T6rZDnjFbQy9kzIk1YtcgWI-NXGyKqFbxK0gHDZONWZ5PJ3anJg-mWX0fHzl_24bQkhN1FhAkcyVJLSqNG_G5AnpSyi4qYkUka5ifkfmDwzTbZADTrl6hZX8s1oH0_ql_CE-dZsL6gPLgsWKNxHJ3imbfneQS1hAItlRwgLNLb-Spf0gSD9hgXfxbAiqeY_W6KBjH7ptBZ4wTB7ZajeFqhviU56x-sIsqs4fRQtaOkhgLH-0xo8te1hA0PvPUY7BXD8Q2NKydZY4BwMK1-SwPmx6bKDmtz1h8VqU12CX_JHhqCjH2ScrF4uM7WQi2zbpoahc4qGOORFVQlhAvmNmrOxVc3anGkUPhil59g5kK47a_BBOr0aReEu0gkXz158JPNH2MdVSF64vnzDxfZuhuYquReAkYeHbm94SH4FnL2lzc3Vlcg",
  },
};

const W3C_A7_EXPECTED_DERIVED_PROOF_VALUE =
  "u2V0BhVhAuNxVr-tkJ6mQ6dYMDTY7ZUMG2ScD5QNiEMopYZ2O0gQZS6PYbjHNvJn07p1fJfDMHB9E9fo5q-yaUM31GbRX4FgjgCQCKnLOGbY_FuM-ASpSkkOxsIR2E8n7Ml2q1UQ6tEwzi5OGWED9kexIs1JJZfehRT6f-gZwVOym99YzioRSXrMoi7DK96llHwL-4U1tM-4WeaqIKDSMzFdOGU1_V_yovjVMGzD3WEDJLm6l9lNDxwSslFDaTVX4c0KCm5utevrOgwCgh5vJly7Eh57ruq_9mtnj-R0pGXHI_-XXaEl9YvonJWp-A7-ZWEArZtKW8tCf8oDUzewdArbDgGXtNsmbbbQKmoAPT66kYYfHtCxssjK1EDvIhEX14fMsiWkgcVRvMWqDbNMal5-NWEAJ6R-J39CiUvealwyuxVgUzVcKjkHsKsJcM72K_keacLjnRNNjvH2qMTYl0MtMHqjGTIdXeDXpt0FrRhW7gt75WECxgZhu8s-3e3HyfPtDZbiGB5nZ6Ew99is4YzGSUNV6kdQpyxUScSLDb9NKkuoHRbSmQUVMVhxVw3dB7iR6hmJkWEAT0Cqcrw2WufvsOX1PqtkOeMVtDL2TMiTVi1yBYj41cbIqoVvErSAcNk41Znk8ndqcmD6ZZfR8fOX_bhtCSE3UogBYINy79kKRYKPmAHoHNXEECliRVtrBI0BehX7mdFRKDCh4AVgg4YIOZn1MHES1Z4Ij2hWZG3R4dEYBqg5fHTyDEvYhC3-EAAQFBw";

describe("P-256 Multikey & W3C Data Integrity ECDSA v1.0 (ecdsa-rdfc-2019 & ecdsa-sd-2023)", () => {
  it("encodes, decodes, and validates P-256 Multikey and BYOK PEM/JWK roundtrips", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const material = extractP256PublicMaterial(publicKey);

    expect(material.publicKeyMultibase.startsWith("zDn")).toBe(true);
    expect(material.publicKeyJwk.kty).toBe("EC");
    expect(material.publicKeyJwk.crv).toBe("P-256");
    expect(material.publicKeyJwk.x.length).toBeGreaterThan(20);
    expect(material.publicKeyJwk.y.length).toBeGreaterThan(20);

    const decoded33 = decodeP256PublicKeyMultibase(material.publicKeyMultibase);
    expect(decoded33.equals(material.compressedPublicKey)).toBe(true);
    expect(encodeP256PublicKeyMultibase(decoded33)).toBe(material.publicKeyMultibase);

    const bytes35 = encodeP256PublicKeyMulticodecBytes(publicKey);
    expect(bytes35.length).toBe(35);
    expect(bytes35[0]).toBe(0x80);
    expect(bytes35[1]).toBe(0x24);

    const restoredFromBytes = decodeP256PublicKeyMulticodecBytes(bytes35);
    const restoredFromMb = p256PublicKeyObjectFromMultibase(material.publicKeyMultibase);
    const restoredFromJwk = p256PublicKeyObjectFromJwk(material.publicKeyJwk);
    expect(extractP256PublicMaterial(restoredFromBytes).fingerprint).toBe(material.fingerprint);
    expect(extractP256PublicMaterial(restoredFromMb).fingerprint).toBe(material.fingerprint);
    expect(extractP256PublicMaterial(restoredFromJwk).fingerprint).toBe(material.fingerprint);

    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const parsedPem = parseP256PrivateKeyFromPem(pem);
    expect(extractP256PublicMaterial(parsedPem.publicKey).fingerprint).toBe(material.fingerprint);

    const privJwk = privateKey.export({ format: "jwk" }) as Record<string, unknown>;
    const parsedJwk = parseP256PrivateKeyFromJwk(privJwk);
    expect(extractP256PublicMaterial(parsedJwk.publicKey).fingerprint).toBe(material.fingerprint);

    // Reject non-P-256 curve (P-384)
    const p384 = generateKeyPairSync("ec", { namedCurve: "secp384r1" });
    const p384Pem = p384.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    expect(() => parseP256PrivateKeyFromPem(p384Pem)).toThrow(/P-256/i);
  });

  it("verifies official W3C Data Integrity ECDSA v1.0 Appendix A.1 (ecdsa-rdfc-2019 P-256) test vector offline", async () => {
    const result = await verifyDocumentEcdsaRdfc2019({
      payload: W3C_A1_SIGNED_CREDENTIAL,
      documentLoader: W3C_TEST_VECTOR_DOCUMENT_LOADER,
      resolveVerificationMethod: async (vmId) => ({
        id: vmId,
        controller: "https://vc.example/issuers/5678",
        publicKeyMultibase: W3C_A1_PUBLIC_KEY_MULTIBASE,
      }),
    });

    expect(result.signatureValid).toBe(true);
    expect(result.cryptosuite).toBe("ecdsa-rdfc-2019");

    // Tampering invalidates signature
    const tampered = structuredClone(W3C_A1_SIGNED_CREDENTIAL);
    tampered.name = "Tampered Alumni Credential";
    const tamperedResult = await verifyDocumentEcdsaRdfc2019({
      payload: tampered,
      documentLoader: W3C_TEST_VECTOR_DOCUMENT_LOADER,
      resolveVerificationMethod: async (vmId) => ({
        id: vmId,
        controller: "https://vc.example/issuers/5678",
        publicKeyMultibase: W3C_A1_PUBLIC_KEY_MULTIBASE,
      }),
    });
    expect(tamperedResult.signatureValid).toBe(false);
  });

  it("verifies and derives official W3C Data Integrity ECDSA v1.0 Appendix A.7 (ecdsa-sd-2023) test vector byte-for-byte offline", async () => {
    expect(isEcdsaSd2023BaseProof(W3C_A7_BASE_SIGNED_CREDENTIAL)).toBe(true);
    expect(isEcdsaSd2023DerivedProof(W3C_A7_BASE_SIGNED_CREDENTIAL)).toBe(false);

    const resolveA7Vm = async (vmId: string) => ({
      id: vmId,
      controller: "did:key:zDnaegE6RR3atJtHKwTRTWHsJ3kNHqFwv7n9YjTgmU7TyfU76",
      publicKeyMultibase: W3C_A1_PUBLIC_KEY_MULTIBASE,
    });

    // 1. Verify official W3C A.7 base proof (0xd9 0x5d 0x00)
    const baseVerification = await verifyDocumentEcdsaSd2023({
      payload: W3C_A7_BASE_SIGNED_CREDENTIAL,
      documentLoader: W3C_TEST_VECTOR_DOCUMENT_LOADER,
      resolveVerificationMethod: resolveA7Vm,
    });
    expect(baseVerification.signatureValid).toBe(true);
    expect(baseVerification.selectiveDisclosure).toEqual({
      isBaseProof: true,
      isDerivedProof: false,
      mandatoryPointersCount: 1,
      revealedStatementCount: 24,
    });

    // 2. Derive proof using W3C A.7 selectivePointers and compare proofValue byte-for-byte!
    const derived = await deriveDocumentEcdsaSd2023({
      baseDocument: W3C_A7_BASE_SIGNED_CREDENTIAL,
      selectivePointers: ["/validFrom", "/validUntil", "/credentialSubject/birthCountry"],
      documentLoader: W3C_TEST_VECTOR_DOCUMENT_LOADER,
    });

    expect(isEcdsaSd2023DerivedProof(derived.derivedDocument)).toBe(true);
    expect(isEcdsaSd2023BaseProof(derived.derivedDocument)).toBe(false);

    const derivedProof = derived.derivedDocument.proof as Record<string, unknown>;
    expect(derivedProof.proofValue).toBe(W3C_A7_EXPECTED_DERIVED_PROOF_VALUE);

    // Ensure redacted fields are absent from derived document
    const subject = derived.derivedDocument.credentialSubject as Record<string, unknown>;
    expect(subject.birthCountry).toBe("Bahamas");
    expect(subject.givenName).toBeUndefined();
    expect(subject.familyName).toBeUndefined();

    // 3. Verify derived proof (0xd9 0x5d 0x01)
    const derivedVerification = await verifyDocumentEcdsaSd2023({
      payload: derived.derivedDocument,
      documentLoader: W3C_TEST_VECTOR_DOCUMENT_LOADER,
      resolveVerificationMethod: resolveA7Vm,
    });
    expect(derivedVerification.signatureValid).toBe(true);
    expect(derivedVerification.selectiveDisclosure).toEqual({
      isBaseProof: false,
      isDerivedProof: true,
      revealedStatementCount: 10,
    });

    // 4. Tampering revealed claim fails derived proof verification
    const tamperedDerived = structuredClone(derived.derivedDocument);
    (tamperedDerived.credentialSubject as Record<string, unknown>).birthCountry = "Canada";
    const tamperedVerification = await verifyDocumentEcdsaSd2023({
      payload: tamperedDerived,
      documentLoader: W3C_TEST_VECTOR_DOCUMENT_LOADER,
      resolveVerificationMethod: resolveA7Vm,
    });
    expect(tamperedVerification.signatureValid).toBe(false);
  });

  it("signs, derives (mandatory-only & selective), and verifies an OB 3.0 credential with ecdsa-sd-2023", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const material = extractP256PublicMaterial(publicKey);
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const issuerDid = "did:web:issuer.example.com";
    const vmId = `${issuerDid}#p256-key-1`;

    const obv3Doc: Record<string, unknown> = {
      "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL],
      id: "https://issuer.example.com/credentials/cred-sd-1",
      type: ["VerifiableCredential", "OpenBadgeCredential"],
      name: "Cloud Security Architect",
      issuer: {
        id: issuerDid,
        type: ["Profile"],
        name: "Example Academy",
      },
      validFrom: "2026-01-01T00:00:00.000Z",
      credentialStatus: {
        id: "https://issuer.example.com/status/list-1#42",
        type: "BitstringStatusListEntry",
        statusPurpose: "revocation",
        statusListIndex: "42",
        statusListCredential: "https://issuer.example.com/status/list-1",
      },
      credentialSchema: [
        {
          id: "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_achievementcredential_schema.json",
          type: "1EdTechJsonSchemaValidator2019",
        },
      ],
      credentialSubject: {
        type: ["AchievementSubject"],
        name: "Ada Lovelace",
        identifier: [
          {
            type: "IdentityObject",
            identityHash: "sha256$deadbeef",
            identityType: "emailAddress",
            hashed: true,
            salt: "somesalt",
          },
        ],
        achievement: {
          id: "https://issuer.example.com/achievements/ach-1",
          type: ["Achievement"],
          name: "Cloud Security Architect",
          description: "Passed hands-on architecture lab.",
          criteria: { narrative: "Complete architecture exam." },
        },
      },
      evidence: [
        {
          type: ["Evidence"],
          name: "Capstone Repo",
          narrative: "Verified live deployment.",
        },
      ],
    };

    const mandatoryPointers = resolveEffectiveMandatoryPointers({ document: obv3Doc });
    for (const corePtr of CORE_ECDSA_SD_MANDATORY_POINTERS) {
      expect(mandatoryPointers).toContain(corePtr);
    }

    const signed = await signDocumentEcdsaSd2023Base({
      document: obv3Doc,
      verificationMethodId: vmId,
      signer: createLocalPemCredentialSigner({
        keyId: "k-p256-1",
        issuerDid,
        verificationMethodId: vmId,
        algorithm: "P-256",
        publicKeyMultibase: material.publicKeyMultibase,
        privateKeyPkcs8Pem: pem,
      }),
      mandatoryPointers,
    });

    expect(isEcdsaSd2023BaseProof(signed.signedDocument)).toBe(true);
    const disclosable = listDisclosablePointers(signed.signedDocument);
    expect(disclosable).toContain("/credentialSubject/name");
    expect(disclosable).toContain("/evidence");

    // Mandatory-only derived public artifact (zero hmacKey, redacted recipient name & evidence)
    const publicDerived = await deriveDocumentEcdsaSd2023({
      baseDocument: signed.signedDocument,
      selectivePointers: [],
    });
    expect(isEcdsaSd2023DerivedProof(publicDerived.derivedDocument)).toBe(true);
    const pubSubject = publicDerived.derivedDocument.credentialSubject as Record<string, unknown>;
    expect(pubSubject.name).toBeUndefined();
    expect(publicDerived.derivedDocument.evidence).toBeUndefined();

    // Holder selective disclosure revealing only /credentialSubject/name
    const holderDerived = await deriveDocumentEcdsaSd2023({
      baseDocument: signed.signedDocument,
      selectivePointers: ["/credentialSubject/name"],
    });
    const holderSubject = holderDerived.derivedDocument.credentialSubject as Record<
      string,
      unknown
    >;
    expect(holderSubject.name).toBe("Ada Lovelace");
    expect(holderDerived.derivedDocument.evidence).toBeUndefined();

    const resolveVm = async (id: string) => ({
      id,
      controller: issuerDid,
      publicKeyMultibase: material.publicKeyMultibase,
    });

    const pubVerify = await verifyDocumentEcdsaSd2023({
      payload: publicDerived.derivedDocument,
      resolveVerificationMethod: resolveVm,
    });
    expect(pubVerify.signatureValid).toBe(true);
    expect(pubVerify.selectiveDisclosure?.isDerivedProof).toBe(true);

    const holderVerify = await verifyDocumentEcdsaSd2023({
      payload: holderDerived.derivedDocument,
      resolveVerificationMethod: resolveVm,
    });
    expect(holderVerify.signatureValid).toBe(true);
    expect(holderVerify.selectiveDisclosure?.isDerivedProof).toBe(true);
    expect(holderVerify.selectiveDisclosure!.revealedStatementCount).toBeGreaterThan(
      pubVerify.selectiveDisclosure!.revealedStatementCount!,
    );
  });

  it("enforces selectPaths prototype-pollution guardrails and CBOR tag rejection", () => {
    const doc = { "@context": [], id: "urn:1", credentialSubject: { name: "Alice" } };

    for (const forbidden of [
      "/__proto__/polluted",
      "/constructor/prototype",
      "/prototype/x",
      "/proof/proofValue",
      "/@context",
      "invalid-no-leading-slash",
      "/credentialSubject/doesNotExist",
    ]) {
      expect(() => selectPaths(doc, [forbidden])).toThrow(SelectiveDisclosurePointerError);
    }

    // CBOR tag rejection (major type 6 inside base/derived tuple)
    const taggedBody = cborEncode([
      new Tagged(24, new Uint8Array(64)),
      new Uint8Array(35),
      new Uint8Array(32),
      [],
      [],
    ]);
    const taggedBaseProofValue = `u${Buffer.concat([
      Buffer.from(ECDSA_SD_BASE_PROOF_HEADER),
      Buffer.from(taggedBody),
    ]).toString("base64url")}`;
    expect(() => decodeEcdsaSdProofValue(taggedBaseProofValue)).toThrow(/tag not supported/i);

    // Oversized proof (> 64 KB) rejected cleanly
    const oversized = `u${Buffer.concat([
      Buffer.from(ECDSA_SD_DERIVED_PROOF_HEADER),
      Buffer.alloc(65 * 1024, 1),
    ]).toString("base64url")}`;
    expect(() => decodeEcdsaSdProofValue(oversized)).toThrow(/exceeds maximum/i);
  });

  it("preserves RDF string literals containing blank-node/skolem markers and supports single-element compacted array pointers", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const material = extractP256PublicMaterial(publicKey);
    const issuerDid = "did:web:issuer.example.com";
    const vmId = `${issuerDid}#p256-edge-1`;

    const trickyDoc: Record<string, unknown> = {
      "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL],
      id: "https://issuer.example.com/credentials/cred-sd-edge-1",
      type: ["VerifiableCredential", "OpenBadgeCredential"],
      name: 'Edge "Case" _:c14n0 <urn:bnid:_:b0> \\',
      issuer: {
        id: issuerDid,
        type: ["Profile"],
        name: "Issuer _:c14n1 \\\\ Lab",
      },
      validFrom: "2026-06-01T00:00:00.000Z",
      credentialSubject: {
        type: ["AchievementSubject"],
        name: "Alice _:c14n0 <urn:bnid:_:b0> Smith",
        achievement: {
          id: "https://issuer.example.com/achievements/ach-edge-1",
          type: ["Achievement"],
          name: "RDF Edge Lab",
          description: 'Quoted "_:c14n0" and <urn:bnid:_:b1> literal test.',
          criteria: { narrative: "Pass literal preservation check." },
        },
      },
      evidence: [
        {
          id: "https://evidence.example.com/ev-1",
          type: ["Evidence"],
          name: "Single Evidence Item",
          narrative: "Compacted singleton array test.",
        },
      ],
    };

    const mandatoryPointers = resolveEffectiveMandatoryPointers({ document: trickyDoc });
    const signed = await signDocumentEcdsaSd2023Base({
      document: trickyDoc,
      verificationMethodId: vmId,
      signer: createLocalPemCredentialSigner({
        keyId: "k-p256-edge-1",
        issuerDid,
        verificationMethodId: vmId,
        algorithm: "P-256",
        publicKeyMultibase: material.publicKeyMultibase,
        privateKeyPkcs8Pem: pem,
      }),
      mandatoryPointers,
    });

    const resolveVm = async (id: string) => ({
      id,
      controller: issuerDid,
      publicKeyMultibase: material.publicKeyMultibase,
    });

    // 1. Derive revealing subject name containing _:c14n0 & <urn:bnid:_:b0> and single-element /evidence/0
    const derivedFullEvidence = await deriveDocumentEcdsaSd2023({
      baseDocument: signed.signedDocument,
      selectivePointers: ["/credentialSubject/name", "/evidence/0"],
    });
    expect(
      (derivedFullEvidence.derivedDocument.credentialSubject as Record<string, unknown>).name,
    ).toBe("Alice _:c14n0 <urn:bnid:_:b0> Smith");
    expect(derivedFullEvidence.derivedDocument.evidence).toBeDefined();

    const verifyFull = await verifyDocumentEcdsaSd2023({
      payload: derivedFullEvidence.derivedDocument,
      resolveVerificationMethod: resolveVm,
    });
    expect(verifyFull.signatureValid).toBe(true);

    // 2. Derive revealing nested /evidence/0/name on compacted singleton array
    const derivedEvidenceName = await deriveDocumentEcdsaSd2023({
      baseDocument: signed.signedDocument,
      selectivePointers: ["/evidence/0/name"],
    });
    const verifyNested = await verifyDocumentEcdsaSd2023({
      payload: derivedEvidenceName.derivedDocument,
      resolveVerificationMethod: resolveVm,
    });
    expect(verifyNested.signatureValid).toBe(true);
  });
});
