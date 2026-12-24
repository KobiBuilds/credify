import { describe, expect, it } from "vitest";
import { computeEffectiveCredentialStatus } from "./credentials.contracts.js";

describe("computeEffectiveCredentialStatus (F032 §4.1)", () => {
  const now = new Date("2026-12-23T12:00:00.000Z");
  const past = new Date("2026-12-01T00:00:00.000Z");
  const future = new Date("2027-01-15T00:00:00.000Z");

  it("enforces deterministic precedence: REVOKED > SUSPENDED > NOT_YET_VALID > EXPIRED > status", () => {
    expect(
      computeEffectiveCredentialStatus(
        { status: "REVOKED", validFrom: future, expiresAt: past },
        now,
      ),
    ).toBe("REVOKED");
    expect(
      computeEffectiveCredentialStatus(
        { status: "SUSPENDED", validFrom: future, expiresAt: past },
        now,
      ),
    ).toBe("SUSPENDED");
    expect(
      computeEffectiveCredentialStatus(
        { status: "ACTIVE", validFrom: future, expiresAt: past },
        now,
      ),
    ).toBe("NOT_YET_VALID");
    expect(
      computeEffectiveCredentialStatus({ status: "ACTIVE", validFrom: past, expiresAt: past }, now),
    ).toBe("EXPIRED");
    expect(
      computeEffectiveCredentialStatus({ status: "ACTIVE", validFrom: past, expiresAt: now }, now),
    ).toBe("EXPIRED");
    expect(
      computeEffectiveCredentialStatus(
        { status: "ACTIVE", validFrom: now.toISOString(), expiresAt: future.toISOString() },
        now,
      ),
    ).toBe("ACTIVE");
    expect(
      computeEffectiveCredentialStatus(
        { status: "PENDING", validFrom: future, expiresAt: past },
        now,
      ),
    ).toBe("PENDING");
  });
});
