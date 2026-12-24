import { generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  generatePrefixedId,
  type Ed25519PublicJwk,
  type OrganizationDidSummaryDto,
  type P256PublicJwk,
  type PublicOrganizationKeyDto,
  type SigningKeyAlgorithm,
} from "@credify/helpers";
import type { Prisma } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import {
  OrganizationKeyRepository,
  type OrganizationKeyPublicRecord,
} from "../../database/repositories/organization-key.repository.js";
import { EncryptionService } from "../../providers/encryption/encryption.service.js";
import {
  extractEd25519PublicMaterial,
  parseEd25519PrivateKeyFromJwk,
  parseEd25519PrivateKeyFromPem,
} from "../../providers/credentials/ed25519-multikey.util.js";
import {
  extractP256PublicMaterial,
  parseP256PrivateKeyFromJwk,
  parseP256PrivateKeyFromPem,
} from "../../providers/credentials/p256-multikey.util.js";
import type { SigningKeyMaterial } from "../../providers/credentials/credential-standard-provider.interface.js";
import type { ImportByokKeyDto } from "../../dtos/keys/import-byok-key.dto.js";
import { BillingService } from "../billing/billing.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { DidService } from "./did.service.js";
import { DOMAIN_RESOLVER_PORT, type DomainResolverPort } from "./domain-resolver.port.js";
import { KEY_LIFECYCLE_PORT, type KeyLifecyclePort } from "./key-lifecycle.port.js";

function buildKeyAad(organizationId: string, keyId: string): string {
  return `org:${organizationId}:signing-key:${keyId}`;
}

function generateDefaultKeyFragment(algorithm: SigningKeyAlgorithm = "Ed25519"): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  const suffix = randomBytes(3).toString("hex");
  const prefix = algorithm === "P-256" ? "p256" : "key";
  return `${prefix}-${y}${m}${d}-${suffix}`;
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

function toPublicKeyDto(
  row: OrganizationKeyPublicRecord,
  didUri: string,
): PublicOrganizationKeyDto {
  const jwk = row.publicKeyJwkJson as unknown as Record<string, unknown>;
  const publicKeyJwk: Ed25519PublicJwk | P256PublicJwk =
    row.algorithm === "P-256"
      ? {
          kty: "EC",
          crv: "P-256",
          x: String(jwk.x ?? ""),
          y: String(jwk.y ?? ""),
        }
      : {
          kty: "OKP",
          crv: "Ed25519",
          x: String(jwk.x ?? ""),
        };

  return {
    id: row.id,
    organizationId: row.organizationId,
    keyFragment: row.keyFragment,
    algorithm: row.algorithm,
    origin: row.origin,
    status: row.status,
    publicKeyMultibase: row.publicKeyMultibase,
    publicKeyJwk,
    fingerprint: row.fingerprint,
    didUri,
    verificationMethodId: `${didUri}#${row.keyFragment}`,
    rotatedAt: row.rotatedAt ? row.rotatedAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    revocationReason: row.revocationReason,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class SigningKeyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly organizationKeyRepository: OrganizationKeyRepository,
    private readonly encryptionService: EncryptionService,
    private readonly didService: DidService,
    @Optional()
    @Inject(KEY_LIFECYCLE_PORT)
    private readonly keyLifecyclePort?: KeyLifecyclePort,
    @Optional()
    @Inject(DOMAIN_RESOLVER_PORT)
    private readonly domainResolver?: DomainResolverPort,
    @Optional()
    private readonly auditLogService?: AuditLogService,
    @Optional()
    private readonly billingService?: BillingService,
  ) {}

  /**
   * Side-effect-free read of an organization's DID URIs and signing keys.
   */
  async listOrganizationKeys(organizationId: string): Promise<OrganizationDidSummaryDto> {
    const org = await this.organizationRepository.findActiveById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const pathDidUri = this.didService.buildDidWebForHostAndPath(baseOrigin, ["orgs", org.id]);

    const primaryDomain =
      this.domainResolver &&
      typeof this.domainResolver.resolvePrimaryDomainByOrganizationId === "function"
        ? await this.domainResolver.resolvePrimaryDomainByOrganizationId(organizationId)
        : null;

    let rootDidUri: string;
    let activeDidUri: string;
    let rootDidDocumentUrl: string | null;

    if (primaryDomain) {
      rootDidUri = this.didService.buildDidWebFromAuthority(primaryDomain);
      activeDidUri = await this.didService.resolveActiveIssuerDid(organizationId);
      rootDidDocumentUrl = `https://${primaryDomain}/.well-known/did.json`;
    } else {
      rootDidUri = this.didService.buildDidWebForHostAndPath(baseOrigin);
      const useRoot = await this.didService.isRootDidActiveForOrganization(org);
      activeDidUri = useRoot ? rootDidUri : pathDidUri;
      rootDidDocumentUrl = useRoot ? `${baseOrigin}/.well-known/did.json` : null;
    }

    const keys = await this.organizationKeyRepository.listByOrganization(organizationId);
    return {
      organizationId: org.id,
      slug: org.slug,
      rootDidUri,
      pathDidUri,
      activeDidUri,
      pathDidDocumentUrl: `${baseOrigin}/orgs/${encodeURIComponent(org.id)}/did.json`,
      rootDidDocumentUrl,
      keys: keys.map((row) => toPublicKeyDto(row, activeDidUri)),
    };
  }

  async ensureOrganizationHasActiveKey(
    organizationId: string,
    tx?: Prisma.TransactionClient,
    algorithm: SigningKeyAlgorithm = "Ed25519",
  ): Promise<PublicOrganizationKeyDto> {
    const existing = await this.organizationKeyRepository.findActivePublicByOrg(
      organizationId,
      tx,
      algorithm,
    );
    const activeDidUri = await this.didService.resolveActiveIssuerDid(organizationId);

    if (existing) {
      return toPublicKeyDto(existing, activeDidUri);
    }

    try {
      const created = tx
        ? await this.generateAndInsertActiveKeyTx(tx, organizationId, undefined, algorithm)
        : await this.prisma.$transaction((innerTx) =>
            this.generateAndInsertActiveKeyTx(innerTx, organizationId, undefined, algorithm),
          );
      if (!tx) {
        await this.auditLogService?.recordBestEffort({
          organizationId,
          workspaceId: null,
          action: AUDIT_ACTIONS.ORG_KEY_GENERATED,
          resourceType: "organization_key",
          resourceId: created.id,
          metadata: {
            keyFragment: created.keyFragment,
            algorithm: created.algorithm,
            fingerprint: created.fingerprint,
          },
        });
      }
      return toPublicKeyDto(created, activeDidUri);
    } catch (err) {
      if (!tx && isUniqueConstraintError(err)) {
        const winner = await this.organizationKeyRepository.findActivePublicByOrg(
          organizationId,
          undefined,
          algorithm,
        );
        if (winner) {
          return toPublicKeyDto(winner, activeDidUri);
        }
      }
      throw err;
    }
  }

  async rotateKey(
    organizationId: string,
    keyFragment?: string,
    algorithm: SigningKeyAlgorithm = "Ed25519",
  ): Promise<PublicOrganizationKeyDto> {
    if (this.billingService) {
      await this.billingService.assertPlanLimit(organizationId, "signingKeys", 1);
    }
    const activeDidUri = await this.didService.resolveActiveIssuerDid(organizationId);
    const fragment = keyFragment?.trim() || generateDefaultKeyFragment(algorithm);

    const created = await this.prisma.$transaction(async (tx) => {
      const existingFragment = await this.organizationKeyRepository.findByFragmentInOrg(
        organizationId,
        fragment,
        tx,
      );
      if (existingFragment) {
        throw new ConflictException(
          `Signing key fragment "${fragment}" already exists in this organization.`,
        );
      }

      await this.organizationKeyRepository.retireActiveKeys(
        organizationId,
        new Date(),
        tx,
        algorithm,
      );
      const inserted = await this.generateAndInsertActiveKeyTx(
        tx,
        organizationId,
        fragment,
        algorithm,
      );

      // Gate KeyLifecyclePort strictly to Ed25519 so P-256 key rotation never touches StatusLists.
      if (algorithm === "Ed25519" && this.keyLifecyclePort) {
        await this.keyLifecyclePort.onSigningKeyChanged(tx, organizationId);
      }

      return inserted;
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.ORG_KEY_ROTATED,
      resourceType: "organization_key",
      resourceId: created.id,
      metadata: {
        keyFragment: created.keyFragment,
        algorithm: created.algorithm,
        fingerprint: created.fingerprint,
      },
    });

    return toPublicKeyDto(created, activeDidUri);
  }

  async importByokKey(
    organizationId: string,
    dto: ImportByokKeyDto,
  ): Promise<PublicOrganizationKeyDto> {
    if (this.billingService) {
      await this.billingService.assertPlanLimit(organizationId, "signingKeys", 1);
    }
    const algorithm: SigningKeyAlgorithm = dto.algorithm ?? "Ed25519";
    const activeDidUri = await this.didService.resolveActiveIssuerDid(organizationId);
    const activateImmediately = dto.activateImmediately !== false;
    const fragment = dto.keyFragment?.trim() || generateDefaultKeyFragment(algorithm);

    let parsed: {
      publicKey: KeyObject;
      pkcs8Pem: string;
    };

    try {
      if (dto.format === "jwk") {
        if (!dto.privateKeyJwk) {
          throw new Error('privateKeyJwk is required when format is "jwk".');
        }
        parsed =
          algorithm === "P-256"
            ? parseP256PrivateKeyFromJwk(dto.privateKeyJwk)
            : parseEd25519PrivateKeyFromJwk(dto.privateKeyJwk);
      } else {
        if (!dto.privateKeyPem || dto.privateKeyPem.trim().length === 0) {
          throw new Error('privateKeyPem is required when format is "pem".');
        }
        parsed =
          algorithm === "P-256"
            ? parseP256PrivateKeyFromPem(dto.privateKeyPem)
            : parseEd25519PrivateKeyFromPem(dto.privateKeyPem);
      }
    } catch (err) {
      throw new BadRequestException(
        err instanceof Error ? err.message : `Invalid ${algorithm} private key.`,
      );
    }

    const { publicKeyMultibase, publicKeyJwk, fingerprint } =
      algorithm === "P-256"
        ? extractP256PublicMaterial(parsed.publicKey)
        : extractEd25519PublicMaterial(parsed.publicKey);

    const keyId = generatePrefixedId("key");
    const aad = buildKeyAad(organizationId, keyId);
    const pemBuffer = Buffer.from(parsed.pkcs8Pem, "utf8");
    let encryptedPrivateKey: string;
    try {
      encryptedPrivateKey = await this.encryptionService.encrypt(pemBuffer.toString("utf8"), aad);
    } finally {
      pemBuffer.fill(0);
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const existingFragment = await this.organizationKeyRepository.findByFragmentInOrg(
        organizationId,
        fragment,
        tx,
      );
      if (existingFragment) {
        throw new ConflictException(
          `Signing key fragment "${fragment}" already exists in this organization.`,
        );
      }

      const existingFingerprint = await this.organizationKeyRepository.findByFingerprintInOrg(
        organizationId,
        fingerprint,
        tx,
      );
      if (existingFingerprint) {
        throw new ConflictException(
          `An identical ${algorithm} key (matching fingerprint) is already imported in this organization.`,
        );
      }

      if (activateImmediately) {
        await this.organizationKeyRepository.retireActiveKeys(
          organizationId,
          new Date(),
          tx,
          algorithm,
        );
      }

      const inserted = await this.organizationKeyRepository.create(
        {
          id: keyId,
          organizationId,
          keyFragment: fragment,
          algorithm,
          origin: "BYOK",
          status: activateImmediately ? "ACTIVE" : "RETIRED",
          publicKeyMultibase,
          publicKeyJwkJson: publicKeyJwk as unknown as Prisma.InputJsonValue,
          encryptedPrivateKey,
          fingerprint,
        },
        tx,
      );

      // Gate KeyLifecyclePort strictly to Ed25519 so P-256 BYOK import never re-signs StatusLists.
      if (activateImmediately && algorithm === "Ed25519" && this.keyLifecyclePort) {
        await this.keyLifecyclePort.onSigningKeyChanged(tx, organizationId);
      }

      return inserted;
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.ORG_KEY_IMPORTED_BYOK,
      resourceType: "organization_key",
      resourceId: created.id,
      metadata: {
        keyFragment: created.keyFragment,
        algorithm: created.algorithm,
        fingerprint: created.fingerprint,
        format: dto.format,
        activateImmediately,
      },
    });

    return toPublicKeyDto(created, activeDidUri);
  }

  async revokeKey(
    organizationId: string,
    keyId: string,
    reason: string,
  ): Promise<{
    revokedKey: PublicOrganizationKeyDto;
    replacementKey?: PublicOrganizationKeyDto;
  }> {
    const activeDidUri = await this.didService.resolveActiveIssuerDid(organizationId);
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      throw new BadRequestException("Revocation reason must not be empty.");
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await this.organizationKeyRepository.findPublicByIdInOrg(
        organizationId,
        keyId,
        tx,
      );
      if (!existing) {
        throw new NotFoundException("Signing key not found.");
      }
      if (existing.status === "REVOKED") {
        throw new ConflictException("Signing key is already revoked.");
      }

      const keyAlgorithm: SigningKeyAlgorithm =
        existing.algorithm === "P-256" ? "P-256" : "Ed25519";
      const wasActive = existing.status === "ACTIVE";
      const revokedKey = await this.organizationKeyRepository.markRevoked(
        existing.id,
        new Date(),
        trimmedReason,
        tx,
      );

      let replacementKey: OrganizationKeyPublicRecord | undefined;
      if (wasActive) {
        replacementKey = await this.generateAndInsertActiveKeyTx(
          tx,
          organizationId,
          undefined,
          keyAlgorithm,
        );
      }

      // Gate KeyLifecyclePort strictly to Ed25519 so revoking a P-256 key never touches StatusLists.
      if (keyAlgorithm === "Ed25519" && this.keyLifecyclePort) {
        await this.keyLifecyclePort.onSigningKeyChanged(tx, organizationId);
      }

      return { revokedKey, replacementKey };
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.ORG_KEY_REVOKED,
      resourceType: "organization_key",
      resourceId: result.revokedKey.id,
      metadata: {
        keyFragment: result.revokedKey.keyFragment,
        algorithm: result.revokedKey.algorithm,
        reason: trimmedReason,
        replacementKeyId: result.replacementKey?.id ?? null,
      },
    });

    return {
      revokedKey: toPublicKeyDto(result.revokedKey, activeDidUri),
      ...(result.replacementKey
        ? { replacementKey: toPublicKeyDto(result.replacementKey, activeDidUri) }
        : {}),
    };
  }

  async getActiveSigningMaterial(
    organizationId: string,
    tx?: Prisma.TransactionClient,
    algorithm: SigningKeyAlgorithm = "Ed25519",
  ): Promise<SigningKeyMaterial> {
    let signingRow = await this.organizationKeyRepository.findActiveSigningKey(
      organizationId,
      tx,
      algorithm,
    );
    if (!signingRow) {
      await this.ensureOrganizationHasActiveKey(organizationId, tx, algorithm);
      signingRow = await this.organizationKeyRepository.findActiveSigningKey(
        organizationId,
        tx,
        algorithm,
      );
    }

    if (!signingRow) {
      throw new NotFoundException(
        `Unable to provision an active ${algorithm} signing key for organization.`,
      );
    }

    const issuerDid = await this.didService.resolveActiveIssuerDid(organizationId);
    const aad = buildKeyAad(organizationId, signingRow.id);
    const privateKeyPkcs8Pem = await this.encryptionService.decrypt(
      signingRow.encryptedPrivateKey,
      aad,
    );

    return {
      keyId: signingRow.id,
      verificationMethodId: `${issuerDid}#${signingRow.keyFragment}`,
      issuerDid,
      publicKeyMultibase: signingRow.publicKeyMultibase,
      privateKeyPkcs8Pem,
      algorithm: (signingRow.algorithm === "P-256" ? "P-256" : "Ed25519") as SigningKeyAlgorithm,
    };
  }

  private async generateAndInsertActiveKeyTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    explicitFragment?: string,
    algorithm: SigningKeyAlgorithm = "Ed25519",
  ): Promise<OrganizationKeyPublicRecord> {
    const keyId = generatePrefixedId("key");
    const fragment = explicitFragment || generateDefaultKeyFragment(algorithm);

    const { publicKey, privateKey } =
      algorithm === "P-256"
        ? generateKeyPairSync("ec", { namedCurve: "prime256v1" })
        : generateKeyPairSync("ed25519");
    const { publicKeyMultibase, publicKeyJwk, fingerprint } =
      algorithm === "P-256"
        ? extractP256PublicMaterial(publicKey)
        : extractEd25519PublicMaterial(publicKey);

    const pkcs8PemBuffer = Buffer.from(
      privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      "utf8",
    );

    let encryptedPrivateKey: string;
    try {
      const aad = buildKeyAad(organizationId, keyId);
      encryptedPrivateKey = await this.encryptionService.encrypt(
        pkcs8PemBuffer.toString("utf8"),
        aad,
      );
    } finally {
      pkcs8PemBuffer.fill(0);
    }

    return this.organizationKeyRepository.create(
      {
        id: keyId,
        organizationId,
        keyFragment: fragment,
        algorithm,
        origin: "GENERATED",
        status: "ACTIVE",
        publicKeyMultibase,
        publicKeyJwkJson: publicKeyJwk as unknown as Prisma.InputJsonValue,
        encryptedPrivateKey,
        fingerprint,
      },
      tx,
    );
  }
}
