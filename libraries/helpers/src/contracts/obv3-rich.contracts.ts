import type { VerificationStatusKey } from "./credentials.contracts.js";

export const OBV3_ACHIEVEMENT_TYPES = [
  "Achievement",
  "ApprenticeshipCertificate",
  "Assessment",
  "Assignment",
  "AssociateDegree",
  "Award",
  "Badge",
  "BachelorDegree",
  "Certificate",
  "CertificateOfCompletion",
  "Certification",
  "CommunityService",
  "Competency",
  "Course",
  "CoCurricular",
  "Degree",
  "Diploma",
  "DoctoralDegree",
  "Fieldwork",
  "GeneralEducationDevelopment",
  "JourneymanCertificate",
  "LearningProgram",
  "License",
  "Membership",
  "ProfessionalDoctorate",
  "QualityAssuranceCredential",
  "MasterCertificate",
  "MasterDegree",
  "MicroCredential",
  "ResearchDoctorate",
  "SecondarySchoolDiploma",
] as const;

export type Obv3AchievementType = (typeof OBV3_ACHIEVEMENT_TYPES)[number];

export const OBV3_ALIGNMENT_TARGET_TYPES = [
  "ceasn:Competency",
  "ceterms:Credential",
  "CFItem",
  "CFRubric",
  "CFRubricCriterion",
  "CFRubricCriterionLevel",
  "CTDL",
] as const;

export type Obv3AlignmentTargetType = (typeof OBV3_ALIGNMENT_TARGET_TYPES)[number];

export const OBV3_RESULT_TYPES = [
  "GradePointAverage",
  "LetterGrade",
  "Percent",
  "PerformanceLevel",
  "PredictedScore",
  "RawScore",
  "Result",
  "RubricCriterion",
  "RubricCriterionLevel",
  "RubricScore",
  "ScaledScore",
  "Status",
] as const;

export type Obv3ResultType = (typeof OBV3_RESULT_TYPES)[number];

export const OBV3_RESULT_STATUS_TYPES = [
  "Completed",
  "Enrolled",
  "Failed",
  "InProgress",
  "OnHold",
  "Provisional",
  "Withdrew",
] as const;

export type Obv3ResultStatusType = (typeof OBV3_RESULT_STATUS_TYPES)[number];

export const OBV3_EXT_VOCAB_REGEX = /^ext:[a-zA-Z0-9.\-_]+$/;
export const OBV3_IN_LANGUAGE_REGEX = /^[a-z]{2,4}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$/;

export interface Obv3AlignmentItem {
  targetName: string;
  targetUrl: string;
  targetCode?: string;
  targetDescription?: string;
  targetFramework?: string;
  targetType?: string;
}

export interface Obv3ResultDescriptionItem {
  id?: string;
  name: string;
  resultType: string;
  valueMin?: string;
  valueMax?: string;
  requiredValue?: string;
  requiredLevel?: string;
  allowedValue?: string[];
  alignment?: Obv3AlignmentItem[];
}

export interface Obv3ResultItem {
  value?: string;
  achievedLevel?: string;
  status?: Obv3ResultStatusType;
  resultDescription?: string;
  alignment?: Obv3AlignmentItem[];
}

export interface AchievementMetadataDto {
  criteriaUrl?: string;
  externalAchievementId?: string;
  creditsAvailable?: number;
  humanCode?: string;
  fieldOfStudy?: string;
  specialization?: string;
  tag?: string[];
  version?: string;
  inLanguage?: string;
  alignment?: Obv3AlignmentItem[];
  resultDescription?: Obv3ResultDescriptionItem[];
}

export interface AchievementSubjectMetadataDto {
  recipientDid?: string;
  creditsEarned?: number;
  activityStartDate?: string;
  activityEndDate?: string;
  licenseNumber?: string;
  role?: string;
  term?: string;
  narrative?: string;
  result?: Obv3ResultItem[];
}

export type EndorsementTargetType = "credential" | "achievement" | "issuer" | "creator";
export type EndorsedTargetTypeValue = "PROFILE" | "ACHIEVEMENT" | "CREDENTIAL";

export interface AttachedEndorsementRecord {
  id: string;
  credentialId: string;
  format: "DATA_INTEGRITY" | "VC_JWT";
  endorserDid: string;
  endorserName: string | null;
  endorsementComment: string | null;
  payload: Record<string, unknown> | string;
  attachedAt: string;
}

export interface AttachEndorsementResponseDto {
  attachment: AttachedEndorsementRecord;
  items: AttachedEndorsementRecord[];
}

export interface DetachEndorsementResponseDto {
  deleted: true;
  items: AttachedEndorsementRecord[];
}

export interface OrgEndorsementsListResponseDto {
  issuerDid: string;
  items: AttachedEndorsementRecord[];
}

export interface EndorsementVerificationSummary {
  targetType: EndorsementTargetType;
  targetId: string;
  endorsementId: string | null;
  endorserDid: string | null;
  endorserName: string | null;
  endorsementComment: string | null;
  proofFormat: "DATA_INTEGRITY" | "VC_JWT" | null;
  valid: boolean;
  status: VerificationStatusKey;
  issuedAt: string | null;
  expiresAt: string | null;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}

export interface IssuedEndorsementDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  status: string;
  name: string;
  description: string | null;
  endorsedTargetId: string;
  endorsedTargetType: EndorsedTargetTypeValue;
  endorsementComment: string | null;
  publicUrl: string;
  signedPayloadJson: Record<string, unknown>;
  issuedAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  externalId: string | null;
  isTest: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PublicEndorsementResponseDto {
  id: string;
  organizationId: string;
  status: string;
  name: string;
  description: string | null;
  endorsedTargetId: string;
  endorsedTargetType: EndorsedTargetTypeValue;
  endorsementComment: string | null;
  signedPayloadJson: Record<string, unknown>;
  issuedAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
}

export interface PaginatedEndorsementsDto {
  items: IssuedEndorsementDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}
