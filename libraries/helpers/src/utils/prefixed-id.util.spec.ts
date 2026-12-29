import { describe, expect, it } from "vitest";
import {
  ENTITY_ID_PREFIXES,
  generatePrefixedId,
  generatePublicCode,
  isPrefixedId,
  isPublicCode,
  type EntityIdPrefix,
} from "./prefixed-id.util.js";

describe("prefixed-id.util (F031 §3.1)", () => {
  it("registers all 50 UUID-keyed models with unique prefixes and crd disjoint from cred_*", () => {
    const entries = Object.entries(ENTITY_ID_PREFIXES);
    expect(entries).toHaveLength(50);
    expect(ENTITY_ID_PREFIXES.IssuedCredential).toBe("crd");
    expect(ENTITY_ID_PREFIXES.Organization).toBe("org");
    expect(ENTITY_ID_PREFIXES.Workspace).toBe("ws");
    expect(ENTITY_ID_PREFIXES.EmailVerificationToken).toBe("evt");
    expect(ENTITY_ID_PREFIXES.EmailSuppression).toBe("sup");
    expect(ENTITY_ID_PREFIXES.AchievementDesignAttachment).toBe("ada");
    expect(ENTITY_ID_PREFIXES.IssuedCredentialArtifact).toBe("art");
    expect(ENTITY_ID_PREFIXES.EmailDelivery).toBe("emd");

    const prefixes = entries.map(([, prefix]) => prefix);
    expect(new Set(prefixes).size).toBe(50);
    for (const prefix of prefixes) {
      expect(prefix.startsWith("cred")).toBe(false);
    }
  });

  it("generates 29-char IDs for 2-char prefixes and 30-char IDs for 3-char prefixes with leading Base32 char in [0-7]", () => {
    const twoChar: EntityIdPrefix[] = ["om", "ws", "wm"];
    for (const prefix of twoChar) {
      const id = generatePrefixedId(prefix);
      expect(id).toHaveLength(29);
      expect(id.startsWith(`${prefix}_`)).toBe(true);
      expect(id[3]).toMatch(/^[0-7]$/);
      expect(isPrefixedId(id, prefix)).toBe(true);
      expect(isPrefixedId(id)).toBe(true);
    }

    const threeChar: EntityIdPrefix[] = ["org", "usr", "crd", "ach", "dsn", "bat", "job", "aud"];
    for (const prefix of threeChar) {
      const id = generatePrefixedId(prefix);
      expect(id).toHaveLength(30);
      expect(id.startsWith(`${prefix}_`)).toBe(true);
      expect(id[4]).toMatch(/^[0-7]$/);
      expect(isPrefixedId(id, prefix)).toBe(true);
      expect(isPrefixedId(id)).toBe(true);
    }
  });

  it("maintains strict lexicographical monotonicity across tight-loop generation", () => {
    const count = 5_000;
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      ids.push(generatePrefixedId("crd"));
    }

    for (let i = 1; i < ids.length; i += 1) {
      expect(ids[i]! > ids[i - 1]!).toBe(true);
    }
  });

  it("rejects wrong prefixes, UUIDv4, uppercase, ambiguous Crockford chars, and overflow leading chars", () => {
    const crdId = generatePrefixedId("crd");
    expect(isPrefixedId(crdId, "org")).toBe(false);
    expect(isPrefixedId("550e8400-e29b-41d4-a716-446655440000")).toBe(false);
    expect(isPrefixedId("550e8400-e29b-41d4-a716-446655440000", "org")).toBe(false);
    expect(isPrefixedId(crdId.toUpperCase(), "crd")).toBe(false);
    expect(isPrefixedId(`org_8${"0".repeat(25)}`, "org")).toBe(false);
    expect(isPrefixedId(`org_0${"i".repeat(25)}`, "org")).toBe(false);
    expect(isPrefixedId(`org_0${"l".repeat(25)}`, "org")).toBe(false);
    expect(isPrefixedId(`org_0${"o".repeat(25)}`, "org")).toBe(false);
    expect(isPrefixedId(`org_0${"u".repeat(25)}`, "org")).toBe(false);
    expect(isPrefixedId(`zzz_0${"0".repeat(25)}`)).toBe(false);
    expect(isPrefixedId("cred_live_abcdef1234567890abcdef1234")).toBe(false);
    expect(isPrefixedId(null)).toBe(false);
    expect(isPrefixedId(undefined)).toBe(false);
  });

  it("generates 12-char unambiguous Base58 public codes excluding 0, O, I, l", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const code = generatePublicCode();
      expect(code).toHaveLength(12);
      expect(isPublicCode(code)).toBe(true);
      expect(code).not.toMatch(/[0OIl_]/);
      seen.add(code);
    }
    expect(seen.size).toBe(200);
    expect(generatePublicCode(16)).toHaveLength(16);
    expect(isPublicCode("crd_0123456789abcdefghjkmnpq")).toBe(false);
  });
});
