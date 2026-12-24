import {
  ALL_DESIGN_KINDS,
  ALL_DESIGN_STARTER_KEYS,
  BRAND_HEX_COLOR_REGEX,
  type DesignKindValue,
  type DesignStarterKey,
} from "@credify/helpers";

export const TRY_DRAFT_STORAGE_KEY = "credify.tryDraft.v1";

export interface TryPlaygroundDraft {
  starterKey: DesignStarterKey;
  kind: DesignKindValue;
  accentColorHex: string;
  issuerName: string;
  achievementName: string;
  achievementDescription?: string;
  recipientName: string;
  orgApplied?: boolean;
}

const STARTER_KEY_SET = new Set<string>(ALL_DESIGN_STARTER_KEYS);

export function readTryDraft(): TryPlaygroundDraft | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(TRY_DRAFT_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.starterKey !== "string" ||
      !STARTER_KEY_SET.has(obj.starterKey) ||
      (obj.kind !== "CERTIFICATE" && obj.kind !== "BADGE") ||
      typeof obj.accentColorHex !== "string" ||
      !BRAND_HEX_COLOR_REGEX.test(obj.accentColorHex) ||
      typeof obj.issuerName !== "string" ||
      typeof obj.achievementName !== "string" ||
      typeof obj.recipientName !== "string"
    ) {
      return null;
    }
    return {
      starterKey: obj.starterKey as DesignStarterKey,
      kind: obj.kind,
      accentColorHex: obj.accentColorHex,
      issuerName: obj.issuerName.slice(0, 80),
      achievementName: obj.achievementName.slice(0, 100),
      ...(typeof obj.achievementDescription === "string"
        ? { achievementDescription: obj.achievementDescription.slice(0, 240) }
        : {}),
      recipientName: obj.recipientName.slice(0, 80),
      orgApplied: obj.orgApplied === true,
    };
  } catch {
    return null;
  }
}

export function writeTryDraft(draft: TryPlaygroundDraft): void {
  if (typeof window === "undefined") {
    return;
  }
  const starterIdx = ALL_DESIGN_STARTER_KEYS.indexOf(draft.starterKey);
  const kindIdx = ALL_DESIGN_KINDS.indexOf(draft.kind);
  const canonicalStarter = ALL_DESIGN_STARTER_KEYS[starterIdx >= 0 ? starterIdx : 0]!;
  const canonicalKind = ALL_DESIGN_KINDS[kindIdx >= 0 ? kindIdx : 0]!;
  const safeColor = BRAND_HEX_COLOR_REGEX.test(draft.accentColorHex)
    ? draft.accentColorHex.toUpperCase()
    : "#4F46E5";
  const sanitizedPayload: TryPlaygroundDraft = {
    starterKey: canonicalStarter,
    kind: canonicalKind,
    accentColorHex: safeColor,
    issuerName: draft.issuerName.slice(0, 80),
    achievementName: draft.achievementName.slice(0, 100),
    ...(draft.achievementDescription
      ? { achievementDescription: draft.achievementDescription.slice(0, 240) }
      : {}),
    recipientName: draft.recipientName.slice(0, 80),
    orgApplied: draft.orgApplied === true,
  };
  try {
    window.sessionStorage.setItem(TRY_DRAFT_STORAGE_KEY, JSON.stringify(sanitizedPayload));
  } catch {
    // Ignore restricted storage environments
  }
}

export function markTryDraftOrgApplied(): void {
  const existing = readTryDraft();
  if (!existing) {
    return;
  }
  writeTryDraft({ ...existing, orgApplied: true });
}

export function clearTryDraft(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.sessionStorage.removeItem(TRY_DRAFT_STORAGE_KEY);
  } catch {
    // Ignore restricted storage environments
  }
}
