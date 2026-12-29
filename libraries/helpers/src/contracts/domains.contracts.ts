export type CustomDomainStatusValue = "PENDING_DNS" | "PENDING_TLS" | "ACTIVE" | "FAILED";

export type DomainProviderId = "caddy" | "cloudflare";

export type DnsRecordPurpose = "routing" | "ownership" | "dkim" | "spf" | "dmarc";

export interface DnsInstructionRecord {
  type: "CNAME" | "TXT";
  name: string;
  value: string;
  purpose: DnsRecordPurpose;
  required: boolean;
}

export interface CustomDomainDto {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  hostname: string;
  isPrimary: boolean;
  provider: DomainProviderId;
  status: CustomDomainStatusValue;
  cnameTarget: string;
  dnsRecords: DnsInstructionRecord[];
  lastCheckedAt: string | null;
  verifiedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListOrgDomainsResponseDto {
  domains: CustomDomainDto[];
  activeProvider: DomainProviderId;
  cnameTarget: string;
}

export interface OrganizationBrandingDto {
  logoUrl: string | null;
  brandPrimaryColor: string | null;
  faviconUrl: string | null;
  hideCredifyBranding: boolean;
  canHideCredifyBranding?: boolean;
  issuerWebsiteUrl: string | null;
  portalSupportEmail: string | null;
  portalFooterText: string | null;
  linkedinOrganizationId: string | null;
  defaultLocale?: string;
  searchEngineIndexing?: boolean;
}

export type EmailConfigModeValue = "PLATFORM_DEFAULT" | "CUSTOM_SMTP" | "SES_DKIM";

export type EmailVerificationStatusValue = "UNVERIFIED" | "PENDING" | "VERIFIED" | "FAILED";

export type EmailDeliveryKindValue =
  | "INITIAL_CLAIM"
  | "RESEND"
  | "REMINDER_OPEN"
  | "REMINDER_SHARE"
  | "REMINDER_EXPIRY"
  | "REMINDER_EXPIRED"
  | "TEST";

export type EmailDeliveryStatusValue =
  | "QUEUED"
  | "SENT"
  | "DELIVERED"
  | "OPENED"
  | "CLICKED"
  | "SOFT_BOUNCED"
  | "HARD_BOUNCED"
  | "COMPLAINED"
  | "FAILED"
  | "SUPPRESSED";

export interface OrgEmailConfigDto {
  id: string | null;
  organizationId: string;
  workspaceId?: string | null;
  activeMode: EmailConfigModeValue;
  configuredMode: EmailConfigModeValue;
  verificationStatus: EmailVerificationStatusValue;
  fromName: string | null;
  fromAddress: string | null;
  replyTo: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUsername: string | null;
  hasSmtpPassword: boolean;
  sesDomain: string | null;
  sesRegion: string | null;
  dkimRecords: DnsInstructionRecord[];
  sesDkimAvailable: boolean;
  verifiedAt: string | null;
  lastTestedAt: string | null;
  lastError: string | null;
  updatedAt: string | null;
}

export interface TestOrgSmtpResponseDto {
  ok: true;
  messageId: string | null;
  config: OrgEmailConfigDto;
}

export type VerifiedDomainSourceValue = "dns_txt" | "custom_domain" | "ses_dkim";

export interface OrgDomainVerificationStatusDto {
  verifiedDomain: string | null;
  verifiedDomainSource: VerifiedDomainSourceValue | null;
  domainVerifiedAt: string | null;
  pendingDomain: string | null;
  txtHost: string | null;
  txtValue: string | null;
}

export interface InitOrgDomainVerificationResponseDto {
  domain: string;
  txtHost: string;
  txtValue: string;
}

export type EmailSuppressionReasonValue = "HARD_BOUNCE" | "COMPLAINT" | "MANUAL";

export interface EmailSuppressionDto {
  id: string;
  emailHash: string;
  domainPreview: string | null;
  reason: EmailSuppressionReasonValue;
  provider: string;
  sourceEventId: string | null;
  diagnosticCode: string | null;
  createdAt: string;
  expiresAt: string | null;
}

export const DOMAIN_HOSTNAME_REGEX =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const BRAND_HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

export const BCP47_LOCALE_REGEX = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
