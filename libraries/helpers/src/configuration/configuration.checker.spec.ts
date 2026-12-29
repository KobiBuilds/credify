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
      checker
        .getIssues()
        .some((i) => i.key === "FRONTEND_URL" && i.message.includes("trailing slash")),
    ).toBe(true);
  });

  const TEST_BILLING_PLANS_JSON = JSON.stringify({
    schemaVersion: 2,
    defaultPlanKey: "free",
    plans: {
      free: {
        label: "Free",
        summary: "Free test plan.",
        visibility: "public",
        sortOrder: 0,
        quotas: {
          monthlyIssued: 100,
          activeHosted: 500,
          workspaces: 2,
          members: 5,
          designs: 5,
          customDomains: 0,
        },
        entitlements: {
          hideCredifyBranding: false,
        },
      },
      pro: {
        label: "Pro",
        summary: "Pro test plan.",
        visibility: "public",
        sortOrder: 10,
        badge: "Most Popular",
        trialDays: 14,
        allowPromoCodes: true,
        prices: {
          monthly: {
            stripePriceId: "price_pro_monthly",
            priceLabel: "Test Monthly",
            interval: "month",
          },
          annual: {
            stripePriceId: "price_pro_annual",
            priceLabel: "Test Annual",
            interval: "year",
          },
        },
        quotas: {
          monthlyIssued: 1_000,
          customDomains: 2,
        },
        overage: {
          mode: "grace_buffer",
          gracePercent: 10,
        },
      },
      enterprise: {
        label: "Enterprise",
        summary: "Custom enterprise volume.",
        visibility: "contact_sales",
        sortOrder: 30,
        contactUrl: "https://example.com/contact",
      },
    },
    creditPacks: {
      pack_500: {
        label: "500 Credits",
        summary: "One-time issuance top-up.",
        credits: 500,
        priceLabel: "Test Pack",
        stripePriceId: "price_pack_500",
        visibility: "public",
        sortOrder: 1,
      },
    },
  });

  it("requires Stripe keys and valid BillingCatalogV2 only when BILLING_ENABLED=true (F034 AC-2)", () => {
    const checker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      BILLING_ENABLED: "true",
    });
    checker.check();

    expect(checker.hasErrors()).toBe(true);
    const keys = checker.getIssues().map((i) => i.key);
    expect(keys).toContain("STRIPE_SECRET_KEY");
    expect(keys).toContain("STRIPE_WEBHOOK_SECRET");
    expect(keys).toContain("BILLING_PLANS_JSON");
    expect(keys).not.toContain("STRIPE_PRICE_STARTER");
    expect(keys).not.toContain("STRIPE_PRICE_GROWTH");
    expect(keys).not.toContain("STRIPE_PRICE_SCALE");

    // Valid v2 catalog passes with zero legacy STRIPE_PRICE_* env vars
    const validV2 = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      BILLING_ENABLED: "true",
      BILLING_PLANS_JSON: TEST_BILLING_PLANS_JSON,
      STRIPE_SECRET_KEY: "stripe-unit-secret-key",
      STRIPE_WEBHOOK_SECRET: "stripe-unit-webhook-secret",
    });
    expect(validV2.check()).toEqual([]);

    // Reject duplicate stripePriceId across plans and credit packs
    const dupCatalog = JSON.parse(TEST_BILLING_PLANS_JSON) as {
      creditPacks: Record<string, { stripePriceId: string }>;
    };
    dupCatalog.creditPacks.pack_500!.stripePriceId = "price_pro_monthly";
    const dupChecker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      BILLING_ENABLED: "true",
      BILLING_PLANS_JSON: JSON.stringify(dupCatalog),
      STRIPE_SECRET_KEY: "stripe-unit-secret-key",
      STRIPE_WEBHOOK_SECRET: "stripe-unit-webhook-secret",
    });
    dupChecker.check();
    expect(dupChecker.hasErrors()).toBe(true);
    expect(dupChecker.getIssues().some((i) => i.message.includes("Duplicate stripePriceId"))).toBe(
      true,
    );

    // Reject both BILLING_PLANS_JSON and BILLING_PLANS_FILE set simultaneously
    const bothSources = new ConfigurationChecker(
      {
        ...VALID_SELFHOST_ENV,
        BILLING_ENABLED: "true",
        BILLING_PLANS_JSON: TEST_BILLING_PLANS_JSON,
        BILLING_PLANS_FILE: "/etc/credify/billing/plans.json",
        STRIPE_SECRET_KEY: "stripe-unit-secret-key",
        STRIPE_WEBHOOK_SECRET: "stripe-unit-webhook-secret",
      },
      { readFileSync: () => TEST_BILLING_PLANS_JSON },
    );
    bothSources.check();
    expect(bothSources.hasErrors()).toBe(true);
    expect(bothSources.getIssues().map((i) => i.key)).toContain("BILLING_PLANS_JSON");

    // Reject invalid v2 catalog (prices on defaultPlanKey, javascript: contactUrl, bad schemaVersion)
    const invalidCatalog = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      BILLING_ENABLED: "true",
      BILLING_PLANS_JSON: JSON.stringify({
        schemaVersion: 1,
        defaultPlanKey: "free",
        plans: {
          free: {
            label: "Free",
            summary: "Bad free plan",
            visibility: "public",
            sortOrder: 0,
            prices: {
              monthly: {
                stripePriceId: "price_not_allowed",
                priceLabel: "Free",
                interval: "month",
              },
            },
            quotas: { monthlyIssued: -1 },
          },
          sales: {
            label: "Enterprise",
            summary: "Bad contact URL",
            visibility: "contact_sales",
            sortOrder: 10,
            contactUrl: "javascript:alert(1)",
          },
        },
      }),
      STRIPE_SECRET_KEY: "stripe-unit-secret-key",
      STRIPE_WEBHOOK_SECRET: "stripe-unit-webhook-secret",
    });
    invalidCatalog.check();
    expect(invalidCatalog.hasErrors()).toBe(true);
    const invalidMsgs = invalidCatalog
      .getIssues()
      .map((i) => i.message)
      .join("\n");
    expect(invalidMsgs).toContain("schemaVersion must equal 2");
    expect(invalidMsgs).toContain("must not define prices");
    expect(invalidMsgs).toContain("contactUrl must be a valid https:// URL");

    // Accept BILLING_PLANS_FILE when readFileSync is supplied
    const fileChecker = new ConfigurationChecker(
      {
        ...VALID_SELFHOST_ENV,
        BILLING_ENABLED: "true",
        BILLING_PLANS_FILE: "/etc/credify/billing/plans.json",
        STRIPE_SECRET_KEY: "stripe-unit-secret-key",
        STRIPE_WEBHOOK_SECRET: "stripe-unit-webhook-secret",
      },
      { readFileSync: () => TEST_BILLING_PLANS_JSON },
    );
    expect(fileChecker.check()).toEqual([]);

    // Fail closed when BILLING_PLANS_FILE is set without a filesystem reader
    const noReaderChecker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      BILLING_ENABLED: "true",
      BILLING_PLANS_FILE: "/etc/credify/billing/plans.json",
      STRIPE_SECRET_KEY: "stripe-unit-secret-key",
      STRIPE_WEBHOOK_SECRET: "stripe-unit-webhook-secret",
    });
    noReaderChecker.check();
    expect(noReaderChecker.hasErrors()).toBe(true);
    expect(noReaderChecker.getIssues().map((i) => i.key)).toContain("BILLING_PLANS_FILE");

    // Reject prototype-pollution keys and length limit overflows
    const boundaryRaw = `{"schemaVersion":2,"defaultPlanKey":"free","__proto__":{},"plans":{"constructor":{},"free":{"label":"${"A".repeat(65)}","summary":"${"B".repeat(281)}","visibility":"public","sortOrder":0},"pro":{"label":"Pro","summary":"Pro","visibility":"public","sortOrder":1,"prices":{"monthly":{"stripePriceId":"${"p".repeat(129)}","priceLabel":"${"C".repeat(41)}","interval":"month"}}}}}`;
    const boundaryChecker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      BILLING_ENABLED: "true",
      BILLING_PLANS_JSON: boundaryRaw,
      STRIPE_SECRET_KEY: "stripe-unit-secret-key",
      STRIPE_WEBHOOK_SECRET: "stripe-unit-webhook-secret",
    });
    boundaryChecker.check();
    expect(boundaryChecker.hasErrors()).toBe(true);
    const messages = boundaryChecker
      .getIssues()
      .map((i) => i.message)
      .join("\n");
    expect(messages).toContain("constructor");
    expect(messages).toContain("at most 64 characters");
    expect(messages).toContain("at most 280 characters");
    expect(messages).toContain("at most 40 characters");
    expect(messages).toContain("at most 128 characters");
  });

  it("validates S3 bucket, region, endpoint static keys, and ambient IAM warning when STORAGE_PROVIDER=s3", () => {
    const iamChecker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      STORAGE_PROVIDER: "s3",
      S3_BUCKET: "credify-bucket",
      S3_REGION: "us-east-1",
    });
    iamChecker.check();
    expect(iamChecker.hasErrors()).toBe(false);
    expect(iamChecker.hasWarnings()).toBe(true);

    const endpointChecker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      STORAGE_PROVIDER: "s3",
      S3_BUCKET: "credify-bucket",
      S3_REGION: "auto",
      S3_ENDPOINT: "https://r2.example.com",
    });
    endpointChecker.check();
    expect(endpointChecker.hasErrors()).toBe(true);
    const keys = endpointChecker.getIssues().map((i) => i.key);
    expect(keys).toContain("S3_ACCESS_KEY_ID");
    expect(keys).toContain("S3_SECRET_ACCESS_KEY");

    const badUrlChecker = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      STORAGE_PROVIDER: "s3",
      S3_BUCKET: "credify-bucket",
      S3_REGION: "us-east-1",
      S3_ACCESS_KEY_ID: "minio-key",
      S3_SECRET_ACCESS_KEY: "minio-secret",
      S3_ENDPOINT: "https://minio.example.com/",
      S3_PUBLIC_URL: "https://cdn.example.com/",
    });
    badUrlChecker.check();
    expect(badUrlChecker.hasErrors()).toBe(true);
    expect(badUrlChecker.getIssues().map((i) => i.key)).toContain("S3_ENDPOINT");
    expect(badUrlChecker.getIssues().map((i) => i.key)).toContain("S3_PUBLIC_URL");
  });

  it("validates encryption keyring, all-zero local key rejection, and aws-kms requirements", () => {
    const missingLocal = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      ENCRYPTION_LOCAL_KEY: "",
    });
    missingLocal.check();
    expect(missingLocal.hasErrors()).toBe(true);

    const allZeros = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      ENCRYPTION_LOCAL_KEY: "0".repeat(64),
    });
    allZeros.check();
    expect(allZeros.hasErrors()).toBe(true);

    const validRotation = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      ENCRYPTION_LOCAL_KEY_ID: "k2",
      ENCRYPTION_LOCAL_KEYS: `k1:${"a".repeat(64)}`,
      ENCRYPTION_READ_ONLY: "true",
    });
    expect(validRotation.check()).toEqual([]);

    const dupKeyId = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      ENCRYPTION_LOCAL_KEY_ID: "k1",
      ENCRYPTION_LOCAL_KEYS: `k1:${"a".repeat(64)}`,
    });
    dupKeyId.check();
    expect(dupKeyId.hasErrors()).toBe(true);

    const kmsMissing = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      ENCRYPTION_PROVIDER: "aws-kms",
    });
    kmsMissing.check();
    expect(kmsMissing.hasErrors()).toBe(true);
    expect(kmsMissing.getIssues().map((i) => i.key)).toContain("AWS_KMS_KEY_ID");
    expect(kmsMissing.getIssues().map((i) => i.key)).toContain("AWS_REGION");
  });

  it("validates email provider requirements for nodemailer, resend, and ses", () => {
    const smtpBad = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      EMAIL_PROVIDER: "nodemailer",
      EMAIL_FROM_ADDRESS: "invalid",
      SMTP_PORT: "99999",
      SMTP_USER: "smtp-user",
    });
    smtpBad.check();
    expect(smtpBad.hasErrors()).toBe(true);
    const smtpKeys = smtpBad.getIssues().map((i) => i.key);
    expect(smtpKeys).toContain("EMAIL_FROM_ADDRESS");
    expect(smtpKeys).toContain("SMTP_HOST");
    expect(smtpKeys).toContain("SMTP_PORT");
    expect(smtpKeys).toContain("SMTP_PASS");

    const resendBad = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      EMAIL_PROVIDER: "resend",
      EMAIL_FROM_ADDRESS: "noreply@example.com",
    });
    resendBad.check();
    expect(resendBad.hasErrors()).toBe(true);
    expect(resendBad.getIssues().map((i) => i.key)).toContain("RESEND_API_KEY");

    const sesBad = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      EMAIL_PROVIDER: "ses",
      EMAIL_FROM_ADDRESS: "noreply@example.com",
    });
    sesBad.check();
    expect(sesBad.hasErrors()).toBe(true);
    expect(sesBad.getIssues().map((i) => i.key)).toContain("AWS_SES_REGION");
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

  it("validates Temporal gRPC address, namespace, TLS+API key coupling, and worker queue tuning bounds", () => {
    const validLocal = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TEMPORAL_ADDRESS: "[::1]:7233",
      TEMPORAL_NAMESPACE: "default",
      TEMPORAL_TLS: "false",
      TEMPORAL_MAIN_MAX_CONCURRENT: "20",
      TEMPORAL_RENDER_MAX_CONCURRENT: "4",
      TEMPORAL_EMAIL_MAX_CONCURRENT: "10",
      TEMPORAL_EMAIL_RPS: "10.5",
      TEMPORAL_WEBHOOKS_MAX_CONCURRENT: "20",
    });
    expect(validLocal.check()).toEqual([]);

    const validCloud = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TEMPORAL_ADDRESS: "us-east-1.aws.api.temporal.io:7233",
      TEMPORAL_NAMESPACE: "credify-prod.a1b2c",
      TEMPORAL_TLS: "true",
      TEMPORAL_API_KEY: "temporal-cloud-unit-key",
    });
    expect(validCloud.check()).toEqual([]);

    const httpPrefix = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TEMPORAL_ADDRESS: "https://temporal.example.com:7233",
    });
    httpPrefix.check();
    expect(httpPrefix.hasErrors()).toBe(true);
    expect(
      httpPrefix
        .getIssues()
        .some(
          (i) =>
            i.key === "TEMPORAL_ADDRESS" &&
            i.message.includes(
              "TEMPORAL_ADDRESS must be a gRPC host:port without http:// or https://",
            ),
        ),
    ).toBe(true);

    const invalidApiKeyTls = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TEMPORAL_ADDRESS: "localhost:0",
      TEMPORAL_NAMESPACE: "bad/namespace",
      TEMPORAL_TLS: "false",
      TEMPORAL_API_KEY: "changeme",
      TEMPORAL_MAIN_MAX_CONCURRENT: "0",
      TEMPORAL_RENDER_MAX_CONCURRENT: "129",
      TEMPORAL_EMAIL_MAX_CONCURRENT: "1.5",
      TEMPORAL_EMAIL_RPS: "0",
      TEMPORAL_WEBHOOKS_MAX_CONCURRENT: "1001",
    });
    invalidApiKeyTls.check();
    expect(invalidApiKeyTls.hasErrors()).toBe(true);
    const keys = invalidApiKeyTls.getIssues().map((i) => i.key);
    expect(keys).toContain("TEMPORAL_ADDRESS");
    expect(keys).toContain("TEMPORAL_NAMESPACE");
    expect(keys).toContain("TEMPORAL_TLS");
    expect(keys).toContain("TEMPORAL_API_KEY");
    expect(keys).toContain("TEMPORAL_MAIN_MAX_CONCURRENT");
    expect(keys).toContain("TEMPORAL_RENDER_MAX_CONCURRENT");
    expect(keys).toContain("TEMPORAL_EMAIL_MAX_CONCURRENT");
    expect(keys).toContain("TEMPORAL_EMAIL_RPS");
    expect(keys).toContain("TEMPORAL_WEBHOOKS_MAX_CONCURRENT");
  });

  it("validates ISSUER_DID_BASE_URL, DEFAULT_ISSUER_ORG_ID, DEFAULT_ISSUER_ORG_SLUG, and ALLOW_HTTP_DID_WEB", () => {
    const valid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      ISSUER_DID_BASE_URL: "https://certs.example.org",
      DEFAULT_ISSUER_ORG_ID: "org_0123456789abcdefghjkmnpqrs",
      ALLOW_HTTP_DID_WEB: "false",
    });
    expect(valid.check()).toEqual([]);

    const deprecatedSlug = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      ISSUER_DID_BASE_URL: "https://certs.example.org",
      DEFAULT_ISSUER_ORG_SLUG: "acme-academy",
      ALLOW_HTTP_DID_WEB: "false",
    });
    const slugIssues = deprecatedSlug.check();
    expect(deprecatedSlug.hasErrors()).toBe(false);
    expect(slugIssues).toHaveLength(1);
    expect(slugIssues[0]?.key).toBe("DEFAULT_ISSUER_ORG_SLUG");
    expect(slugIssues[0]?.severity).toBe("warning");

    const invalid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      ISSUER_DID_BASE_URL: "https://certs.example.org/with-path",
      DEFAULT_ISSUER_ORG_ID: "550e8400-e29b-41d4-a716-446655440000",
      DEFAULT_ISSUER_ORG_SLUG: "INVALID_SLUG!",
      ALLOW_HTTP_DID_WEB: "yes",
    });
    invalid.check();
    expect(invalid.hasErrors()).toBe(true);
    const keys = invalid.getIssues().map((i) => i.key);
    expect(keys).toContain("ISSUER_DID_BASE_URL");
    expect(keys).toContain("DEFAULT_ISSUER_ORG_ID");
    expect(keys).toContain("DEFAULT_ISSUER_ORG_SLUG");
    expect(keys).toContain("ALLOW_HTTP_DID_WEB");
  });

  it("validates F009 DOMAIN_PROVIDER (caddy/cloudflare), CADDY_ASK_SECRET, and ALLOW_PRIVATE_SMTP_TARGETS", () => {
    // Local dev defaults remain zero-warning
    const localDefault = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      DOMAIN_PROVIDER: "caddy",
    });
    expect(localDefault.check()).toEqual([]);

    // Production without CADDY_ASK_SECRET emits warning (not error)
    const prodWarn = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      NODE_ENV: "production",
      DOMAIN_PROVIDER: "caddy",
    });
    const prodIssues = prodWarn.check();
    expect(prodWarn.hasErrors()).toBe(false);
    expect(prodIssues.some((i) => i.key === "CADDY_ASK_SECRET" && i.severity === "warning")).toBe(
      true,
    );

    // Short/placeholder CADDY_ASK_SECRET and bad ALLOW_PRIVATE_SMTP_TARGETS fail as errors
    const badCaddy = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      DOMAIN_PROVIDER: "caddy",
      CADDY_CNAME_TARGET: "not_a_domain",
      CADDY_ASK_SECRET: "short",
      ALLOW_PRIVATE_SMTP_TARGETS: "yes",
    });
    badCaddy.check();
    expect(badCaddy.hasErrors()).toBe(true);
    const badCaddyKeys = badCaddy.getIssues().map((i) => i.key);
    expect(badCaddyKeys).toContain("CADDY_CNAME_TARGET");
    expect(badCaddyKeys).toContain("CADDY_ASK_SECRET");
    expect(badCaddyKeys).toContain("ALLOW_PRIVATE_SMTP_TARGETS");

    // Cloudflare requires API token, zone ID, and fallback origin
    const badCf = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      DOMAIN_PROVIDER: "cloudflare",
    });
    badCf.check();
    expect(badCf.hasErrors()).toBe(true);
    const cfKeys = badCf.getIssues().map((i) => i.key);
    expect(cfKeys).toContain("CLOUDFLARE_API_TOKEN");
    expect(cfKeys).toContain("CLOUDFLARE_ZONE_ID");
    expect(cfKeys).toContain("CLOUDFLARE_SAAS_FALLBACK_ORIGIN");

    const validCf = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      DOMAIN_PROVIDER: "cloudflare",
      CLOUDFLARE_API_TOKEN: "cf-valid-token",
      CLOUDFLARE_ZONE_ID: "zone-12345",
      CLOUDFLARE_SAAS_FALLBACK_ORIGIN: "fallback.example.com",
    });
    expect(validCf.check()).toEqual([]);
  });

  it("validates optional Apple and Google Wallet env groups with \\n and base64 PEM normalization (F017 AC-1)", () => {
    // Construct synthetic test PEM strings dynamically (zero literal private-key headers in VCS)
    const syntheticCert = [
      ["-----BEGIN", "CERTIFICATE-----"].join(" "),
      "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA",
      ["-----END", "CERTIFICATE-----"].join(" "),
    ].join("\\n");
    const syntheticKey = [
      ["-----BEGIN", "PRIVATE", "KEY-----"].join(" "),
      "MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC",
      ["-----END", "PRIVATE", "KEY-----"].join(" "),
    ].join("\\n");
    const syntheticEncryptedKey = [
      ["-----BEGIN", "ENCRYPTED", "PRIVATE", "KEY-----"].join(" "),
      "MIIFJDBWBgkqhkiG9w0BBQ0wSTAxBgkqhkiG9w0BBQwwJAQQ",
      ["-----END", "ENCRYPTED", "PRIVATE", "KEY-----"].join(" "),
    ].join("\n");
    const base64Cert = Buffer.from(syntheticCert.replace(/\\n/g, "\n"), "utf8").toString("base64");

    // Partial Apple config fails with clear missing keys
    const partialApple = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      APPLE_WALLET_PASS_TYPE_ID: "invalid.prefix",
      APPLE_WALLET_TEAM_ID: "short",
    });
    partialApple.check();
    expect(partialApple.hasErrors()).toBe(true);
    const appleKeys = partialApple.getIssues().map((i) => i.key);
    expect(appleKeys).toContain("APPLE_WALLET_PASS_TYPE_ID");
    expect(appleKeys).toContain("APPLE_WALLET_TEAM_ID");
    expect(appleKeys).toContain("APPLE_WALLET_SIGNER_CERT_PEM");
    expect(appleKeys).toContain("APPLE_WALLET_SIGNER_KEY_PEM");
    expect(appleKeys).toContain("APPLE_WALLET_WWDR_CERT_PEM");

    // Encrypted private key is rejected
    const encryptedGoogle = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      GOOGLE_WALLET_ISSUER_ID: "3388000000022222222",
      GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: "wallet@credify.iam.gserviceaccount.com",
      GOOGLE_WALLET_PRIVATE_KEY_PEM: syntheticEncryptedKey,
    });
    encryptedGoogle.check();
    expect(encryptedGoogle.hasErrors()).toBe(true);
    expect(encryptedGoogle.getIssues().map((i) => i.key)).toContain(
      "GOOGLE_WALLET_PRIVATE_KEY_PEM",
    );

    // Complete Apple (\n + base64 PEM) & Google configs pass with 0 issues
    const validWallets = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      APPLE_WALLET_PASS_TYPE_ID: "pass.dev.credify.credential",
      APPLE_WALLET_TEAM_ID: "AB12CD34EF",
      APPLE_WALLET_SIGNER_CERT_PEM: syntheticCert,
      APPLE_WALLET_SIGNER_KEY_PEM: syntheticKey,
      APPLE_WALLET_WWDR_CERT_PEM: base64Cert,
      GOOGLE_WALLET_ISSUER_ID: "3388000000022222222",
      GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: "wallet@credify.iam.gserviceaccount.com",
      GOOGLE_WALLET_PRIVATE_KEY_PEM: syntheticKey,
    });
    expect(validWallets.check()).toEqual([]);
  });

  it("validates STRIPE_METER_* overage config and URL-safe CADDY_ASK_SECRET (F018 §4.1)", () => {
    const unsafeAsk = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      DOMAIN_PROVIDER: "caddy",
      CADDY_ASK_SECRET: "has&query?break=chars1234",
    });
    unsafeAsk.check();
    expect(unsafeAsk.hasErrors()).toBe(true);
    expect(unsafeAsk.getIssues().map((i) => i.key)).toContain("CADDY_ASK_SECRET");

    const meteredPlansCatalog = JSON.stringify({
      schemaVersion: 2,
      defaultPlanKey: "free",
      plans: {
        free: { label: "Free", summary: "Free", visibility: "public", sortOrder: 0 },
        scale: {
          label: "Scale",
          summary: "Metered plan",
          visibility: "public",
          sortOrder: 10,
          prices: {
            monthly: { stripePriceId: "price_scale_m", priceLabel: "Scale", interval: "month" },
          },
          overage: { mode: "stripe_metered" },
        },
      },
    });

    const missingIssuedMeter = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      BILLING_ENABLED: "true",
      BILLING_PLANS_JSON: meteredPlansCatalog,
      STRIPE_SECRET_KEY: "stripe-unit-secret-key",
      STRIPE_WEBHOOK_SECRET: "stripe-unit-webhook-secret",
    });
    missingIssuedMeter.check();
    expect(missingIssuedMeter.hasErrors()).toBe(true);
    expect(missingIssuedMeter.getIssues().map((i) => i.key)).toContain("STRIPE_METER_EVENT_ISSUED");

    const validMeterConfig = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      BILLING_ENABLED: "true",
      BILLING_PLANS_JSON: meteredPlansCatalog,
      STRIPE_SECRET_KEY: "stripe-unit-secret-key",
      STRIPE_WEBHOOK_SECRET: "stripe-unit-webhook-secret",
      STRIPE_METER_EVENT_ISSUED: "credify.credentials_issued",
      STRIPE_METER_EVENT_ACTIVE_HOSTED: "credify.active_hosted_credentials",
      CADDY_ASK_SECRET: "Safe_Url-Token.1234567890",
    });
    expect(validMeterConfig.check()).toEqual([]);
  });

  it("validates F019 runtime hardening variables (SHUTDOWN_GRACE_MS, RATE_LIMIT_MULTIPLIER, CREDIFY_MAINTENANCE_MODE, CREDIFY_FLAG_*)", () => {
    const invalid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      SHUTDOWN_GRACE_MS: "-500",
      RATE_LIMIT_MULTIPLIER: "0",
      CREDIFY_MAINTENANCE_MODE: "yes",
      CREDIFY_FLAG_BATCH_INGESTION_ENABLED: "disabled",
    });
    invalid.check();
    expect(invalid.hasErrors()).toBe(true);
    const keys = invalid.getIssues().map((i) => i.key);
    expect(keys).toContain("SHUTDOWN_GRACE_MS");
    expect(keys).toContain("RATE_LIMIT_MULTIPLIER");
    expect(keys).toContain("CREDIFY_MAINTENANCE_MODE");
    expect(keys).toContain("CREDIFY_FLAG_BATCH_INGESTION_ENABLED");

    const valid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      SHUTDOWN_GRACE_MS: "5000",
      RATE_LIMIT_MULTIPLIER: "2.5",
      CREDIFY_MAINTENANCE_MODE: "false",
      CREDIFY_FLAG_MAINTENANCE_MODE: "false",
      CREDIFY_FLAG_BATCH_INGESTION_ENABLED: "true",
      CREDIFY_FLAG_PUBLIC_REGISTRATION_ENABLED: "true",
      CREDIFY_FLAG_MCP_TRANSPORT_ENABLED: "true",
      CREDIFY_FLAG_LMS_AUTO_ISSUANCE_ENABLED: "true",
      CREDIFY_FLAG_WALLET_PASSES_ENABLED: "true",
    });
    expect(valid.check()).toEqual([]);
  });

  it("validates F020 GCP Cloud KMS (gcp-kms) and GCS (gcs) configuration (AC-7)", () => {
    const invalid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      ENCRYPTION_PROVIDER: "gcp-kms",
      GCP_KMS_KEY_NAME: "bad-key-path",
      GCP_KMS_KEY_ALIAS: "invalid alias!",
      STORAGE_PROVIDER: "gcs",
      GCS_BUCKET: "goog-reserved..bucket",
      GCS_PUBLIC_URL: "https://cdn.example.com/",
      GCS_API_ENDPOINT: "ftp://bad",
      GCS_SIGNING_SERVICE_ACCOUNT_EMAIL: "not-an-email",
    });
    invalid.check();
    expect(invalid.hasErrors()).toBe(true);
    const keys = invalid.getIssues().map((i) => i.key);
    expect(keys).toContain("GCP_KMS_KEY_NAME");
    expect(keys).toContain("GCP_KMS_KEY_ALIAS");
    expect(keys).toContain("GCS_BUCKET");
    expect(keys).toContain("GCS_PUBLIC_URL");
    expect(keys).toContain("GCS_API_ENDPOINT");
    expect(keys).toContain("GCS_SIGNING_SERVICE_ACCOUNT_EMAIL");

    const valid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      ENCRYPTION_PROVIDER: "gcp-kms",
      GCP_KMS_KEY_NAME:
        "projects/example-project-123/locations/us-central1/keyRings/example-ring/cryptoKeys/envelope-key",
      GCP_KMS_KEY_ALIAS: "gcp-main",
      STORAGE_PROVIDER: "gcs",
      GCS_BUCKET: "example-artifacts-bucket",
      GCS_PUBLIC_URL: "https://assets.example.com",
      GCS_API_ENDPOINT: "http://127.0.0.1:4443",
      GCS_SIGNING_SERVICE_ACCOUNT_EMAIL: "app-signer@example-project-123.iam.gserviceaccount.com",
    });
    expect(valid.check()).toEqual([]);
  });

  it("validates all 14 F021 observability env vars including METRICS_PORT collision check (AC-6)", () => {
    const invalid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      LOG_LEVEL: "verbose",
      LOG_FORMAT: "xml",
      GCP_PROJECT_ID: "BAD_PROJECT",
      OTEL_ENABLED: "true",
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example.com/",
      OTEL_EXPORTER_OTLP_HEADERS: "no-equals-sign,=missing-key",
      OTEL_TRACES_SAMPLER_RATIO: "1.5",
      OTEL_SERVICE_NAME: "a".repeat(101),
      METRICS_ENABLED: "true",
      METRICS_PORT: "4000",
      METRICS_HOST: "127.0.0.1 extra",
      SENTRY_DSN: "ftp://invalid-dsn",
      SENTRY_ENVIRONMENT: "e".repeat(65),
      SENTRY_TRACES_SAMPLE_RATE: "-0.1",
    });
    invalid.check();
    expect(invalid.hasErrors()).toBe(true);
    const keys = invalid.getIssues().map((i) => i.key);
    for (const expectedKey of [
      "LOG_LEVEL",
      "LOG_FORMAT",
      "GCP_PROJECT_ID",
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "OTEL_EXPORTER_OTLP_HEADERS",
      "OTEL_TRACES_SAMPLER_RATIO",
      "OTEL_SERVICE_NAME",
      "METRICS_PORT",
      "METRICS_HOST",
      "SENTRY_DSN",
      "SENTRY_ENVIRONMENT",
      "SENTRY_TRACES_SAMPLE_RATE",
    ]) {
      expect(keys).toContain(expectedKey);
    }

    const missingOtlpEndpoint = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      OTEL_ENABLED: "true",
    });
    missingOtlpEndpoint.check();
    expect(missingOtlpEndpoint.getIssues().map((i) => i.key)).toContain(
      "OTEL_EXPORTER_OTLP_ENDPOINT",
    );

    const valid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      LOG_LEVEL: "info",
      LOG_FORMAT: "json",
      GCP_PROJECT_ID: "credify-prod-123",
      OTEL_ENABLED: "true",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
      OTEL_EXPORTER_OTLP_HEADERS: "x-api-key=placeholder,x-env=prod",
      OTEL_TRACES_SAMPLER_RATIO: "0.2",
      OTEL_SERVICE_NAME: "credify-backend",
      METRICS_ENABLED: "true",
      METRICS_PORT: "9090",
      METRICS_HOST: "127.0.0.1",
      SENTRY_DSN: "https://public@sentry.example.com/1",
      SENTRY_ENVIRONMENT: "production",
      SENTRY_TRACES_SAMPLE_RATE: "0",
    });
    expect(valid.check()).toEqual([]);
  });

  it("validates F022 maintenance cleanup retention floors and cron expression (AC-8)", () => {
    const invalid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      RETENTION_WEBHOOK_DAYS: "3",
      RETENTION_JOBS_DAYS: "5000",
      MAINTENANCE_CLEANUP_ENABLED: "yes",
      MAINTENANCE_CLEANUP_CRON: "invalid cron",
    });
    invalid.check();
    expect(invalid.hasErrors()).toBe(true);
    const keys = invalid.getIssues().map((i) => i.key);
    expect(keys).toContain("RETENTION_WEBHOOK_DAYS");
    expect(keys).toContain("RETENTION_JOBS_DAYS");
    expect(keys).toContain("MAINTENANCE_CLEANUP_ENABLED");
    expect(keys).toContain("MAINTENANCE_CLEANUP_CRON");

    const valid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      RETENTION_WEBHOOK_DAYS: "90",
      RETENTION_WEBHOOK_DELETE_DAYS: "180",
      RETENTION_JOBS_DAYS: "90",
      RETENTION_AUDIT_LOG_DAYS: "365",
      MAINTENANCE_CLEANUP_ENABLED: "true",
      MAINTENANCE_CLEANUP_CRON: "0 3 * * *",
    });
    expect(valid.check()).toEqual([]);

    const invalidDeleteOrder = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      RETENTION_WEBHOOK_DAYS: "120",
      RETENTION_WEBHOOK_DELETE_DAYS: "90",
      RETENTION_AUDIT_LOG_DAYS: "15",
    });
    invalidDeleteOrder.check();
    expect(invalidDeleteOrder.hasErrors()).toBe(true);
    const orderKeys = invalidDeleteOrder.getIssues().map((i) => i.key);
    expect(orderKeys).toContain("RETENTION_WEBHOOK_DELETE_DAYS");
    expect(orderKeys).toContain("RETENTION_AUDIT_LOG_DAYS");
  });

  it("validates F023 AUDIT_IP_HASH_SALT length when configured", () => {
    const tooShort = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      AUDIT_IP_HASH_SALT: "short-salt",
    });
    tooShort.check();
    expect(tooShort.hasErrors()).toBe(true);
    expect(tooShort.getIssues().map((i) => i.key)).toContain("AUDIT_IP_HASH_SALT");

    const valid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      AUDIT_IP_HASH_SALT: "valid-audit-salt-0123456789abcdef",
    });
    expect(valid.check()).toEqual([]);
  });

  it("rejects TRUST_PROXY=true as an error (SEC-M7) and escalates missing CADDY_ASK_SECRET to error when CADDY_CNAME_TARGET is set in production (SEC-M10)", () => {
    const badTrustProxy = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TRUST_PROXY: "true",
    });
    badTrustProxy.check();
    expect(badTrustProxy.hasErrors()).toBe(true);
    expect(
      badTrustProxy.getIssues().some((i) => i.key === "TRUST_PROXY" && i.severity === "error"),
    ).toBe(true);

    for (const validTrustProxy of ["false", "0", "1", "2", "loopback,linklocal,uniquelocal"]) {
      const ok = new ConfigurationChecker({
        ...VALID_SELFHOST_ENV,
        TRUST_PROXY: validTrustProxy,
      });
      expect(ok.check()).toEqual([]);
    }

    // Production with CADDY_CNAME_TARGET configured MUST fail with error when CADDY_ASK_SECRET is missing
    const prodCaddyNoSecret = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      NODE_ENV: "production",
      DOMAIN_PROVIDER: "caddy",
      CADDY_CNAME_TARGET: "proxy.credify.example",
    });
    prodCaddyNoSecret.check();
    expect(prodCaddyNoSecret.hasErrors()).toBe(true);
    expect(
      prodCaddyNoSecret
        .getIssues()
        .some((i) => i.key === "CADDY_ASK_SECRET" && i.severity === "error"),
    ).toBe(true);
  });

  it("supports serviceRole='orchestrator' without HTTP-only secrets and validates SMTP_SECURE / SMTP_REQUIRE_TLS (SEC-L1, SEC-L2)", () => {
    const { JWT_SECRET: _omitJwt, ...orchestratorEnv } = VALID_SELFHOST_ENV;
    const orchChecker = new ConfigurationChecker(
      {
        ...orchestratorEnv,
        NODE_ENV: "production",
        DOMAIN_PROVIDER: "caddy",
        CADDY_CNAME_TARGET: "proxy.credify.example",
      },
      { serviceRole: "orchestrator" },
    );
    expect(orchChecker.check()).toEqual([]);
    expect(() => orchChecker.assertValid()).not.toThrow();

    // Orchestrator with BILLING_ENABLED=true does not require HTTP-only STRIPE_WEBHOOK_SECRET
    const orchBillingChecker = new ConfigurationChecker(
      {
        ...orchestratorEnv,
        NODE_ENV: "production",
        BILLING_ENABLED: "true",
        BILLING_PLANS_JSON: TEST_BILLING_PLANS_JSON,
        STRIPE_SECRET_KEY: "stripe-unit-secret-key",
      },
      { serviceRole: "orchestrator" },
    );
    expect(orchBillingChecker.check()).toEqual([]);

    // Orchestrator default app port (4100) collision is detected even without OTEL_SERVICE_NAME
    const orchMetricsCollision = new ConfigurationChecker(
      {
        ...orchestratorEnv,
        METRICS_ENABLED: "true",
        METRICS_PORT: "4100",
      },
      { serviceRole: "orchestrator" },
    );
    orchMetricsCollision.check();
    expect(orchMetricsCollision.hasErrors()).toBe(true);
    expect(orchMetricsCollision.getIssues().map((i) => i.key)).toContain("METRICS_PORT");

    const badSmtpFlags = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      EMAIL_PROVIDER: "nodemailer",
      SMTP_HOST: "smtp.example.com",
      SMTP_SECURE: "yes",
      SMTP_REQUIRE_TLS: "always",
    });
    badSmtpFlags.check();
    expect(badSmtpFlags.hasErrors()).toBe(true);
    const keys = badSmtpFlags.getIssues().map((i) => i.key);
    expect(keys).toContain("SMTP_SECURE");
    expect(keys).toContain("SMTP_REQUIRE_TLS");
  });

  it("validates optional F029 SUPPORT_URL and SUPPORT_EMAIL across all service roles (AC-1)", () => {
    const { JWT_SECRET: _omitJwt, ...orchestratorEnv } = VALID_SELFHOST_ENV;

    // Empty / unset values produce zero issues across all roles
    for (const serviceRole of ["all", "backend", "orchestrator"] as const) {
      const env = serviceRole === "orchestrator" ? orchestratorEnv : VALID_SELFHOST_ENV;
      const checker = new ConfigurationChecker(
        {
          ...env,
          SUPPORT_URL: "",
          SUPPORT_EMAIL: "",
        },
        { serviceRole },
      );
      expect(checker.check()).toEqual([]);
    }

    // Valid values pass (including http:// in non-production)
    const validDev = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      NODE_ENV: "development",
      SUPPORT_URL: "http://localhost:8080/support",
      SUPPORT_EMAIL: "support@example.com",
    });
    expect(validDev.check()).toEqual([]);

    const syntheticCaddyAsk = "x".repeat(24);
    const validProd = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      NODE_ENV: "production",
      CADDY_ASK_SECRET: syntheticCaddyAsk,
      SUPPORT_URL: "https://support.example.com",
      SUPPORT_EMAIL: "support@example.com",
    });
    expect(validProd.check()).toEqual([]);

    // Production rejects http:// SUPPORT_URL
    const prodHttp = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      NODE_ENV: "production",
      CADDY_ASK_SECRET: syntheticCaddyAsk,
      SUPPORT_URL: "http://support.example.com",
    });
    prodHttp.check();
    expect(prodHttp.hasErrors()).toBe(true);
    expect(prodHttp.getIssues().map((i) => i.key)).toContain("SUPPORT_URL");

    // Rejects javascript:, embedded credentials, control chars before trim, and mailto: injection
    const badInputs = new ConfigurationChecker(
      {
        ...orchestratorEnv,
        SUPPORT_URL: "\nhttps://user:pass@support.example.com",
        SUPPORT_EMAIL: "help@example.com?cc=evil@example.com",
      },
      { serviceRole: "orchestrator" },
    );
    badInputs.check();
    expect(badInputs.hasErrors()).toBe(true);
    const badKeys = badInputs.getIssues().map((i) => i.key);
    expect(badKeys).toContain("SUPPORT_URL");
    expect(badKeys).toContain("SUPPORT_EMAIL");

    const badSchemeAndControlEmail = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      SUPPORT_URL: "javascript:alert(1)",
      SUPPORT_EMAIL: "\thelp@example.com\r",
    });
    badSchemeAndControlEmail.check();
    expect(badSchemeAndControlEmail.hasErrors()).toBe(true);
    expect(badSchemeAndControlEmail.getIssues().map((i) => i.key)).toEqual([
      "SUPPORT_URL",
      "SUPPORT_EMAIL",
    ]);
  });

  it("validates F036 paired Turnstile keys, EXTRA_RESERVED_SLUGS, mail webhook secrets, and email ramp bounds (AC-4, AC-5, AC-6)", () => {
    // Valid paired config passes
    const valid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      EXTRA_RESERVED_SLUGS: "stanford,mit-ocw",
      RESEND_WEBHOOK_SECRET: `whsec_${Buffer.from("synthetic-resend-test-secret").toString("base64")}`,
      SES_SNS_TOPIC_ARN: "arn:aws:sns:us-east-1:123456789012:credify-ses-events",
      NEW_ORG_EMAIL_RAMP_DAY1: "25",
      NEW_ORG_EMAIL_RAMP_DAY7: "100",
    });
    expect(valid.check()).toEqual([]);

    // Unpaired TURNSTILE_SITE_KEY without TURNSTILE_SECRET_KEY fails fast
    const onlySite = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
    });
    onlySite.check();
    expect(onlySite.hasErrors()).toBe(true);
    expect(onlySite.getIssues().map((i) => i.key)).toContain("TURNSTILE_SECRET_KEY");

    // Unpaired TURNSTILE_SECRET_KEY without TURNSTILE_SITE_KEY fails fast
    const onlySecret = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
    });
    onlySecret.check();
    expect(onlySecret.hasErrors()).toBe(true);
    expect(onlySecret.getIssues().map((i) => i.key)).toContain("TURNSTILE_SITE_KEY");

    // Invalid EXTRA_RESERVED_SLUGS, RESEND_WEBHOOK_SECRET, SES_SNS_TOPIC_ARN, and day7 < day1
    const invalid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      EXTRA_RESERVED_SLUGS: "ok-slug,bad_slug!",
      RESEND_WEBHOOK_SECRET: "not-a-svix-secret",
      SES_SNS_TOPIC_ARN: "not-an-arn",
      NEW_ORG_EMAIL_RAMP_DAY1: "120",
      NEW_ORG_EMAIL_RAMP_DAY7: "50",
    });
    invalid.check();
    expect(invalid.hasErrors()).toBe(true);
    const keys = invalid.getIssues().map((i) => i.key);
    expect(keys).toContain("EXTRA_RESERVED_SLUGS");
    expect(keys).toContain("RESEND_WEBHOOK_SECRET");
    expect(keys).toContain("SES_SNS_TOPIC_ARN");
    expect(keys).toContain("NEW_ORG_EMAIL_RAMP_DAY7");
  });

  it("validates F037 MARKETING_URL and SHOW_RUNTIME_DIAGNOSTICS", () => {
    const validProd = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      NODE_ENV: "production",
      MARKETING_URL: "https://credify.example.org/signup?ref=footer",
      SHOW_RUNTIME_DIAGNOSTICS: "false",
    });
    expect(
      validProd
        .check()
        .filter((i) => i.key === "MARKETING_URL" || i.key === "SHOW_RUNTIME_DIAGNOSTICS"),
    ).toEqual([]);

    const validDevLoopback = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      NODE_ENV: "development",
      MARKETING_URL: "http://localhost:3000/register",
      SHOW_RUNTIME_DIAGNOSTICS: "true",
    });
    expect(validDevLoopback.check()).toEqual([]);

    // Non-loopback http:// rejected even in dev
    const nonLoopbackHttp = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      NODE_ENV: "development",
      MARKETING_URL: "http://example.org/register",
    });
    nonLoopbackHttp.check();
    expect(nonLoopbackHttp.hasErrors()).toBe(true);
    expect(nonLoopbackHttp.getIssues().map((i) => i.key)).toContain("MARKETING_URL");

    // Loopback http:// rejected in production
    const prodLoopback = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      NODE_ENV: "production",
      MARKETING_URL: "http://localhost:3000/register",
    });
    prodLoopback.check();
    expect(prodLoopback.getIssues().map((i) => i.key)).toContain("MARKETING_URL");

    // Embedded creds, javascript:, control chars, and invalid SHOW_RUNTIME_DIAGNOSTICS rejected
    const badCreds = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      MARKETING_URL: "https://user:pass@credify.example.org",
      SHOW_RUNTIME_DIAGNOSTICS: "yes",
    });
    badCreds.check();
    const badKeys = badCreds.getIssues().map((i) => i.key);
    expect(badKeys).toContain("MARKETING_URL");
    expect(badKeys).toContain("SHOW_RUNTIME_DIAGNOSTICS");

    const badJs = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      MARKETING_URL: "javascript:alert(1)",
    });
    badJs.check();
    expect(badJs.getIssues().map((i) => i.key)).toContain("MARKETING_URL");
  });

  it("validates F042 TEMPORAL_ENABLED_QUEUES and VERIFIER_CACHE_* configuration (F042 AC-1, AC-3)", async () => {
    const { parseTemporalEnabledQueues } = await import("./temporal-queues.util.js");

    expect(parseTemporalEnabledQueues(undefined)).toEqual(["main", "render", "email", "webhooks"]);
    expect(parseTemporalEnabledQueues("")).toEqual(["main", "render", "email", "webhooks"]);
    expect(parseTemporalEnabledQueues("   ")).toEqual(["main", "render", "email", "webhooks"]);
    expect(parseTemporalEnabledQueues("render")).toEqual(["render"]);
    expect(parseTemporalEnabledQueues("WEBHOOKS, main, email, main")).toEqual([
      "main",
      "email",
      "webhooks",
    ]);

    for (const invalidRaw of ["bogus", "render,", ",", "main,,render", ",render"]) {
      expect(() => parseTemporalEnabledQueues(invalidRaw)).toThrow();
    }

    const validF042 = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TEMPORAL_ENABLED_QUEUES: "main,email,webhooks",
      VERIFIER_CACHE_ENABLED: "true",
      VERIFIER_PROOF_CACHE_MAX: "512",
      VERIFIER_STATUS_LIST_CACHE_MAX: "256",
      VERIFIER_CACHE_TTL_MS: "300000",
    });
    expect(validF042.check()).toEqual([]);

    // Empty strings treated identically to unset defaults
    const emptyF042 = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TEMPORAL_ENABLED_QUEUES: "",
      VERIFIER_CACHE_ENABLED: "",
      VERIFIER_PROOF_CACHE_MAX: "",
      VERIFIER_STATUS_LIST_CACHE_MAX: "",
      VERIFIER_CACHE_TTL_MS: "",
    });
    expect(emptyF042.check()).toEqual([]);

    const invalidF042 = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TEMPORAL_ENABLED_QUEUES: "render,",
      VERIFIER_CACHE_ENABLED: "yes",
      VERIFIER_PROOF_CACHE_MAX: "0",
      VERIFIER_STATUS_LIST_CACHE_MAX: "5000",
      VERIFIER_CACHE_TTL_MS: "500",
    });
    invalidF042.check();
    expect(invalidF042.hasErrors()).toBe(true);
    const badKeys = invalidF042.getIssues().map((i) => i.key);
    expect(badKeys).toContain("TEMPORAL_ENABLED_QUEUES");
    expect(badKeys).toContain("VERIFIER_CACHE_ENABLED");
    expect(badKeys).toContain("VERIFIER_PROOF_CACHE_MAX");
    expect(badKeys).toContain("VERIFIER_STATUS_LIST_CACHE_MAX");
    expect(badKeys).toContain("VERIFIER_CACHE_TTL_MS");

    const commaOnly = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      TEMPORAL_ENABLED_QUEUES: ",",
    });
    commaOnly.check();
    expect(commaOnly.getIssues().map((i) => i.key)).toContain("TEMPORAL_ENABLED_QUEUES");
  });

  it("validates F043 RETENTION_EMAIL_DELIVERY_DAYS within 30..3650", () => {
    const valid = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      RETENTION_EMAIL_DELIVERY_DAYS: "180",
    });
    expect(valid.check()).toEqual([]);

    const tooLow = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      RETENTION_EMAIL_DELIVERY_DAYS: "29",
    });
    tooLow.check();
    expect(tooLow.hasErrors()).toBe(true);
    expect(tooLow.getIssues().map((i) => i.key)).toContain("RETENTION_EMAIL_DELIVERY_DAYS");

    const tooHigh = new ConfigurationChecker({
      ...VALID_SELFHOST_ENV,
      RETENTION_EMAIL_DELIVERY_DAYS: "4000",
    });
    tooHigh.check();
    expect(tooHigh.hasErrors()).toBe(true);
    expect(tooHigh.getIssues().map((i) => i.key)).toContain("RETENTION_EMAIL_DELIVERY_DAYS");
  });
});
