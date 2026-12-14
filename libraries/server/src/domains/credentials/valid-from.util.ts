/**
 * Bounded monotonic `validFrom` calculation for OB 3.0 live PATCH and GDPR erasure (F026 §4.2).
 *
 * - Keeps `validFrom` strictly monotonically increasing across revisions (`>= previousValidFrom + 1ms`)
 *   so external verifiers holding an earlier copy accept `1EdTechCredentialRefresh` (`OB-30 §10`).
 * - Clamps strictly below `expiresAt` when re-signing an already-expired credential so `validFrom < validUntil`
 *   always holds (essential for GDPR Art. 17 erasure on expired credentials).
 * - Guards against same-millisecond `NOT_YET_VALID` flakes when rapid consecutive updates bump
 *   `validFrom` slightly ahead of wall-clock `Date.now()` (`<= 50ms`).
 */
export async function computeNextMonotonicValidFrom(input: {
  previousValidFrom: Date;
  expiresAt: Date | null;
  nowMs?: number;
}): Promise<Date> {
  const prevMs = input.previousValidFrom.getTime();
  const baseNowMs = input.nowMs ?? Date.now();
  let candidateMs = Math.max(baseNowMs, prevMs + 1);

  if (input.expiresAt !== null) {
    const expiresMs = input.expiresAt.getTime();
    if (Number.isFinite(expiresMs) && candidateMs >= expiresMs) {
      candidateMs = prevMs < expiresMs - 1 ? Math.min(candidateMs, expiresMs - 1) : prevMs;
    }
  }

  // Only wait when wall-clock time is being used (nowMs omitted) and candidate is slightly in the future
  if (input.nowMs === undefined) {
    const currentNow = Date.now();
    const deltaMs = candidateMs - currentNow;
    if (deltaMs > 0 && deltaMs <= 50) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, deltaMs + 1);
      });
    }
  }

  return new Date(candidateMs);
}

/**
 * Extracts `validFrom` (or legacy `issuanceDate`) from a previously stored signed JSON-LD payload,
 * falling back to `fallbackDate` when missing or unparseable.
 */
export function extractStoredValidFrom(signedPayloadJson: unknown, fallbackDate: Date): Date {
  if (
    typeof signedPayloadJson === "object" &&
    signedPayloadJson !== null &&
    !Array.isArray(signedPayloadJson)
  ) {
    const rec = signedPayloadJson as Record<string, unknown>;
    const raw =
      typeof rec.validFrom === "string"
        ? rec.validFrom
        : typeof rec.issuanceDate === "string"
          ? rec.issuanceDate
          : null;
    if (raw) {
      const parsed = Date.parse(raw);
      if (Number.isFinite(parsed)) {
        return new Date(parsed);
      }
    }
  }
  return fallbackDate;
}
