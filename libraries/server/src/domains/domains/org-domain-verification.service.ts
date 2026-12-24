import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  isFreemailDomain,
  type InitOrgDomainVerificationResponseDto,
  type OrgDomainVerificationStatusDto,
  type VerifiedDomainSourceValue,
} from "@credify/helpers";
import {
  OrganizationRepository,
  type OrganizationDomainVerificationRecord,
} from "../../database/repositories/organization.repository.js";
import {
  DNS_LOOKUP_PORT,
  NodeDnsLookupAdapter,
  type DnsLookupPort,
} from "../../providers/domains/dns-lookup.port.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { normalizeAndValidateCustomDomainHostname } from "./hostname.util.js";

const ORG_VERIFY_HOST_PREFIX = "_credify-org-verify.";
const ORG_VERIFY_TOKEN_PREFIX = "credify-org-verify=";

function toStatusDto(
  record: OrganizationDomainVerificationRecord,
  canManage: boolean,
): OrgDomainVerificationStatusDto {
  const pendingDomain = canManage ? record.pendingDomainVerificationHost : null;
  const txtHost = pendingDomain ? `${ORG_VERIFY_HOST_PREFIX}${pendingDomain}` : null;
  const txtValue = canManage ? record.pendingDomainVerificationToken : null;

  return {
    verifiedDomain: record.verifiedDomain,
    verifiedDomainSource: (record.verifiedDomainSource as VerifiedDomainSourceValue | null) ?? null,
    domainVerifiedAt: record.domainVerifiedAt ? record.domainVerifiedAt.toISOString() : null,
    pendingDomain,
    txtHost,
    txtValue,
  };
}

@Injectable()
export class OrgDomainVerificationService {
  constructor(
    private readonly organizationRepository: OrganizationRepository,
    @Optional()
    @Inject(DNS_LOOKUP_PORT)
    private readonly dnsLookup: DnsLookupPort = new NodeDnsLookupAdapter(),
    @Optional()
    private readonly auditLogService?: AuditLogService,
  ) {}

  async getStatus(
    organizationId: string,
    canManage: boolean,
  ): Promise<OrgDomainVerificationStatusDto> {
    const record = await this.organizationRepository.findDomainVerificationById(organizationId);
    if (!record) {
      throw new NotFoundException("Organization not found.");
    }
    return toStatusDto(record, canManage);
  }

  async initVerification(
    organizationId: string,
    rawDomain: string,
  ): Promise<InitOrgDomainVerificationResponseDto> {
    const domain = normalizeAndValidateCustomDomainHostname(rawDomain, {
      rejectPlatformHosts: true,
    });

    if (isFreemailDomain(domain)) {
      throw new BadRequestException({
        code: "FREEMAIL_DOMAIN_NOT_ALLOWED",
        message: `Personal email provider domain "${domain}" cannot be verified as an organization domain.`,
      });
    }

    const txtValue = `${ORG_VERIFY_TOKEN_PREFIX}${randomBytes(16).toString("hex")}`;
    await this.organizationRepository.setPendingDomainVerification(
      organizationId,
      domain,
      txtValue,
    );

    return {
      domain,
      txtHost: `${ORG_VERIFY_HOST_PREFIX}${domain}`,
      txtValue,
    };
  }

  async verifyDomain(organizationId: string): Promise<OrgDomainVerificationStatusDto> {
    const record = await this.organizationRepository.findDomainVerificationById(organizationId);
    if (!record) {
      throw new NotFoundException("Organization not found.");
    }

    const pendingHost = record.pendingDomainVerificationHost?.trim();
    const expectedToken = record.pendingDomainVerificationToken?.trim();
    if (!pendingHost || !expectedToken) {
      throw new BadRequestException({
        code: "NO_PENDING_DOMAIN_VERIFICATION",
        message: "Initialize organization domain verification before verifying DNS TXT records.",
      });
    }

    const txtHost = `${ORG_VERIFY_HOST_PREFIX}${pendingHost}`;
    let txtRecords: string[][];
    try {
      txtRecords = await this.dnsLookup.resolveTxt(txtHost);
    } catch {
      txtRecords = [];
    }

    const matched = txtRecords.some((chunks) => chunks.join("").trim() === expectedToken);
    if (!matched) {
      throw new UnprocessableEntityException({
        code: "DOMAIN_VERIFICATION_TXT_NOT_FOUND",
        message: `Expected TXT record "${expectedToken}" was not found at "${txtHost}".`,
      });
    }

    const verifiedAt = new Date();
    const updated = await this.organizationRepository.markDomainVerified(
      organizationId,
      pendingHost,
      "dns_txt",
      verifiedAt,
    );

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.ORG_DOMAIN_VERIFIED,
      resourceType: "organization",
      resourceId: organizationId,
      metadata: {
        verifiedDomain: pendingHost,
        source: "dns_txt",
      },
    });

    return toStatusDto(updated, true);
  }
}
