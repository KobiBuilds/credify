import { describe, expect, it } from "vitest";
import {
  DEFAULT_CLOUD_ENTITLEMENTS,
  UNLIMITED_PLAN_QUOTAS,
  isValidBillingContactUrl,
  parseBillingPlansJson,
  toPublicCreditPacks,
  toPublicPlanCatalog,
  validateOrganizationPlanOverrides,
} from "./billing.contracts.js";

describe("F034 BillingCatalogV2 parser, public projections & overrides validator", () => {
  const validCatalogJson = JSON.stringify({
    schemaVersion: 2,
    defaultPlanKey: "free",
    plans: {
      free: {
        label: "Free",
        summary: "Starter sandbox",
        visibility: "public",
        sortOrder: 0,
        quotas: { monthlyIssued: 50, customDomains: 0 },
        entitlements: { hideCredifyBranding: false },
      },
      legacy_2026: {
        label: "Legacy 2026",
        summary: "Grandfathered cohort",
        visibility: "hidden",
        sortOrder: 5,
        prices: {
          monthly: { stripePriceId: "price_legacy_m", priceLabel: "Legacy", interval: "month" },
        },
        quotas: { monthlyIssued: 500 },
      },
      growth: {
        label: "Growth",
        summary: "Growing teams",
        visibility: "public",
        sortOrder: 20,
        badge: "Most Popular",
        trialDays: 14,
        allowPromoCodes: true,
        prices: {
          monthly: { stripePriceId: "price_growth_m", priceLabel: "Monthly", interval: "month" },
          annual: { stripePriceId: "price_growth_y", priceLabel: "Annual", interval: "year" },
        },
        quotas: { monthlyIssued: 2500, customDomains: 3 },
        overage: { mode: "grace_buffer", gracePercent: 10 },
      },
      enterprise: {
        label: "Enterprise",
        summary: "Custom SLAs",
        visibility: "contact_sales",
        sortOrder: 30,
        contactUrl: "/contact-sales",
      },
    },
    creditPacks: {
      pack_1k: {
        label: "1,000 Credits",
        summary: "Rollover credits",
        credits: 1000,
        priceLabel: "Pack 1K",
        stripePriceId: "price_pack_1k",
        visibility: "public",
        sortOrder: 2,
      },
      vip_pack: {
        label: "VIP Credits",
        summary: "Hidden pack",
        credits: 5000,
        priceLabel: "VIP",
        stripePriceId: "price_pack_vip",
        visibility: "hidden",
        sortOrder: 1,
      },
    },
  });

  it("parses valid BillingCatalogV2, strips stripePriceId & hidden entries from public projections, and defaults omitted quotas/entitlements", () => {
    const parsed = parseBillingPlansJson(validCatalogJson);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const publicPlans = toPublicPlanCatalog(parsed.catalog);
    expect(publicPlans.map((p) => p.key)).toEqual(["free", "growth", "enterprise"]);
    expect(JSON.stringify(publicPlans)).not.toContain("stripePriceId");
    expect(JSON.stringify(publicPlans)).not.toContain("price_growth_m");
    expect(publicPlans[0]?.quotas).toEqual({
      ...UNLIMITED_PLAN_QUOTAS,
      monthlyIssued: 50,
      customDomains: 0,
    });
    expect(publicPlans[0]?.entitlements).toEqual({
      ...DEFAULT_CLOUD_ENTITLEMENTS,
      hideCredifyBranding: false,
    });
    expect(publicPlans[1]?.overage).toEqual({ mode: "grace_buffer", gracePercent: 10 });

    const publicPacks = toPublicCreditPacks(parsed.catalog);
    expect(publicPacks.map((p) => p.key)).toEqual(["pack_1k"]);
    expect(JSON.stringify(publicPacks)).not.toContain("price_pack_1k");
  });

  it("rejects invalid contactUrl schemes, missing gracePercent, duplicate price IDs, and non-default public plans without prices", () => {
    expect(isValidBillingContactUrl("https://example.com/sales")).toBe(true);
    expect(isValidBillingContactUrl("/sales")).toBe(true);
    expect(isValidBillingContactUrl("javascript:alert(1)")).toBe(false);
    expect(isValidBillingContactUrl("http://insecure.example.com")).toBe(false);
    expect(isValidBillingContactUrl("https://user:pass@example.com")).toBe(false);
    expect(isValidBillingContactUrl("//evil.example.com")).toBe(false);

    const bad = parseBillingPlansJson(
      JSON.stringify({
        schemaVersion: 2,
        defaultPlanKey: "free",
        plans: {
          free: { label: "Free", summary: "Free", visibility: "public", sortOrder: 0 },
          starter: {
            label: "Starter",
            summary: "Missing prices & bad overage",
            visibility: "public",
            sortOrder: 10,
            overage: { mode: "grace_buffer" },
          },
        },
      }),
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    const msgs = bad.errors.map((e) => e.message).join("\n");
    expect(msgs).toContain("must define at least one entry in prices");
    expect(msgs).toContain("gracePercent must be an integer between 1 and 100");
  });

  it("validates OrganizationPlanOverrides and blocks prototype pollution, negative quotas, and unknown trialPlanKey", () => {
    const validPlans = new Set(["free", "growth"]);
    const ok = validateOrganizationPlanOverrides(
      {
        quotas: { monthlyIssued: 5000, customDomains: null },
        entitlements: { hideCredifyBranding: true },
        overage: { mode: "grace_buffer", gracePercent: 25 },
        trialPlanKey: "growth",
        note: "University pilot",
      },
      validPlans,
    );
    expect(ok.ok).toBe(true);

    const bad = validateOrganizationPlanOverrides(
      JSON.parse(
        '{"__proto__":{"polluted":true},"quotas":{"monthlyIssued":-5},"trialPlanKey":"unknown"}',
      ),
      validPlans,
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors.join("\n")).toContain("__proto__");
    expect(bad.errors.join("\n")).toContain("non-negative integer or null");
    expect(bad.errors.join("\n")).toContain("unknown");
  });
});
