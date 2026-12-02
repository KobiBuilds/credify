import { BadRequestException, Inject, Injectable, Optional } from "@nestjs/common";
import type { VerificationResultDto, VerificationStatusKey } from "@credify/helpers";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import {
  BAKED_CREDENTIAL_EXTRACTOR_PORT,
  type BakedCredentialExtractorPort,
} from "../../providers/credentials/baked-credential-extractor.port.js";
import { CredentialStandardManager } from "../../providers/credentials/credential-standard.manager.js";
import type { ResolvedVerificationMethod } from "../../providers/credentials/credential-standard-provider.interface.js";
import {
  extractIssuerDid,
  verifyDocumentDataIntegrityEddsa,
} from "../../providers/credentials/data-integrity-eddsa.util.js";
import { getBitstringBit } from "../credentials/bitstring.util.js";
import { StatusListService } from "../credentials/status-list.service.js";
import { DidService, type DidDocument } from "../keys/did.service.js";
import { MetricsService } from "../../observability/metrics.service.js";
import { SsrfSafeHttpClient } from "./ssrf-safe-http.client.js";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function didWebToDocumentUrl(didUri: string, allowHttp = false): string {
  if (!didUri.startsWith("did:web:")) {
    throw new Error(`Unsupported DID method in "${didUri}"; only did:web is supported.`);
  }
  const remainder = didUri.slice("did:web:".length);
  const parts = remainder.split(":").filter((p) => p.length > 0);
  if (parts.length === 0) {
    throw new Error(`Malformed did:web identifier "${didUri}".`);
  }

  const hostAuthority = decodeURIComponent(parts[0]);
  const scheme =
    allowHttp && (hostAuthority.startsWith("localhost") || hostAuthority.startsWith("127.0.0.1"))
      ? "http"
      : "https";

  if (parts.length === 1) {
    return `${scheme}://${hostAuthority}/.well-known/did.json`;
  }

  const path = parts
    .slice(1)
    .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
    .join("/");
  return `${scheme}://${hostAuthority}/${path}/did.json`;
}

@Injectable()
export class VerifierService {
  constructor(
    private readonly credentialStandardManager: CredentialStandardManager,
    private readonly didService: DidService,
    private readonly statusListService: StatusListService,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    private readonly ssrfSafeHttpClient: SsrfSafeHttpClient,
    @Optional()
    @Inject(BAKED_CREDENTIAL_EXTRACTOR_PORT)
    private readonly bakedExtractor?: BakedCredentialExtractorPort,
    @Optional()
    private readonly metricsService?: MetricsService,
  ) {}

  async verifyBakedFile(buffer: Buffer, contentType?: string): Promise<VerificationResultDto> {
    if (!this.bakedExtractor) {
      throw new BadRequestException("Baked file verification is not enabled on this server.");
    }
    const extracted = await this.bakedExtractor.extractFromBuffer(buffer, contentType);
    const result = await this.verifyJsonCredential(extracted.payload);
    return {
      ...result,
      checks: [
        {
          name: "baked_extraction",
          passed: true,
          detail: `Extracted Open Badges credential payload from ${extracted.format.toUpperCase()} artifact.`,
        },
        ...result.checks,
      ],
    };
  }

  async verifyJsonCredential(payload: Record<string, unknown>): Promise<VerificationResultDto> {
    const result = await this.runVerifyJsonCredential(payload);
    this.metricsService?.recordCredentialVerification(result.status);
    return result;
  }

  private async runVerifyJsonCredential(
    payload: Record<string, unknown>,
  ): Promise<VerificationResultDto> {
    const checks: Array<{ name: string; passed: boolean; detail: string }> = [];

    const subject = asRecord(payload.credentialSubject);
    const achievement = asRecord(subject?.achievement);
    const subjectName = asString(subject?.name);
    const achievementName = asString(achievement?.name) ?? asString(payload.name);
    const issuedAt = asString(payload.validFrom) ?? asString(payload.issuanceDate);
    const expiresAt = asString(payload.validUntil) ?? asString(payload.expirationDate);
    const issuerDid = extractIssuerDid(payload);

    // Step 1: Structure & Standard Detection
    const provider = this.credentialStandardManager.detectProvider(payload);
    if (!provider) {
      checks.push({
        name: "standard_detection",
        passed: false,
        detail: "Payload does not match any supported credential standard.",
      });
      return {
        valid: false,
        status: "MALFORMED",
        standardType: null,
        issuerDid,
        subjectName,
        achievementName,
        issuedAt,
        expiresAt,
        revokedAt: null,
        revocationReason: null,
        checks,
      };
    }

    checks.push({
      name: "standard_detection",
      passed: true,
      detail: `Detected ${provider.displayName} (${provider.id}).`,
    });

    // Step 2 & 3: DID Resolution + Cryptographic Proof Verification
    let issuerResolveError: string | null = null;
    const resolveVm = async (
      verificationMethodId: string,
    ): Promise<ResolvedVerificationMethod | null> => {
      const hashIdx = verificationMethodId.indexOf("#");
      const didUri = hashIdx > 0 ? verificationMethodId.slice(0, hashIdx) : verificationMethodId;
      try {
        const didDoc = await this.resolveDidDocument(didUri);
        if (!didDoc) {
          issuerResolveError = `Unable to resolve DID document for "${didUri}".`;
          return null;
        }
        const methods = Array.isArray(didDoc.verificationMethod) ? didDoc.verificationMethod : [];
        const matched = methods.find((entry) => {
          const rec = asRecord(entry);
          return (
            rec &&
            (rec.id === verificationMethodId ||
              rec.id === `#${verificationMethodId.slice(hashIdx + 1)}`)
          );
        });
        const vmRec = asRecord(matched);
        if (!vmRec) {
          return null;
        }

        const assertionList = Array.isArray(didDoc.assertionMethod) ? didDoc.assertionMethod : [];
        const listedInAssertion = assertionList.some((entry) => {
          if (typeof entry === "string") {
            return (
              entry === verificationMethodId ||
              entry === `#${verificationMethodId.slice(hashIdx + 1)}`
            );
          }
          const rec = asRecord(entry);
          return rec?.id === verificationMethodId;
        });

        const isRevoked = Boolean(vmRec.revoked) || !listedInAssertion;
        return {
          id: asString(vmRec.id) ?? verificationMethodId,
          controller: asString(vmRec.controller) ?? didUri,
          ...(asString(vmRec.publicKeyMultibase)
            ? { publicKeyMultibase: asString(vmRec.publicKeyMultibase)! }
            : {}),
          ...(asRecord(vmRec.publicKeyJwk) ? { publicKeyJwk: asRecord(vmRec.publicKeyJwk)! } : {}),
          revoked: isRevoked,
        };
      } catch (err) {
        issuerResolveError =
          err instanceof Error ? err.message : `Failed to resolve DID "${didUri}".`;
        return null;
      }
    };

    const proofResult = await provider.verifyProof({
      payload,
      resolveVerificationMethod: resolveVm,
    });
    checks.push(...proofResult.checks);

    if (!proofResult.signatureValid) {
      const status: VerificationStatusKey = issuerResolveError
        ? "UNTRUSTED_ISSUER"
        : "INVALID_SIGNATURE";
      if (issuerResolveError) {
        checks.push({
          name: "did_resolution",
          passed: false,
          detail: issuerResolveError,
        });
      }
      return {
        valid: false,
        status,
        standardType: provider.id,
        issuerDid: proofResult.issuerDid ?? issuerDid,
        subjectName,
        achievementName,
        issuedAt,
        expiresAt,
        revokedAt: null,
        revocationReason: null,
        checks,
      };
    }

    // Step 4: Bitstring Status List Revocation Check
    let isRevoked = false;
    let revokedAt: string | null = null;
    let revocationReason: string | null = null;

    const rawStatus = payload.credentialStatus;
    const statusEntries = Array.isArray(rawStatus) ? rawStatus : rawStatus ? [rawStatus] : [];
    const bitstringEntry = statusEntries
      .map((entry) => asRecord(entry))
      .find(
        (entry) =>
          entry &&
          entry.type === "BitstringStatusListEntry" &&
          entry.statusPurpose === "revocation",
      );

    if (bitstringEntry) {
      const statusListUrl = asString(bitstringEntry.statusListCredential);
      const rawIndex = asString(bitstringEntry.statusListIndex);
      const statusIndex = rawIndex !== null ? Number.parseInt(rawIndex, 10) : Number.NaN;

      if (!statusListUrl || !Number.isInteger(statusIndex) || statusIndex < 0) {
        checks.push({
          name: "revocation_status",
          passed: false,
          detail: "Malformed BitstringStatusListEntry in credentialStatus.",
        });
        return {
          valid: false,
          status: "MALFORMED",
          standardType: provider.id,
          issuerDid: proofResult.issuerDid ?? issuerDid,
          subjectName,
          achievementName,
          issuedAt,
          expiresAt,
          revokedAt: null,
          revocationReason: null,
          checks,
        };
      }

      try {
        const { listDocument, localStatusListId } =
          await this.resolveStatusListDocument(statusListUrl);

        const listProof = await verifyDocumentDataIntegrityEddsa({
          payload: listDocument,
          resolveVerificationMethod: resolveVm,
        });
        if (!listProof.signatureValid) {
          checks.push({
            name: "status_list_signature",
            passed: false,
            detail: "BitstringStatusListCredential cryptographic signature failed verification.",
          });
          return {
            valid: false,
            status: "UNTRUSTED_ISSUER",
            standardType: provider.id,
            issuerDid: proofResult.issuerDid ?? issuerDid,
            subjectName,
            achievementName,
            issuedAt,
            expiresAt,
            revokedAt: null,
            revocationReason: null,
            checks,
          };
        }

        const listSubject = asRecord(listDocument.credentialSubject);
        const encodedList = asString(listSubject?.encodedList);
        if (!encodedList) {
          throw new Error(
            "BitstringStatusListCredential is missing credentialSubject.encodedList.",
          );
        }

        const bitValue = getBitstringBit(encodedList, statusIndex);
        if (bitValue) {
          isRevoked = true;
          if (localStatusListId) {
            const localCred = await this.issuedCredentialRepository.findPublicByStatusListEntry(
              localStatusListId,
              statusIndex,
            );
            if (localCred) {
              revokedAt = localCred.revokedAt ? localCred.revokedAt.toISOString() : null;
              revocationReason = localCred.revocationReason;
            }
          }
          checks.push({
            name: "revocation_status",
            passed: false,
            detail: revocationReason
              ? `Credential is REVOKED at Bitstring index ${statusIndex}: ${revocationReason}`
              : `Credential is REVOKED at Bitstring index ${statusIndex}.`,
          });
        } else {
          checks.push({
            name: "revocation_status",
            passed: true,
            detail: `Bitstring index ${statusIndex} is active (bit=0).`,
          });
        }
      } catch (err) {
        checks.push({
          name: "revocation_status",
          passed: false,
          detail:
            err instanceof Error
              ? err.message
              : "Unable to resolve or verify BitstringStatusListCredential.",
        });
        return {
          valid: false,
          status: "UNTRUSTED_ISSUER",
          standardType: provider.id,
          issuerDid: proofResult.issuerDid ?? issuerDid,
          subjectName,
          achievementName,
          issuedAt,
          expiresAt,
          revokedAt: null,
          revocationReason: null,
          checks,
        };
      }
    } else {
      checks.push({
        name: "revocation_status",
        passed: true,
        detail: "No credentialStatus revocation entry present.",
      });
    }

    if (isRevoked) {
      return {
        valid: false,
        status: "REVOKED",
        standardType: provider.id,
        issuerDid: proofResult.issuerDid ?? issuerDid,
        subjectName,
        achievementName,
        issuedAt,
        expiresAt,
        revokedAt,
        revocationReason,
        checks,
      };
    }

    // Step 5: Validity Window Check
    if (proofResult.expired) {
      checks.push({
        name: "validity_window",
        passed: false,
        detail: `Credential expired at ${expiresAt ?? "unknown time"}.`,
      });
      return {
        valid: false,
        status: "EXPIRED",
        standardType: provider.id,
        issuerDid: proofResult.issuerDid ?? issuerDid,
        subjectName,
        achievementName,
        issuedAt,
        expiresAt,
        revokedAt: null,
        revocationReason: null,
        checks,
      };
    }

    checks.push({
      name: "validity_window",
      passed: true,
      detail: expiresAt
        ? `Credential is valid until ${expiresAt}.`
        : "Credential has no expiration.",
    });

    return {
      valid: true,
      status: "VALID",
      standardType: provider.id,
      issuerDid: proofResult.issuerDid ?? issuerDid,
      subjectName,
      achievementName,
      issuedAt,
      expiresAt,
      revokedAt: null,
      revocationReason: null,
      checks,
    };
  }

  private async resolveDidDocument(
    didUri: string,
  ): Promise<DidDocument | Record<string, unknown> | null> {
    // Try local in-process resolution first (zero self-HTTP loopback!)
    const localDoc = await this.didService.resolveLocalDidDocumentByDidUri(didUri);
    if (localDoc) {
      return localDoc;
    }

    const allowHttp = this.didService.isHttpDidWebAllowed();
    const docUrl = didWebToDocumentUrl(didUri, allowHttp);
    return this.ssrfSafeHttpClient.fetchJson(docUrl, {
      allowHttp,
      allowPrivateIp: false,
    });
  }

  private async resolveStatusListDocument(
    statusListUrl: string,
  ): Promise<{ listDocument: Record<string, unknown>; localStatusListId: string | null }> {
    const parsed = new URL(statusListUrl);
    const configuredOrigin = this.didService.getConfiguredBaseOrigin();
    const match = parsed.pathname.match(/^\/orgs\/([^/]+)\/status-lists\/([^/]+)$/);

    if (match) {
      const slug = decodeURIComponent(match[1]);
      const listId = decodeURIComponent(match[2]);
      const isLocalOrigin =
        parsed.origin.toLowerCase() === configuredOrigin.toLowerCase() ||
        (this.didService.isHttpDidWebAllowed() &&
          (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1"));

      if (isLocalOrigin) {
        const localDoc = await this.statusListService.getSignedStatusListCredential(slug, listId);
        return { listDocument: localDoc, localStatusListId: listId };
      }
    }

    const allowHttp = this.didService.isHttpDidWebAllowed();
    const remoteDoc = await this.ssrfSafeHttpClient.fetchJson(statusListUrl, {
      allowHttp,
      allowPrivateIp: false,
    });
    return { listDocument: remoteDoc, localStatusListId: null };
  }
}
