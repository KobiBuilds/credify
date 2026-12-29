import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  type CustomDomainDto,
  type DnsInstructionRecord,
  type ListOrgDomainsResponseDto,
} from "@credify/helpers";
import { PrismaService } from "../../database/prisma.service.js";
import {
  CustomDomainRepository,
  type CustomDomainRecord,
} from "../../database/repositories/custom-domain.repository.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { IssuedEndorsementRepository } from "../../database/repositories/issued-endorsement.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import type { CreateCustomDomainDto } from "../../dtos/domains/create-custom-domain.dto.js";
import { DomainProviderManager } from "../../providers/domains/domain-provider.manager.js";
import { BillingService } from "../billing/billing.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { DomainsResolverAdapter } from "./domains-resolver.adapter.js";
import {
  getConfiguredPlatformHostnames,
  normalizeAndValidateCustomDomainHostname,
  normalizeIncomingHostname,
} from "./hostname.util.js";

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

function toDomainDto(row: CustomDomainRecord): CustomDomainDto {
  const dnsRecords = Array.isArray(row.dnsRecordsJson)
    ? (row.dnsRecordsJson as unknown as DnsInstructionRecord[])
    : [];
  return {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId ?? null,
    hostname: row.hostname,
    isPrimary: row.isPrimary,
    provider: row.provider,
    status: row.status,
    cnameTarget: row.cnameTarget,
    dnsRecords,
    lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

@Injectable()
export class DomainsService {
  constructor(
    private readonly customDomainRepository: CustomDomainRepository,
    private readonly domainProviderManager: DomainProviderManager,
    private readonly domainsResolverAdapter: DomainsResolverAdapter,
    @Optional() private readonly auditLogService?: AuditLogService,
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly billingService?: BillingService,
    @Optional() private readonly organizationRepository?: OrganizationRepository,
    @Optional() private readonly issuedCredentialRepository?: IssuedCredentialRepository,
    @Optional() private readonly issuedEndorsementRepository?: IssuedEndorsementRepository,
    @Optional() private readonly workspaceRepository?: WorkspaceRepository,
  ) {}

  async listDomains(organizationId: string): Promise<ListOrgDomainsResponseDto> {
    const provider = this.domainProviderManager.getActiveProvider();
    const rows = await this.customDomainRepository.listByOrganization(organizationId);
    return {
      domains: rows.map(toDomainDto),
      activeProvider: provider.id,
      cnameTarget: provider.getCnameTarget(),
    };
  }

  async createDomain(
    organizationId: string,
    dto: CreateCustomDomainDto,
  ): Promise<{ domain: CustomDomainDto }> {
    const hostname = normalizeAndValidateCustomDomainHostname(dto.hostname, {
      rejectPlatformHosts: true,
    });

    const targetWorkspaceId =
      typeof dto.workspaceId === "string" && dto.workspaceId.trim().length > 0
        ? dto.workspaceId.trim()
        : null;

    if (targetWorkspaceId) {
      const ws = this.workspaceRepository
        ? await this.workspaceRepository.findActiveByIdInOrg(organizationId, targetWorkspaceId)
        : this.prisma?.workspace?.findFirst
          ? await this.prisma.workspace.findFirst({
              where: { id: targetWorkspaceId, organizationId, deletedAt: null },
              select: { id: true },
            })
          : null;
      if (!ws) {
        throw new NotFoundException({
          code: "WORKSPACE_NOT_FOUND",
          message: `Workspace "${targetWorkspaceId}" was not found in this organization.`,
        });
      }
    }

    if (this.billingService) {
      await this.billingService.assertPlanLimit(organizationId, "customDomains", 1);
    }

    const existing = await this.customDomainRepository.findLiveByHostname(hostname);
    if (existing) {
      throw new ConflictException({
        code: "DOMAIN_ALREADY_CLAIMED",
        message: `Hostname "${hostname}" is already registered.`,
      });
    }

    const provider = this.domainProviderManager.getActiveProvider();
    const verificationToken = `credify-verify=${randomBytes(16).toString("hex")}`;
    const provisioned = await provider.provision({ hostname, verificationToken });

    try {
      const created =
        this.prisma && this.billingService
          ? await this.prisma.$transaction(async (tx) => {
              await this.billingService!.assertCustomDomainQuotaTx(tx, organizationId);
              return this.customDomainRepository.create(
                {
                  organizationId,
                  workspaceId: targetWorkspaceId,
                  hostname,
                  provider: provider.id,
                  providerExternalId: provisioned.providerExternalId,
                  status: provisioned.status,
                  verificationToken,
                  cnameTarget: provisioned.cnameTarget,
                  dnsRecords: provisioned.dnsRecords,
                },
                tx,
              );
            })
          : await this.customDomainRepository.create({
              organizationId,
              workspaceId: targetWorkspaceId,
              hostname,
              provider: provider.id,
              providerExternalId: provisioned.providerExternalId,
              status: provisioned.status,
              verificationToken,
              cnameTarget: provisioned.cnameTarget,
              dnsRecords: provisioned.dnsRecords,
            });

      await this.auditLogService?.recordBestEffort({
        organizationId,
        workspaceId: targetWorkspaceId,
        action: AUDIT_ACTIONS.DOMAIN_CREATED,
        resourceType: "custom_domain",
        resourceId: created.id,
        metadata: {
          hostname: created.hostname,
          provider: created.provider,
          workspaceId: created.workspaceId,
        },
      });

      return { domain: toDomainDto(created) };
    } catch (err) {
      await provider
        .deprovision({
          hostname,
          providerExternalId: provisioned.providerExternalId,
        })
        .catch(() => undefined);
      if (isUniqueConstraintError(err)) {
        throw new ConflictException({
          code: "DOMAIN_ALREADY_CLAIMED",
          message: `Hostname "${hostname}" is already registered.`,
        });
      }
      throw err;
    }
  }

  async verifyDomain(
    organizationId: string,
    domainId: string,
  ): Promise<{ domain: CustomDomainDto }> {
    const domain = await this.customDomainRepository.findActiveByIdInOrg(organizationId, domainId);
    if (!domain) {
      throw new NotFoundException("Custom domain not found.");
    }

    const provider = this.domainProviderManager.getProvider(domain.provider);
    const result = await provider.verify({
      hostname: domain.hostname,
      verificationToken: domain.verificationToken,
      cnameTarget: domain.cnameTarget,
      providerExternalId: domain.providerExternalId,
    });

    const updated = await this.customDomainRepository.applyVerificationResult({
      organizationId,
      id: domain.id,
      status: result.status,
      dnsRecords: result.dnsRecords,
      verifiedAt: result.verifiedAt,
      lastError: result.errorMessage,
    });

    await this.domainsResolverAdapter.invalidateDomainCache(
      organizationId,
      [domain.hostname],
      domain.workspaceId,
    );

    if (
      updated.status === "ACTIVE" &&
      this.organizationRepository &&
      typeof this.organizationRepository.setVerifiedDomainIfUnset === "function"
    ) {
      await this.organizationRepository.setVerifiedDomainIfUnset(
        organizationId,
        updated.hostname,
        "custom_domain",
        updated.verifiedAt ?? new Date(),
      );
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: domain.workspaceId,
      action: AUDIT_ACTIONS.DOMAIN_VERIFIED,
      resourceType: "custom_domain",
      resourceId: updated.id,
      metadata: {
        hostname: updated.hostname,
        status: updated.status,
        workspaceId: updated.workspaceId,
      },
    });

    return { domain: toDomainDto(updated) };
  }

  async setPrimaryDomain(
    organizationId: string,
    domainId: string,
  ): Promise<{ domain: CustomDomainDto }> {
    const domain = await this.customDomainRepository.findActiveByIdInOrg(organizationId, domainId);
    if (!domain) {
      throw new NotFoundException("Custom domain not found.");
    }

    if (domain.status !== "ACTIVE") {
      throw new ConflictException({
        code: "DOMAIN_NOT_ACTIVE",
        message: "Only verified ACTIVE domains can be set as the primary domain.",
      });
    }

    const allOrgDomains = await this.customDomainRepository.listByOrganization(organizationId);
    const updated = await this.customDomainRepository.setPrimaryAtomic(organizationId, domain.id);
    await this.domainsResolverAdapter.invalidateDomainCache(
      organizationId,
      allOrgDomains.map((d) => d.hostname),
      domain.workspaceId,
    );

    return { domain: toDomainDto(updated) };
  }

  async deleteDomain(
    organizationId: string,
    domainId: string,
    options?: { force?: boolean },
  ): Promise<{ deleted: true }> {
    const domain = await this.customDomainRepository.findActiveByIdInOrg(organizationId, domainId);
    if (!domain) {
      throw new NotFoundException("Custom domain not found.");
    }

    const domainDid = `did:web:${encodeURIComponent(domain.hostname.toLowerCase())}`;
    const [activeCredentialCount, activeEndorsementCount] = await Promise.all([
      this.issuedCredentialRepository
        ? this.issuedCredentialRepository.countActiveByIssuerDid(organizationId, domainDid)
        : this.prisma?.issuedCredential?.count
          ? this.prisma.issuedCredential.count({
              where: { organizationId, issuerDid: domainDid, deletedAt: null },
            })
          : Promise.resolve(0),
      this.issuedEndorsementRepository
        ? this.issuedEndorsementRepository.countActiveByIssuerDid(organizationId, domainDid)
        : this.prisma?.issuedEndorsement?.count
          ? this.prisma.issuedEndorsement.count({
              where: { organizationId, issuerDid: domainDid, deletedAt: null },
            })
          : Promise.resolve(0),
    ]);

    const totalActive = activeCredentialCount + activeEndorsementCount;
    const force = options?.force === true;
    if (totalActive > 0 && !force) {
      throw new ConflictException({
        code: "DOMAIN_HAS_ACTIVE_CREDENTIALS",
        hostname: domain.hostname,
        activeCredentialCount,
        activeEndorsementCount,
        message: `Cannot delete custom domain "${domain.hostname}" because ${activeCredentialCount} credential(s) and ${activeEndorsementCount} endorsement(s) were issued under "${domainDid}". Deleting this domain permanently breaks verification of those records. Pass ?force=true only for intentional break-glass removal.`,
      });
    }

    const provider = this.domainProviderManager.getProvider(domain.provider);
    await provider.deprovision({
      hostname: domain.hostname,
      providerExternalId: domain.providerExternalId,
    });

    await this.customDomainRepository.softDelete(organizationId, domain.id);
    await this.domainsResolverAdapter.invalidateDomainCache(
      organizationId,
      [domain.hostname],
      domain.workspaceId,
    );

    if (
      this.organizationRepository &&
      typeof this.organizationRepository.recomputeVerifiedDomain === "function"
    ) {
      await this.organizationRepository.recomputeVerifiedDomain(organizationId);
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.DOMAIN_DELETED,
      resourceType: "custom_domain",
      resourceId: domain.id,
      metadata: {
        hostname: domain.hostname,
        force,
        activeCredentialCount,
        activeEndorsementCount,
      },
    });

    return { deleted: true };
  }

  async checkCaddyAsk(
    rawDomain: string | undefined,
    providedSecret: string | undefined,
  ): Promise<{ allowed: true }> {
    const expectedSecret = process.env.CADDY_ASK_SECRET?.trim();
    if (!expectedSecret) {
      throw new ForbiddenException({ allowed: false });
    }
    const provided = providedSecret?.trim() ?? "";
    const expectedDigest = sha256Buffer(expectedSecret);
    const providedDigest = sha256Buffer(provided);
    if (!provided || !timingSafeEqual(expectedDigest, providedDigest)) {
      throw new ForbiddenException({ allowed: false });
    }

    const normalized = normalizeIncomingHostname(rawDomain);
    if (!normalized) {
      throw new BadRequestException("A valid domain query parameter is required.");
    }

    const platformHosts = getConfiguredPlatformHostnames();
    if (platformHosts.has(normalized)) {
      return { allowed: true };
    }

    const allowed = await this.customDomainRepository.isAllowedForCaddyTls(normalized);
    if (!allowed) {
      throw new ForbiddenException({ allowed: false });
    }

    return { allowed: true };
  }
}
