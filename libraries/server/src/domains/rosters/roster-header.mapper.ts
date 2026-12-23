import type {
  DesignOverlayElement,
  RosterColumnMappingDto,
  RosterTargetField,
} from "@credify/helpers";

const CANONICAL_SYNONYMS: Record<
  Exclude<RosterTargetField, null | `customFields.${string}`>,
  string[]
> = {
  recipientName: [
    "recipient name",
    "full name",
    "student name",
    "learner",
    "learner name",
    "attendee",
    "attendee name",
    "recipient",
    "participant",
    "participant name",
    "name",
  ],
  recipientEmail: [
    "recipient email",
    "email",
    "e mail",
    "email address",
    "e mail address",
    "student email",
    "learner email",
    "attendee email",
    "mail",
  ],
  achievementName: [
    "achievement name",
    "course",
    "course name",
    "course title",
    "program",
    "program name",
    "badge",
    "badge name",
    "certificate",
    "certificate title",
    "credential",
    "credential name",
    "title",
  ],
  achievementDescription: [
    "achievement description",
    "description",
    "course description",
    "summary",
    "program description",
  ],
  achievementCriteriaNarrative: [
    "achievement criteria narrative",
    "criteria",
    "requirements",
    "criteria narrative",
    "earning criteria",
  ],
  achievementImageUrl: ["achievement image url", "image", "badge image", "image url", "badge url"],
  expiresAt: [
    "expires at",
    "expiry",
    "expires",
    "expiration",
    "expiration date",
    "expiry date",
    "valid until",
    "valid through",
  ],
  sendRecipientEmail: [
    "send recipient email",
    "send email",
    "notify",
    "email recipient",
    "send notification",
  ],
};

function normalizeHeaderLabel(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) {
    prev[j] = j;
  }

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }

  return prev[n];
}

export function extractDesignCustomFieldKeys(
  elements: readonly DesignOverlayElement[] | null | undefined,
): string[] {
  if (!elements || !Array.isArray(elements)) {
    return [];
  }
  const keys = new Set<string>();
  const regex = /\{\{\s*custom\.([a-zA-Z0-9_-]+)\s*\}\}/g;
  for (const el of elements) {
    if (el.type === "text" && typeof el.binding === "string") {
      for (const match of el.binding.matchAll(regex)) {
        if (match[1]) {
          keys.add(match[1]);
        }
      }
    }
  }
  return Array.from(keys);
}

export const extractTemplateCustomFieldKeys = extractDesignCustomFieldKeys;

interface CandidateScore {
  columnIndex: number;
  targetField: Exclude<RosterTargetField, null>;
  confidence: number;
  matchSource: "exact" | "synonym" | "fuzzy";
}

export class RosterHeaderMapper {
  suggestMappings(input: {
    headers: string[];
    rows: string[][];
    designElements?: readonly DesignOverlayElement[] | null;
    templateElements?: readonly DesignOverlayElement[] | null;
  }): RosterColumnMappingDto[] {
    const customKeys = extractDesignCustomFieldKeys(input.designElements ?? input.templateElements);

    // Build lookup candidates
    const canonicalLabels: Array<{
      targetField: Exclude<RosterTargetField, null>;
      exactLabels: string[];
      synonymLabels: string[];
    }> = [];

    for (const [field, synonyms] of Object.entries(CANONICAL_SYNONYMS) as Array<
      [Exclude<RosterTargetField, null | `customFields.${string}`>, string[]]
    >) {
      const fieldNorm = normalizeHeaderLabel(field);
      canonicalLabels.push({
        targetField: field,
        exactLabels: [fieldNorm, field.toLowerCase()],
        synonymLabels: synonyms.map(normalizeHeaderLabel),
      });
    }

    for (const key of customKeys) {
      const keyNorm = normalizeHeaderLabel(key);
      canonicalLabels.push({
        targetField: `customFields.${key}`,
        exactLabels: [keyNorm, `custom ${keyNorm}`, `custom.${key.toLowerCase()}`],
        synonymLabels: [keyNorm],
      });
    }

    const candidates: CandidateScore[] = [];

    input.headers.forEach((rawHeader, columnIndex) => {
      const norm = normalizeHeaderLabel(rawHeader);
      if (!norm) return;

      for (const def of canonicalLabels) {
        if (
          def.exactLabels.includes(norm) ||
          rawHeader.trim().toLowerCase() === def.targetField.toLowerCase()
        ) {
          candidates.push({
            columnIndex,
            targetField: def.targetField,
            confidence: 1.0,
            matchSource: "exact",
          });
          continue;
        }

        if (def.synonymLabels.includes(norm)) {
          candidates.push({
            columnIndex,
            targetField: def.targetField,
            confidence: 0.92,
            matchSource: "synonym",
          });
          continue;
        }

        // Levenshtein fuzzy match against canonical + synonyms
        let bestSim = 0;
        const allTerms = [...def.exactLabels, ...def.synonymLabels];
        for (const term of allTerms) {
          const maxLen = Math.max(norm.length, term.length);
          if (maxLen === 0) continue;
          const dist = levenshteinDistance(norm, term);
          if (dist > 3) continue;
          const sim = 1 - dist / maxLen;
          if (sim >= 0.72 && sim > bestSim) {
            bestSim = sim;
          }
        }

        if (bestSim >= 0.72) {
          const bounded = Math.min(0.9, Number(bestSim.toFixed(2)));
          candidates.push({
            columnIndex,
            targetField: def.targetField,
            confidence: bounded,
            matchSource: "fuzzy",
          });
        }
      }
    });

    // Greedy 1-to-1 assignment by highest confidence (tie-break: exact > synonym > fuzzy, lower columnIndex)
    const sourceRank: Record<CandidateScore["matchSource"], number> = {
      exact: 3,
      synonym: 2,
      fuzzy: 1,
    };
    candidates.sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      if (sourceRank[b.matchSource] !== sourceRank[a.matchSource]) {
        return sourceRank[b.matchSource] - sourceRank[a.matchSource];
      }
      return a.columnIndex - b.columnIndex;
    });

    const assignedColumns = new Map<number, CandidateScore>();
    const assignedTargets = new Set<string>();

    for (const c of candidates) {
      if (assignedColumns.has(c.columnIndex) || assignedTargets.has(c.targetField)) {
        continue;
      }
      assignedColumns.set(c.columnIndex, c);
      assignedTargets.add(c.targetField);
    }

    return input.headers.map((sourceHeader, columnIndex) => {
      const sampleValues: string[] = [];
      for (const row of input.rows) {
        const val = (row[columnIndex] ?? "").trim();
        if (val.length > 0 && !sampleValues.includes(val)) {
          sampleValues.push(val);
        }
        if (sampleValues.length >= 3) break;
      }

      const match = assignedColumns.get(columnIndex);
      if (match) {
        return {
          columnIndex,
          sourceHeader,
          targetField: match.targetField,
          confidence: match.confidence,
          matchSource: match.matchSource,
          sampleValues,
        };
      }

      return {
        columnIndex,
        sourceHeader,
        targetField: null,
        confidence: 0,
        matchSource: "unmapped",
        sampleValues,
      };
    });
  }
}
