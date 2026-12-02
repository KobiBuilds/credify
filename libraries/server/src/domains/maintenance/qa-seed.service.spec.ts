import { describe, expect, it } from "vitest";
import { assertQaSeedAllowed } from "./qa-seed.service.js";

describe("QaSeedService safety guards (F024 AC-3)", () => {
  it("fails closed when NODE_ENV=production without CREDIFY_QA_SEED_ALLOW=true", () => {
    expect(() => assertQaSeedAllowed({ NODE_ENV: "production" })).toThrow(
      /CREDIFY_QA_SEED_ALLOW=true/,
    );
    expect(() =>
      assertQaSeedAllowed({ NODE_ENV: "production", CREDIFY_QA_SEED_ALLOW: "false" }),
    ).toThrow(/CREDIFY_QA_SEED_ALLOW=true/);
  });

  it("allows execution in non-production or when CREDIFY_QA_SEED_ALLOW=true", () => {
    expect(() => assertQaSeedAllowed({ NODE_ENV: "development" })).not.toThrow();
    expect(() => assertQaSeedAllowed({ NODE_ENV: "test" })).not.toThrow();
    expect(() =>
      assertQaSeedAllowed({ NODE_ENV: "production", CREDIFY_QA_SEED_ALLOW: "true" }),
    ).not.toThrow();
  });
});
