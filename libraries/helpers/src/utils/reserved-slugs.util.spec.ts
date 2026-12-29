import { describe, expect, it } from "vitest";
import {
  FREEMAIL_DOMAINS,
  RESERVED_ORG_SLUGS,
  isFreemailDomain,
  isReservedOrgSlug,
  parseExtraReservedSlugs,
  resolveNewOrgEmailRampDay1,
  resolveNewOrgEmailRampDay7,
} from "./reserved-slugs.util.js";

describe("F036 reserved-slugs & deliverability helpers", () => {
  it("blocks all core reserved organization slugs case-insensitively and allows normal org slugs (AC-1)", () => {
    for (const slug of [
      "admin",
      "API",
      "credify",
      "verify",
      "verify-email",
      "well-known",
      "try",
      "webhooks",
      "workspaces",
      "www",
      "f",
      "forms",
      "retrieve",
      "directory",
      "pathways",
      "catalog",
    ]) {
      expect(isReservedOrgSlug(slug)).toBe(true);
    }
    expect(RESERVED_ORG_SLUGS.size).toBeGreaterThanOrEqual(61);
    expect(isReservedOrgSlug("acme-academy")).toBe(false);
    expect(isReservedOrgSlug("mit-ocw-2026")).toBe(false);
  });

  it("merges operator-configured EXTRA_RESERVED_SLUGS cleanly (AC-1)", () => {
    const parsed = parseExtraReservedSlugs("stanford, MIT-Official , , harvard_bad");
    expect(parsed.has("stanford")).toBe(true);
    expect(parsed.has("mit-official")).toBe(true);
    expect(parsed.has("harvard_bad")).toBe(false);

    expect(isReservedOrgSlug("stanford", "stanford,harvard")).toBe(true);
    expect(isReservedOrgSlug("HARVARD", "stanford,harvard")).toBe(true);
    expect(isReservedOrgSlug("yale", "stanford,harvard")).toBe(false);
  });

  it("detects personal freemail domains and their subdomains (AC-2)", () => {
    expect(FREEMAIL_DOMAINS.has("gmail.com")).toBe(true);
    expect(isFreemailDomain("gmail.com")).toBe(true);
    expect(isFreemailDomain("mail.gmail.com")).toBe(true);
    expect(isFreemailDomain("PROTON.ME.")).toBe(true);
    expect(isFreemailDomain("acme.edu")).toBe(false);
    expect(isFreemailDomain("notgmail.com")).toBe(false);
  });

  it("resolves NEW_ORG_EMAIL_RAMP_DAY1 and DAY7 defaults and env overrides safely (AC-6)", () => {
    expect(resolveNewOrgEmailRampDay1({})).toBe(25);
    expect(resolveNewOrgEmailRampDay7({})).toBe(100);
    expect(resolveNewOrgEmailRampDay1({ NEW_ORG_EMAIL_RAMP_DAY1: "10" })).toBe(10);
    expect(resolveNewOrgEmailRampDay7({ NEW_ORG_EMAIL_RAMP_DAY7: "250" })).toBe(250);
    expect(resolveNewOrgEmailRampDay1({ NEW_ORG_EMAIL_RAMP_DAY1: "0" })).toBe(25);
    expect(resolveNewOrgEmailRampDay7({ NEW_ORG_EMAIL_RAMP_DAY7: "bad" })).toBe(100);
  });
});
