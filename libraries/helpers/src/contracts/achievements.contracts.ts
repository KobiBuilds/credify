import type {
  CredentialCryptosuiteKey,
  CredentialStatusMode,
  CredentialVisibility,
} from "./credentials.contracts.js";
import type { DesignSummaryDto } from "./designs.contracts.js";
import type { AchievementMetadataDto, AttachedEndorsementRecord } from "./obv3-rich.contracts.js";

export interface AchievementDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  description: string;
  criteriaNarrative: string | null;
  certificateDesignId: string | null;
  badgeDesignId: string | null;
  certificateDesign: DesignSummaryDto | null;
  badgeDesign: DesignSummaryDto | null;
  achievementType: string | null;
  achievementMetadata: AchievementMetadataDto | null;
  attachedEndorsements: AttachedEndorsementRecord[];
  defaultCryptosuite: CredentialCryptosuiteKey;
  defaultMandatoryPointers: string[] | null;
  defaultStatusMode: CredentialStatusMode;
  defaultExpiresInDays: number | null;
  defaultLocale?: string | null;
  searchEngineIndexing?: boolean | null;
  defaultVisibility?: CredentialVisibility;
  preventDuplicateRecipientEmail?: boolean;
  isPublicCatalog?: boolean;
  enrollUrl?: string | null;
  emailSubjectTemplate: string | null;
  emailIntroText: string | null;
  publicAchievementUrl: string;
  canonicalAchievementId: string;
  publicBadgeImageUrl: string | null;
  issuedCount?: number;
  createdAt: string;
  updatedAt: string;
}
