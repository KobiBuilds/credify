import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { normalizeEmail } from "../../domains/auth/auth.crypto.js";
import type {
  CredentialSignRequest,
  CredentialStandardProvider,
  CredentialVerificationInput,
  CredentialVerificationOutput,
  SignedCredentialEnvelope,
} from "./credential-standard-provider.interface.js";
import {
  signDocumentEddsaRdfc2022,
  verifyDocumentDataIntegrityEddsa,
} from "./data-integrity-eddsa.util.js";
import { OBV3_CONTEXT_3_0_3_URL, W3C_VC_V2_CONTEXT_URL } from "./offline-context-loader.js";

function computeSaltedEmailHash(email: string, salt: string): string {
  const normalized = normalizeEmail(email);
  const digest = createHash("sha256").update(`${normalized}${salt}`).digest("hex");
  return `sha256$${digest}`;
}

@Injectable()
export class OpenBadgesV3Provider implements CredentialStandardProvider {
  readonly id = "OBV3" as const;
  readonly displayName = "1EdTech Open Badges 3.0";

  supportsPayload(payload: Record<string, unknown>): boolean {
    const types = Array.isArray(payload.type)
      ? payload.type.map((t) => String(t))
      : typeof payload.type === "string"
        ? [payload.type]
        : [];
    const contexts = Array.isArray(payload["@context"])
      ? payload["@context"].map((c) => String(c))
      : typeof payload["@context"] === "string"
        ? [payload["@context"]]
        : [];

    return (
      types.includes("OpenBadgeCredential") ||
      (types.includes("VerifiableCredential") &&
        contexts.some((ctx) => ctx.includes("purl.imsglobal.org/spec/ob/v3p0")))
    );
  }

  async sign(request: CredentialSignRequest): Promise<SignedCredentialEnvelope> {
    const identitySalt =
      request.subject.identitySalt && request.subject.identitySalt.trim().length > 0
        ? request.subject.identitySalt.trim()
        : randomBytes(16).toString("hex");
    const recipientIdentityHash = computeSaltedEmailHash(
      request.subject.recipientEmail,
      identitySalt,
    );

    const issuerProfile: Record<string, unknown> = {
      id: request.issuer.did,
      type: ["Profile"],
      name: request.issuer.name,
    };
    if (request.issuer.url) {
      issuerProfile.url = request.issuer.url;
    }
    if (request.issuer.imageUrl) {
      issuerProfile.image = {
        id: request.issuer.imageUrl,
        type: "Image",
      };
    }
    if (request.issuer.email) {
      issuerProfile.email = request.issuer.email;
    }

    const achievement: Record<string, unknown> = {
      id: `urn:uuid:${randomUUID()}`,
      type: ["Achievement"],
      name: request.subject.achievementName,
      description: request.subject.achievementDescription,
      criteria: {
        narrative:
          request.subject.achievementCriteriaNarrative?.trim() ||
          request.subject.achievementDescription,
      },
    };
    if (request.subject.achievementImageUrl) {
      achievement.image = {
        id: request.subject.achievementImageUrl,
        type: "Image",
      };
    }

    const credentialSubject: Record<string, unknown> = {
      type: ["AchievementSubject"],
      name: request.subject.recipientName,
      identifier: [
        {
          type: "IdentityObject",
          identityHash: recipientIdentityHash,
          identityType: "emailAddress",
          hashed: true,
          salt: identitySalt,
        },
      ],
      achievement,
    };
    if (request.subject.id) {
      credentialSubject.id = request.subject.id;
    }

    const document: Record<string, unknown> = {
      "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL],
      id: request.credentialUri,
      type: ["VerifiableCredential", "OpenBadgeCredential"],
      name: request.subject.achievementName,
      issuer: issuerProfile,
      validFrom: request.subject.issuedAt.toISOString(),
      credentialSubject,
    };

    if (request.subject.expiresAt) {
      document.validUntil = request.subject.expiresAt.toISOString();
    }

    if (request.subject.statusListEntry) {
      document.credentialStatus = {
        id: request.subject.statusListEntry.id,
        type: "BitstringStatusListEntry",
        statusPurpose: request.subject.statusListEntry.statusPurpose,
        statusListIndex: request.subject.statusListEntry.statusListIndex,
        statusListCredential: request.subject.statusListEntry.statusListCredential,
      };
    }

    if (request.subject.evidence && request.subject.evidence.length > 0) {
      document.evidence = request.subject.evidence.map((item) => ({
        type: ["Evidence"],
        ...(item.id ? { id: item.id } : {}),
        ...(item.name ? { name: item.name } : {}),
        ...(item.narrative ? { narrative: item.narrative } : {}),
      }));
    }

    const { signedDocument, proof } = await signDocumentEddsaRdfc2022({
      document,
      verificationMethodId: request.signingKey.verificationMethodId,
      privateKeyPkcs8Pem: request.signingKey.privateKeyPkcs8Pem,
    });

    return {
      standardType: this.id,
      signedPayloadJson: signedDocument,
      proofSummaryJson: {
        type: proof.type,
        cryptosuite: proof.cryptosuite,
        verificationMethod: proof.verificationMethod,
        created: proof.created,
        proofPurpose: proof.proofPurpose,
        issuerDid: request.issuer.did,
      },
      identitySalt,
      recipientIdentityHash,
    };
  }

  async verifyProof(input: CredentialVerificationInput): Promise<CredentialVerificationOutput> {
    const result = await verifyDocumentDataIntegrityEddsa({
      payload: input.payload,
      resolveVerificationMethod: input.resolveVerificationMethod,
    });

    let expired = false;
    if (typeof input.payload.validUntil === "string") {
      const parsedUntil = Date.parse(input.payload.validUntil);
      if (Number.isFinite(parsedUntil) && parsedUntil <= Date.now()) {
        expired = true;
      }
    }

    return {
      standardType: this.id,
      signatureValid: result.signatureValid,
      cryptosuite: result.cryptosuite,
      issuerDid: result.issuerDid,
      verificationMethodId: result.verificationMethodId,
      expired,
      checks: result.checks,
    };
  }
}
