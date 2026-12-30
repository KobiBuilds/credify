import type {
  CredentialCryptosuiteKey,
  CredentialStatusKey,
  CredentialStatusMode,
  EffectiveCredentialStatusKey,
} from "./credentials.contracts.js";
import type { LearnerExternalCredentialDto } from "./obv3-host.contracts.js";
import type { PublicIssuerProfileDto } from "./portal.contracts.js";

export type AnalyticsEventType = "VIEW" | "CLAIM" | "DOWNLOAD" | "SHARE" | "VERIFY" | "CTA_CLICK";

export type AnalyticsDownloadFormat = "pdf" | "png" | "svg" | "jsonld";

export type AnalyticsClientDownloadFormat = "jsonld";

export type AnalyticsShareChannel =
  | "linkedin"
  | "linkedin_profile"
  | "linkedin_feed"
  | "copy_link"
  | "embed_badge"
  | "x"
  | "email"
  | "apple_wallet"
  | "google_wallet"
  | "other";

export interface AnalyticsDailyPointDto {
  date: string;
  views: number;
  uniqueViews: number;
  claims: number;
  downloads: number;
  shares: number;
  verifies: number;
  ctaClicks?: number;
}

export interface AnalyticsDownloadsByFormatDto {
  pdf: number;
  png: number;
  svg: number;
  jsonld: number;
}

export interface AnalyticsSharesByChannelDto {
  linkedin: number;
  linkedinProfile?: number;
  linkedinFeed?: number;
  copyLink: number;
  x?: number;
  email?: number;
  wallet?: number;
  embed?: number;
  other: number;
}

export interface AnalyticsSummaryKpisDto {
  totalIssued: number;
  totalClaimed: number;
  claimRatePct: number;
  totalViews: number;
  totalUniqueViews: number;
  totalDownloads: number;
  totalShares: number;
  totalVerifies: number;
  totalCtaClicks?: number;
  downloadsByFormat: AnalyticsDownloadsByFormatDto;
  sharesByChannel: AnalyticsSharesByChannelDto;
}

export interface AnalyticsTopCredentialDto {
  credentialId: string;
  recipientName: string;
  achievementName: string;
  claimedAt: string | null;
  views: number;
  uniqueViews: number;
  downloads: number;
  shares: number;
  verifies: number;
}

export interface AnalyticsEmailFunnelDto {
  total: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  softBounced: number;
  hardBounced: number;
  complained: number;
  suppressed: number;
  failed: number;
}

export interface WorkspaceAnalyticsOverviewDto {
  from: string;
  to: string;
  achievementId: string | null;
  kpis: AnalyticsSummaryKpisDto;
  series: AnalyticsDailyPointDto[];
  topCredentials: AnalyticsTopCredentialDto[];
  emailFunnel?: AnalyticsEmailFunnelDto;
  previousPeriodKpis?: {
    totalIssued: number;
    totalClaimed: number;
    claimRatePct: number;
    totalViews: number;
    totalUniqueViews: number;
    totalDownloads: number;
    totalShares: number;
    totalVerifies: number;
    totalCtaClicks: number;
  };
}

export interface CredentialAnalyticsDetailDto {
  credentialId: string;
  firstViewedAt: string | null;
  claimedAt: string | null;
  totals: Omit<AnalyticsSummaryKpisDto, "totalIssued" | "totalClaimed" | "claimRatePct">;
  series: AnalyticsDailyPointDto[];
}

export interface RecordAnalyticsEventResponseDto {
  accepted: boolean;
  claimed?: boolean;
}

export interface LearnerProfileSelfDto {
  id: string;
  email: string;
  username: string | null;
  displayName: string;
  headline: string | null;
  bio: string | null;
  avatarUrl: string | null;
  linkedinUrl: string | null;
  websiteUrl: string | null;
  learnerDid?: string | null;
  isPublic: boolean;
  createdAt: string;
  updatedAt: string;
}

export type CredentialCardAspect = "landscape" | "portrait" | "square";

export interface LearnerBackpackCredentialDto {
  id: string;
  organizationId: string;
  issuerName: string;
  issuerLogoUrl: string | null;
  achievementName: string;
  achievementDescription: string;
  status: CredentialStatusKey;
  statusMode: CredentialStatusMode;
  effectiveStatus: EffectiveCredentialStatusKey;
  cryptosuite?: CredentialCryptosuiteKey;
  canDeriveSelectiveDisclosure?: boolean;
  disclosablePointers?: string[];
  issuedAt: string;
  validFrom: string;
  expiresAt: string | null;
  suspendedAt: string | null;
  suspensionReason: string | null;
  portalUrl: string;
  previewImageUrl: string | null;
  hasCertificate: boolean;
  hasBadge: boolean;
  certificatePreviewUrl: string | null;
  badgePreviewUrl: string | null;
  primaryAspect: CredentialCardAspect;
  isVisible: boolean;
  sortOrder: number;
}

export interface LearnerBackpackResponseDto {
  profile: LearnerProfileSelfDto;
  credentials: LearnerBackpackCredentialDto[];
  externalCredentials?: LearnerExternalCredentialDto[];
}

export interface PublicLearnerCredentialCardDto {
  id: string;
  organizationId: string;
  issuerName: string;
  issuerLogoUrl: string | null;
  achievementName: string;
  achievementDescription: string;
  effectiveStatus: "ACTIVE" | "EXPIRED";
  issuedAt: string;
  expiresAt: string | null;
  portalUrl: string;
  previewImageUrl: string | null;
  hasCertificate: boolean;
  hasBadge: boolean;
  certificatePreviewUrl: string | null;
  badgePreviewUrl: string | null;
  primaryAspect: CredentialCardAspect;
}

export interface PublicLearnerProfileDto {
  username: string;
  displayName: string;
  headline: string | null;
  bio: string | null;
  avatarUrl: string | null;
  linkedinUrl: string | null;
  websiteUrl: string | null;
  isCustomDomain: boolean;
  scopedIssuer: PublicIssuerProfileDto | null;
  credentials: PublicLearnerCredentialCardDto[];
}

export const RESERVED_LEARNER_USERNAMES: readonly string[] = [
  "achievements",
  "admin",
  "analytics",
  "api",
  "api-keys",
  "auth",
  "backpack",
  "batch",
  "billing",
  "c",
  "credentials",
  "designs",
  "domains",
  "forgot-password",
  "health",
  "invites",
  "issued",
  "login",
  "logout",
  "onboarding",
  "orgs",
  "p",
  "portal-home",
  "register",
  "reset-password",
  "settings",
  "team",
  "templates",
  "verify",
  "webhooks",
  "well-known",
] as const;
