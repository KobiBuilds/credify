import { generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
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
  type OrganizationKeySigningRecord,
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
import { createLocalPemSigningMaterial } from "../../providers/credentials/local-credential-signer.js";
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
    signerProvider: row.signerProvider ?? "LOCAL_ENCRYPTED",
    keyUsage: row.keyUsage ?? "ASSERTION",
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

interface PreparedGeneratedKey {
  id: string;
  keyFragment: string;
  algorithm: SigningKeyAlgorithm;
  publicKeyMultibase: string;
  publicKeyJwk: Ed25519PublicJwk | P256PublicJwk;
  encryptedPrivateKey: string;
  fingerprint: string;
  keyUsage: string;
}

@Injectable()
export class SigningKeyService {
  private readonly logger = new Logger(SigningKeyService.name);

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
      "ASSERTION",
    );
    const activeDidUri = await this.didService.resolveActiveIssuerDid(organizationId);

    if (existing) {
      return toPublicKeyDto(existing, activeDidUri);
    }

    // Generate & encrypt outside DB transaction when we own the transaction (F039 §4.5)
    const prepared = await this.prepareGeneratedKey(organizationId, undefined, algorithm);

    try {
      const created = tx
        ? await this.insertPreparedActiveKeyTx(tx, organizationId, prepared)
        : await this.prisma.$transaction(
            async (innerTx) => {
              await this.lockOrganizationTx(innerTx, organizationId);
              const raced = await this.organizationKeyRepository.findActivePublicByOrg(
                organizationId,
                innerTx,
                algorithm,
                "ASSERTION",
              );
              if (raced) {
                return raced;
              }
              return this.insertPreparedActiveKeyTx(innerTx, organizationId, prepared);
            },
            { maxWait: 10_000, timeout: 15_000 },
          );
      if (!tx && created.id === prepared.id) {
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
          "ASSERTION",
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

    // Pre-generate & KMS-encrypt key strictly outside the DB transaction (F039 §4.5).
    const prepared = await this.prepareGeneratedKey(organizationId, fragment, algorithm);

    const created = await this.prisma.$transaction(
      async (tx) => {
        await this.lockOrganizationTx(tx, organizationId);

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
          "ASSERTION",
        );
        const inserted = await this.insertPreparedActiveKeyTx(tx, organizationId, prepared);

        // Fast transactional cache invalidation strictly for Ed25519 ASSERTION keys.
        if (algorithm === "Ed25519" && this.keyLifecyclePort) {
          await this.keyLifecyclePort.onSigningKeyChanged(tx, organizationId);
        }

        return inserted;
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    if (algorithm === "Ed25519" && this.keyLifecyclePort?.prewarmStatusListCaches) {
      await this.prewarmStatusListsBestEffort(organizationId);
    }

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

    const created = await this.prisma.$transaction(
      async (tx) => {
        await this.lockOrganizationTx(tx, organizationId);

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
            "ASSERTION",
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
            signerProvider: "LOCAL_ENCRYPTED",
            keyUsage: "ASSERTION",
            publicKeyMultibase,
            publicKeyJwkJson: publicKeyJwk as unknown as Prisma.InputJsonValue,
            encryptedPrivateKey,
            fingerprint,
          },
          tx,
        );

        // Gate KeyLifecyclePort strictly to active Ed25519 ASSERTION keys.
        if (activateImmediately && algorithm === "Ed25519" && this.keyLifecyclePort) {
          await this.keyLifecyclePort.onSigningKeyChanged(tx, organizationId);
        }

        return inserted;
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    if (
      activateImmediately &&
      algorithm === "Ed25519" &&
      this.keyLifecyclePort?.prewarmStatusListCaches
    ) {
      await this.prewarmStatusListsBestEffort(organizationId);
    }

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

    // Pre-read key outside DB tx so replacement key generation + KMS encrypt happen outside tx.
    const preRead = await this.organizationKeyRepository.findPublicByIdInOrg(organizationId, keyId);
    if (!preRead) {
      throw new NotFoundException("Signing key not found.");
    }
    if (preRead.status === "REVOKED") {
      throw new ConflictException("Signing key is already revoked.");
    }

    const preReadAlgorithm: SigningKeyAlgorithm =
      preRead.algorithm === "P-256" ? "P-256" : "Ed25519";
    const preReadUsage = preRead.keyUsage ?? "ASSERTION";
    const preparedReplacement =
      preRead.status === "ACTIVE"
        ? await this.prepareGeneratedKey(organizationId, undefined, preReadAlgorithm, preReadUsage)
        : null;

    const result = await this.prisma.$transaction(
      async (tx) => {
        await this.lockOrganizationTx(tx, organizationId);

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
        const keyUsage = existing.keyUsage ?? "ASSERTION";
        const wasActive = existing.status === "ACTIVE";
        const revokedKey = await this.organizationKeyRepository.markRevoked(
          existing.id,
          new Date(),
          trimmedReason,
          tx,
        );

        let replacementKey: OrganizationKeyPublicRecord | undefined;
        if (wasActive && preparedReplacement) {
          replacementKey = await this.insertPreparedActiveKeyTx(
            tx,
            organizationId,
            preparedReplacement,
          );
        }

        // Fast transactional cache invalidation strictly for Ed25519 ASSERTION keys.
        if (keyAlgorithm === "Ed25519" && keyUsage === "ASSERTION" && this.keyLifecyclePort) {
          await this.keyLifecyclePort.onSigningKeyChanged(tx, organizationId);
        }

        return { revokedKey, replacementKey, keyAlgorithm, keyUsage };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    if (
      result.keyAlgorithm === "Ed25519" &&
      result.keyUsage === "ASSERTION" &&
      this.keyLifecyclePort?.prewarmStatusListCaches
    ) {
      await this.prewarmStatusListsBestEffort(organizationId);
    }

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
    workspaceId?: string | null,
  ): Promise<SigningKeyMaterial> {
    const signingRow = await this.resolveOrProvisionActiveSigningKeyRow(
      organizationId,
      tx,
      algorithm,
    );
    const issuerDid = await this.didService.resolveActiveIssuerDid(
      organizationId,
      undefined,
      tx,
      workspaceId,
    );
    return this.buildSigningMaterial(organizationId, signingRow, issuerDid);
  }

  /**
   * Always resolves signing material bound to the immutable platform DID
   * (`did:web:<platform>:orgs:<orgId>` or configured platform root DID) for platform-hosted
   * StatusLists so custom-domain changes or deletions never corrupt StatusList signatures.
   */
  async getPlatformSigningMaterial(
    organizationId: string,
    tx?: Prisma.TransactionClient,
    algorithm: SigningKeyAlgorithm = "Ed25519",
  ): Promise<SigningKeyMaterial> {
    const signingRow = await this.resolveOrProvisionActiveSigningKeyRow(
      organizationId,
      tx,
      algorithm,
    );
    const platformDid = await this.didService.resolvePlatformIssuerDid(organizationId, tx);
    return this.buildSigningMaterial(organizationId, signingRow, platformDid);
  }

  /**
   * Resolves signing material preserving a credential's original immutable `issuerDid`
   * (for PATCH / GDPR erasure OB-30 §10 refresh identity preservation). Falls back to
   * the organization's current active DID with a warning if the original custom domain
   * was break-glass deleted.
   */
  async getSigningMaterialForDid(
    organizationId: string,
    explicitIssuerDid: string,
    tx?: Prisma.TransactionClient,
    algorithm: SigningKeyAlgorithm = "Ed25519",
    workspaceId?: string | null,
  ): Promise<{ material: SigningKeyMaterial; didFallbackUsed: boolean }> {
    const signingRow = await this.resolveOrProvisionActiveSigningKeyRow(
      organizationId,
      tx,
      algorithm,
    );
    const owned = await this.didService.isIssuerDidOwnedByOrganization(
      organizationId,
      explicitIssuerDid,
      tx,
    );
    if (owned) {
      return {
        material: await this.buildSigningMaterial(organizationId, signingRow, explicitIssuerDid),
        didFallbackUsed: false,
      };
    }

    const fallbackDid = await this.didService.resolveActiveIssuerDid(
      organizationId,
      undefined,
      tx,
      workspaceId,
    );
    this.logger.warn(
      `Original issuerDid "${explicitIssuerDid}" is no longer controlled by org "${organizationId}"; falling back to active DID "${fallbackDid}".`,
    );
    return {
      material: await this.buildSigningMaterial(organizationId, signingRow, fallbackDid),
      didFallbackUsed: true,
    };
  }

  private async resolveOrProvisionActiveSigningKeyRow(
    organizationId: string,
    tx: Prisma.TransactionClient | undefined,
    algorithm: SigningKeyAlgorithm,
  ): Promise<OrganizationKeySigningRecord> {
    let signingRow = await this.organizationKeyRepository.findActiveSigningKey(
      organizationId,
      tx,
      algorithm,
      "ASSERTION",
    );
    if (!signingRow) {
      await this.ensureOrganizationHasActiveKey(organizationId, tx, algorithm);
      signingRow = await this.organizationKeyRepository.findActiveSigningKey(
        organizationId,
        tx,
        algorithm,
        "ASSERTION",
      );
    }

    if (!signingRow) {
      throw new NotFoundException(
        `Unable to provision an active ${algorithm} signing key for organization.`,
      );
    }
    return signingRow;
  }

  private async buildSigningMaterial(
    organizationId: string,
    signingRow: OrganizationKeySigningRecord,
    issuerDid: string,
  ): Promise<SigningKeyMaterial> {
    const signerProvider = signingRow.signerProvider ?? "LOCAL_ENCRYPTED";
    if (signerProvider !== "LOCAL_ENCRYPTED") {
      throw new ServiceUnavailableException(
        `Signing key "${signingRow.id}" requires signer provider "${signerProvider}" which is not yet enabled on this host.`,
      );
    }
    if (!signingRow.encryptedPrivateKey) {
      throw new ServiceUnavailableException(
        `Signing key "${signingRow.id}" is missing encrypted private key material.`,
      );
    }

    const aad = buildKeyAad(organizationId, signingRow.id);
    const privateKeyPkcs8Pem = await this.encryptionService.decrypt(
      signingRow.encryptedPrivateKey,
      aad,
    );

    const algorithm: SigningKeyAlgorithm = signingRow.algorithm === "P-256" ? "P-256" : "Ed25519";
    return createLocalPemSigningMaterial({
      keyId: signingRow.id,
      verificationMethodId: `${issuerDid}#${signingRow.keyFragment}`,
      issuerDid,
      publicKeyMultibase: signingRow.publicKeyMultibase,
      algorithm,
      privateKeyPkcs8Pem,
    });
  }

  private async lockOrganizationTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<void> {
    if (typeof tx.organization?.update !== "function") {
      return;
    }
    try {
      await tx.organization.update({
        where: { id: organizationId },
        data: { updatedAt: new Date() },
        select: { id: true },
      });
    } catch {
      throw new NotFoundException("Organization not found.");
    }
  }

  private async prewarmStatusListsBestEffort(organizationId: string): Promise<void> {
    try {
      await this.keyLifecyclePort?.prewarmStatusListCaches?.(organizationId);
    } catch (err) {
      this.logger.warn(
        `Best-effort StatusList pre-warm failed for org "${organizationId}" (lazy singleflight will re-sign on read): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async prepareGeneratedKey(
    organizationId: string,
    explicitFragment?: string,
    algorithm: SigningKeyAlgorithm = "Ed25519",
    keyUsage = "ASSERTION",
  ): Promise<PreparedGeneratedKey> {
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

    return {
      id: keyId,
      keyFragment: fragment,
      algorithm,
      publicKeyMultibase,
      publicKeyJwk,
      encryptedPrivateKey,
      fingerprint,
      keyUsage,
    };
  }

  private async insertPreparedActiveKeyTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    prepared: PreparedGeneratedKey,
  ): Promise<OrganizationKeyPublicRecord> {
    return this.organizationKeyRepository.create(
      {
        id: prepared.id,
        organizationId,
        keyFragment: prepared.keyFragment,
        algorithm: prepared.algorithm,
        origin: "GENERATED",
        status: "ACTIVE",
        signerProvider: "LOCAL_ENCRYPTED",
        keyUsage: prepared.keyUsage,
        publicKeyMultibase: prepared.publicKeyMultibase,
        publicKeyJwkJson: prepared.publicKeyJwk as unknown as Prisma.InputJsonValue,
        encryptedPrivateKey: prepared.encryptedPrivateKey,
        fingerprint: prepared.fingerprint,
      },
      tx,
    );
  }
}
