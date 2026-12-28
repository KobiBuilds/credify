import { InternalServerErrorException } from "@nestjs/common";
import type {
  AchievementMetadataDto,
  AchievementSubjectMetadataDto,
  CredentialEvidenceItem,
} from "@credify/helpers";
import { CORE_ECDSA_SD_MANDATORY_POINTERS } from "../../providers/credentials/data-integrity-ecdsa-sd.util.js";

export const SELECTIVE_DISCLOSURE_REDACTED_RECIPIENT_NAME = "[Selective Disclosure Protected]";

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Fail-closed public payload resolver (`F039 §4.4`):
 * - For `ecdsa-sd-2023`, NEVER falls back to `signedPayloadJson` (which carries the
 *   holder base proof and `hmacKey`). Throws `InternalServerErrorException` if
 *   `publicSignedPayloadJson` is missing.
 * - For other cryptosuites, returns `publicSignedPayloadJson ?? signedPayloadJson` (or `null`
 *   only when compact-only `signedPayloadCompact` is populated).
 */
export function resolvePublicSignedPayloadOrThrow(row: {
  cryptosuite?: string | null;
  publicSignedPayloadJson?: unknown;
  signedPayloadJson?: unknown;
  signedPayloadCompact?: string | null;
}): Record<string, unknown> | null {
  if (row.cryptosuite === "ecdsa-sd-2023") {
    const publicDoc = asRecord(row.publicSignedPayloadJson);
    if (!publicDoc) {
      throw new InternalServerErrorException(
        "Missing redacted public payload for selective-disclosure credential.",
      );
    }
    return publicDoc;
  }

  const resolved = asRecord(row.publicSignedPayloadJson) ?? asRecord(row.signedPayloadJson);
  if (!resolved && !row.signedPayloadCompact) {
    throw new InternalServerErrorException("Credential signed payload is unavailable.");
  }
  return resolved;
}

/**
 * Returns true if any RFC 6901 pointer in `mandatoryPointers` matches `targetPointer`
 * exactly or covers an ancestor object containing `targetPointer`.
 */
export function isJsonPointerCoveredByMandatory(
  mandatoryPointers: readonly string[],
  targetPointer: string,
): boolean {
  for (const raw of mandatoryPointers) {
    const pointer = raw.trim();
    if (!pointer) continue;
    if (pointer === targetPointer) {
      return true;
    }
    if (targetPointer.startsWith(`${pointer}/`)) {
      return true;
    }
  }
  return false;
}

export function resolveEffectiveMandatoryPointerList(mandatoryPointersJson: unknown): string[] {
  const set = new Set<string>(CORE_ECDSA_SD_MANDATORY_POINTERS);
  if (Array.isArray(mandatoryPointersJson)) {
    for (const item of mandatoryPointersJson) {
      if (typeof item === "string" && item.trim().length > 0) {
        set.add(item.trim());
      }
    }
  }
  return Array.from(set);
}

const ACHIEVEMENT_METADATA_POINTER_MAP: Readonly<Record<string, string>> = {
  creditsAvailable: "/credentialSubject/achievement/creditsAvailable",
  humanCode: "/credentialSubject/achievement/humanCode",
  fieldOfStudy: "/credentialSubject/achievement/fieldOfStudy",
  specialization: "/credentialSubject/achievement/specialization",
  tag: "/credentialSubject/achievement/tag",
  version: "/credentialSubject/achievement/version",
  inLanguage: "/credentialSubject/achievement/inLanguage",
  alignment: "/credentialSubject/achievement/alignment",
  resultDescription: "/credentialSubject/achievement/resultDescription",
  criteriaUrl: "/credentialSubject/achievement/criteria/id",
  externalAchievementId: "/credentialSubject/achievement/id",
};

const SUBJECT_METADATA_POINTER_MAP: Readonly<Record<string, string>> = {
  recipientDid: "/credentialSubject/id",
  creditsEarned: "/credentialSubject/creditsEarned",
  activityStartDate: "/credentialSubject/activityStartDate",
  activityEndDate: "/credentialSubject/activityEndDate",
  licenseNumber: "/credentialSubject/licenseNumber",
  role: "/credentialSubject/role",
  term: "/credentialSubject/term",
  narrative: "/credentialSubject/narrative",
  result: "/credentialSubject/result",
};

export interface RedactedPublicCredentialFields {
  recipientName: string;
  achievementDescription: string;
  achievementCriteriaNarrative: string | null;
  achievementMetadata: AchievementMetadataDto | null;
  subjectMetadata: AchievementSubjectMetadataDto | null;
  evidence: CredentialEvidenceItem[] | null;
}

/**
 * Redacts non-mandatory DB metadata columns on `ecdsa-sd-2023` credentials so unauthenticated
 * endpoints (`toPublicDto`, `PublicPortalService` share actions, `WalletPassService` Apple/Google
 * Wallet passes) never leak selectively-disclosed claims outside `mandatoryPointersJson` (`F039 §4.4`).
 */
export function redactPublicCredentialFields(row: {
  cryptosuite?: string | null;
  mandatoryPointersJson?: unknown;
  recipientName: string;
  achievementDescription: string;
  achievementCriteriaNarrative?: string | null;
  achievementMetadataJson?: unknown;
  subjectMetadataJson?: unknown;
  evidenceJson?: unknown;
}): RedactedPublicCredentialFields {
  const rawAchievementMeta =
    (asRecord(row.achievementMetadataJson) as AchievementMetadataDto | null) ?? null;
  const rawSubjectMeta =
    (asRecord(row.subjectMetadataJson) as AchievementSubjectMetadataDto | null) ?? null;
  const rawEvidence = Array.isArray(row.evidenceJson)
    ? (row.evidenceJson as CredentialEvidenceItem[])
    : null;

  if (row.cryptosuite !== "ecdsa-sd-2023") {
    return {
      recipientName: row.recipientName,
      achievementDescription: row.achievementDescription,
      achievementCriteriaNarrative: row.achievementCriteriaNarrative ?? null,
      achievementMetadata: rawAchievementMeta,
      subjectMetadata: rawSubjectMeta,
      evidence: rawEvidence,
    };
  }

  const mandatoryPointers = resolveEffectiveMandatoryPointerList(row.mandatoryPointersJson);

  const recipientName = isJsonPointerCoveredByMandatory(
    mandatoryPointers,
    "/credentialSubject/name",
  )
    ? row.recipientName
    : SELECTIVE_DISCLOSURE_REDACTED_RECIPIENT_NAME;

  const achievementDescription = isJsonPointerCoveredByMandatory(
    mandatoryPointers,
    "/credentialSubject/achievement/description",
  )
    ? row.achievementDescription
    : "";

  const achievementCriteriaNarrative = isJsonPointerCoveredByMandatory(
    mandatoryPointers,
    "/credentialSubject/achievement/criteria/narrative",
  )
    ? (row.achievementCriteriaNarrative ?? null)
    : null;

  let achievementMetadata: AchievementMetadataDto | null = null;
  if (rawAchievementMeta) {
    const filtered: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawAchievementMeta)) {
      const pointer = ACHIEVEMENT_METADATA_POINTER_MAP[key];
      if (pointer && isJsonPointerCoveredByMandatory(mandatoryPointers, pointer)) {
        filtered[key] = value;
      }
    }
    if (Object.keys(filtered).length > 0) {
      achievementMetadata = filtered as AchievementMetadataDto;
    }
  }

  let subjectMetadata: AchievementSubjectMetadataDto | null = null;
  if (rawSubjectMeta) {
    const filtered: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawSubjectMeta)) {
      const pointer = SUBJECT_METADATA_POINTER_MAP[key];
      if (pointer && isJsonPointerCoveredByMandatory(mandatoryPointers, pointer)) {
        filtered[key] = value;
      }
    }
    if (Object.keys(filtered).length > 0) {
      subjectMetadata = filtered as AchievementSubjectMetadataDto;
    }
  }

  const evidence = isJsonPointerCoveredByMandatory(mandatoryPointers, "/evidence")
    ? rawEvidence
    : null;

  return {
    recipientName,
    achievementDescription,
    achievementCriteriaNarrative,
    achievementMetadata,
    subjectMetadata,
    evidence,
  };
}
