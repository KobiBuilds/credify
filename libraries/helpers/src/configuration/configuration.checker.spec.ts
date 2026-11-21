import { describe, expect, it } from "vitest";
import { ConfigurationChecker } from "./configuration.checker.js";

const VALID_SELFHOST_ENV = {
  DATABASE_URL: "postgresql://postgres:password@localhost:5432/credify",
  REDIS_URL: "redis://localhost:6379",
  JWT_SECRET: "a-very-strong-unique-jwt-secret-key-minimum-32-chars",
  MAIN_URL: "http://localhost:3000",
  FRONTEND_URL: "http://localhost:3000",
  API_BASE_URL: "http://localhost:4000/api",
  STORAGE_PROVIDER: "local",
  ENCRYPTION_PROVIDER: "local",
  ENCRYPTION_LOCAL_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  EMAIL_PROVIDER: "console",
  BILLING_ENABLED: "false",
};

describe("ConfigurationChecker", () => {
  it("accepts a valid self-hosted configuration with zero errors or warnings", () => {
    const checker = new ConfigurationChecker(VALID_SELFHOST_ENV);
    const issues = checker.check();

    expect(issues).toEqual([]);
    expect(checker.hasErrors()).toBe(false);
    expect(() => checker.assertValid()).not.toThrow();
  });

  it("rejects placeholder or short JWT_SECRET values", () => {
    const checker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      JWT_SECRET: "replace-with-a-random-32-plus-character-secret-key",
    });
    checker.check();

    expect(checker.hasErrors()).toBe(true);
    expect(checker.getIssues().some((i) => i.key === "JWT_SECRET")).toBe(true);
  });

  it("rejects trailing slashes on URL settings", () => {
    const checker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      FRONTEND_URL: "https://certs.example.com/",
    });
    checker.check();

    expect(checker.hasErrors()).toBe(true);
    expect(
      checker.getIssues().some((i) => i.key === "FRONTEND_URL" && i.message.includes("trailing slash")),
    ).toBe(true);
  });

  it("requires Stripe keys only when BILLING_ENABLED=true", () => {
    const checker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      BILLING_ENABLED: "true",
    });
    checker.check();

    expect(checker.hasErrors()).toBe(true);
    const keys = checker.getIssues().map((i) => i.key);
    expect(keys).toContain("STRIPE_SECRET_KEY");
    expect(keys).toContain("STRIPE_WEBHOOK_SECRET");
  });

  it("validates S3 credentials when STORAGE_PROVIDER=s3", () => {
    const checker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      STORAGE_PROVIDER: "s3",
    });
    checker.check();

    const keys = checker.getIssues().map((i) => i.key);
    expect(keys).toContain("S3_BUCKET");
    expect(keys).toContain("S3_ACCESS_KEY_ID");
    expect(keys).toContain("S3_SECRET_ACCESS_KEY");
  });

  it("requires GENERIC_OIDC_* settings and validates role when GENERIC_OIDC_ENABLED=true", () => {
    const checker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      GENERIC_OIDC_ENABLED: "true",
      GENERIC_OIDC_ISSUER_URL: "ftp://bad.example.com",
      GENERIC_OIDC_DEFAULT_ROLE: "OWNER",
    });
    checker.check();

    expect(checker.hasErrors()).toBe(true);
    const keys = checker.getIssues().map((i) => i.key);
    expect(keys).toContain("GENERIC_OIDC_ISSUER_URL");
    expect(keys).toContain("GENERIC_OIDC_CLIENT_ID");
    expect(keys).toContain("GENERIC_OIDC_CLIENT_SECRET");
    expect(keys).toContain("GENERIC_OIDC_DEFAULT_ROLE");
  });

  it("accepts a valid GENERIC_OIDC_ENABLED=true configuration", () => {
    const checker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      GENERIC_OIDC_ENABLED: "true",
      GENERIC_OIDC_ISSUER_URL: "https://auth.example.com/application/o/credify/",
      GENERIC_OIDC_CLIENT_ID: "credify-client",
      GENERIC_OIDC_CLIENT_SECRET: "credify-client-secret",
      GENERIC_OIDC_DEFAULT_ROLE: "VIEWER",
    });
    const issues = checker.check();

    expect(issues).toEqual([]);
    expect(checker.hasErrors()).toBe(false);
  });

  it("flags mismatched Google and GitHub OAuth client ID/secret pairs", () => {
    const checker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      GOOGLE_CLIENT_ID: "google-id-only",
      GITHUB_CLIENT_SECRET: "github-secret-only",
    });
    checker.check();

    expect(checker.hasErrors()).toBe(true);
    const keys = checker.getIssues().map((i) => i.key);
    expect(keys).toContain("GOOGLE_CLIENT_SECRET");
    expect(keys).toContain("GITHUB_CLIENT_ID");
  });
});
