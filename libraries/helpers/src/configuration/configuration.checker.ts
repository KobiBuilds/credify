import {
  findCatalogStripeMeteredPlans,
  parseBillingPlansJson,
  type BillingCatalogV2,
} from "../contracts/billing.contracts.js";
import { SLUG_REGEX } from "../contracts/credentials.contracts.js";
import { DOMAIN_HOSTNAME_REGEX } from "../contracts/domains.contracts.js";
import {
  RUNTIME_FLAG_KEYS,
  SAFE_APP_VERSION_REGEX,
  validateMarketingUrl,
  validateSupportEmail,
  validateSupportUrl,
} from "../contracts/runtime.contracts.js";
import { isPrefixedId } from "../utils/prefixed-id.util.js";
import { EXTRA_RESERVED_SLUG_REGEX } from "../utils/reserved-slugs.util.js";
import { parseTemporalEnabledQueues } from "./temporal-queues.util.js";

export type ConfigSeverity = "error" | "warning";

export interface ConfigIssue {
  key: string;
  severity: ConfigSeverity;
  message: string;
}

export type ConfigurationServiceRole = "all" | "backend" | "orchestrator";

export interface ConfigurationCheckerOptions {
  readFileSync?: (filePath: string) => string;
  serviceRole?: ConfigurationServiceRole;
}

const KNOWN_PLACEHOLDER_SECRETS = new Set([
  "replace-with-a-random-32-plus-character-secret-key",
  "changeme",
  "secret",
  "localdevsecretkeychangeinprod123!",
]);

const VALID_STORAGE_PROVIDERS = new Set(["local", "s3", "gcs"]);
const VALID_ENCRYPTION_PROVIDERS = new Set(["local", "aws-kms", "gcp-kms"]);
const VALID_EMAIL_PROVIDERS = new Set(["console", "nodemailer", "resend", "ses"]);
const VALID_DOMAIN_PROVIDERS = new Set(["caddy", "cloudflare"]);
const VALID_GENERIC_OIDC_DEFAULT_ROLES = new Set(["MEMBER", "VIEWER"]);
const VALID_BOOLEAN_STRINGS = new Set(["true", "false"]);
const HEX_64_REGEX = /^[0-9a-fA-F]{64}$/;
const ALL_ZEROS_64_REGEX = /^0{64}$/;
const ENCRYPTION_KEY_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const GCP_KMS_KEY_NAME_REGEX =
  /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/locations\/[a-z0-9-]+\/keyRings\/[a-zA-Z0-9_-]{1,63}\/cryptoKeys\/[a-zA-Z0-9_-]{1,63}$/;
const GCS_BUCKET_NAME_REGEX = /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/;
const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_LOG_LEVELS = new Set(["debug", "info", "warn", "error"]);
const VALID_LOG_FORMATS = new Set(["json", "pretty"]);
const GCP_PROJECT_ID_REGEX = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const TEMPORAL_NAMESPACE_REGEX = /^[a-zA-Z0-9._-]{1,128}$/;
const RESEND_WEBHOOK_SECRET_REGEX = /^whsec_[A-Za-z0-9+/=_-]{16,}$/;
const AWS_SNS_TOPIC_ARN_REGEX = /^arn:aws[a-z-]*:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/;

export class ConfigurationChecker {
  private readonly env: Record<string, string | undefined>;
  private readonly readFileSyncFn?: (filePath: string) => string;
  private readonly serviceRole: ConfigurationServiceRole;
  private readonly issues: ConfigIssue[] = [];

  constructor(
    env: Record<string, string | undefined> = process.env,
    options?: ConfigurationCheckerOptions,
  ) {
    this.env = env;
    this.readFileSyncFn = options?.readFileSync;
    this.serviceRole = options?.serviceRole ?? "all";
  }

  check(): ConfigIssue[] {
    this.issues.length = 0;

    this.checkDatabaseUrl();
    this.checkRedisUrl();
    if (this.serviceRole !== "orchestrator") {
      this.checkJwtSecret();
    }

    this.checkUrl("MAIN_URL", false);
    this.checkUrl("FRONTEND_URL", true);
    this.checkUrl("API_BASE_URL", true);
    this.checkUrl("INTERNAL_API_URL", false);

    this.checkEnum("STORAGE_PROVIDER", VALID_STORAGE_PROVIDERS, false);
    this.checkEnum("ENCRYPTION_PROVIDER", VALID_ENCRYPTION_PROVIDERS, false);
    this.checkEnum("EMAIL_PROVIDER", VALID_EMAIL_PROVIDERS, false);
    this.checkEnum("DOMAIN_PROVIDER", VALID_DOMAIN_PROVIDERS, false);

    this.checkIssuerDid();
    this.checkAuthProviders();
    this.checkProviderRequirements();
    this.checkTemporal();
    this.checkBilling();
    this.checkDigitalWallets();
    this.checkTrustProxy();
    this.checkRuntimeHardening();
    this.checkObservability();
    this.checkSupportChannel();
    this.checkTrustAndDeliverability();

    return this.getIssues();
  }

  hasIssues(): boolean {
    return this.issues.length > 0;
  }

  hasErrors(): boolean {
    return this.issues.some((issue) => issue.severity === "error");
  }

  hasWarnings(): boolean {
    return this.issues.some((issue) => issue.severity === "warning");
  }

  getIssues(): ConfigIssue[] {
    return [...this.issues];
  }

  assertValid(): void {
    const errors = this.issues.filter((i) => i.severity === "error");
    if (errors.length > 0) {
      const formatted = errors.map((e) => `- [${e.key}] ${e.message}`).join("\n");
      throw new Error(`Invalid Credify configuration:\n${formatted}`);
    }
  }

  private get(key: string): string | undefined {
    const value = this.env[key];
    return typeof value === "string" ? value.trim() : undefined;
  }

  private addIssue(key: string, severity: ConfigSeverity, message: string): void {
    this.issues.push({ key, severity, message });
  }

  private checkDatabaseUrl(): void {
    const val = this.get("DATABASE_URL");
    if (!val) {
      this.addIssue("DATABASE_URL", "error", "DATABASE_URL is required.");
      return;
    }

    try {
      const parsed = new URL(val);
      if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
        this.addIssue(
          "DATABASE_URL",
          "error",
          "DATABASE_URL must use postgresql:// or postgres:// scheme.",
        );
      }
    } catch {
      this.addIssue("DATABASE_URL", "error", "DATABASE_URL is not a valid URL.");
    }
  }

  private checkRedisUrl(): void {
    const val = this.get("REDIS_URL");
    if (!val) {
      this.addIssue("REDIS_URL", "error", "REDIS_URL is required.");
      return;
    }

    try {
      const parsed = new URL(val);
      if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
        this.addIssue("REDIS_URL", "error", "REDIS_URL must start with redis:// or rediss://.");
      }
    } catch {
      this.addIssue("REDIS_URL", "error", "REDIS_URL is not a valid URL.");
    }
  }

  private checkJwtSecret(): void {
    const val = this.get("JWT_SECRET");
    if (!val) {
      this.addIssue("JWT_SECRET", "error", "JWT_SECRET is required.");
      return;
    }

    if (KNOWN_PLACEHOLDER_SECRETS.has(val)) {
      this.addIssue(
        "JWT_SECRET",
        "error",
        "JWT_SECRET uses an insecure placeholder value. Generate a unique secret.",
      );
      return;
    }

    if (val.length < 32) {
      this.addIssue("JWT_SECRET", "error", "JWT_SECRET must be at least 32 characters long.");
    }
  }

  private checkUrl(key: string, required: boolean): void {
    const val = this.get(key);
    if (!val) {
      if (required) {
        this.addIssue(key, "error", `${key} is required.`);
      }
      return;
    }

    try {
      const parsed = new URL(val);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        this.addIssue(key, "error", `${key} must use http:// or https://.`);
      }
    } catch {
      this.addIssue(key, "error", `${key} is not a valid URL.`);
      return;
    }

    if (val.endsWith("/")) {
      this.addIssue(key, "error", `${key} must not end with a trailing slash.`);
    }
  }

  private checkEnum(key: string, allowed: Set<string>, required: boolean): void {
    const val = this.get(key);
    if (!val) {
      if (required) {
        this.addIssue(key, "error", `${key} is required.`);
      }
      return;
    }

    if (!allowed.has(val)) {
      this.addIssue(
        key,
        "error",
        `${key}="${val}" is invalid. Allowed values: ${Array.from(allowed).join(", ")}.`,
      );
    }
  }

  private checkIssuerDid(): void {
    const didBaseUrl = this.get("ISSUER_DID_BASE_URL");
    if (didBaseUrl) {
      if (didBaseUrl.endsWith("/")) {
        this.addIssue(
          "ISSUER_DID_BASE_URL",
          "error",
          "ISSUER_DID_BASE_URL must not end with a trailing slash.",
        );
      } else {
        try {
          const parsed = new URL(didBaseUrl);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            this.addIssue(
              "ISSUER_DID_BASE_URL",
              "error",
              "ISSUER_DID_BASE_URL must use http:// or https://.",
            );
          } else if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
            this.addIssue(
              "ISSUER_DID_BASE_URL",
              "error",
              "ISSUER_DID_BASE_URL must be a pure origin (scheme + host + optional port) without path or query.",
            );
          }
        } catch {
          this.addIssue("ISSUER_DID_BASE_URL", "error", "ISSUER_DID_BASE_URL is not a valid URL.");
        }
      }
    }

    const defaultOrgId = this.get("DEFAULT_ISSUER_ORG_ID");
    if (defaultOrgId && !isPrefixedId(defaultOrgId, "org")) {
      this.addIssue(
        "DEFAULT_ISSUER_ORG_ID",
        "error",
        'DEFAULT_ISSUER_ORG_ID must be a valid prefixed organization ID ("org_<26-char Base32 UUIDv7>").',
      );
    }

    const defaultOrgSlug = this.get("DEFAULT_ISSUER_ORG_SLUG");
    if (defaultOrgSlug) {
      if (!SLUG_REGEX.test(defaultOrgSlug)) {
        this.addIssue(
          "DEFAULT_ISSUER_ORG_SLUG",
          "error",
          "DEFAULT_ISSUER_ORG_SLUG must be 3-63 lowercase alphanumeric characters or hyphens.",
        );
      } else if (!defaultOrgId) {
        this.addIssue(
          "DEFAULT_ISSUER_ORG_SLUG",
          "warning",
          "DEFAULT_ISSUER_ORG_SLUG is deprecated; configure immutable DEFAULT_ISSUER_ORG_ID (org_...) instead.",
        );
      }
    }

    this.checkEnum("ALLOW_HTTP_DID_WEB", VALID_BOOLEAN_STRINGS, false);
    this.checkEnum("ALLOW_PRIVATE_WEBHOOK_TARGETS", VALID_BOOLEAN_STRINGS, false);

    const fontsDir = this.env["FONTS_DIRECTORY"];
    if (typeof fontsDir === "string" && fontsDir.length > 0) {
      if (fontsDir.trim().length === 0 || fontsDir.includes("\0")) {
        this.addIssue(
          "FONTS_DIRECTORY",
          "error",
          "FONTS_DIRECTORY must be a non-empty path without null bytes.",
        );
      }
    }
  }

  private checkProviderRequirements(): void {
    this.checkStorageProvider();
    this.checkEncryptionProvider();
    this.checkEmailProvider();
    this.checkDomainProvider();
  }

  private checkStorageProvider(): void {
    const storage = this.get("STORAGE_PROVIDER") ?? "local";
    if (storage === "gcs") {
      const bucket = this.get("GCS_BUCKET");
      if (!bucket) {
        this.addIssue("GCS_BUCKET", "error", "GCS_BUCKET is required when STORAGE_PROVIDER=gcs.");
      } else if (
        !GCS_BUCKET_NAME_REGEX.test(bucket) ||
        bucket.includes("..") ||
        bucket.startsWith("goog")
      ) {
        this.addIssue(
          "GCS_BUCKET",
          "error",
          'GCS_BUCKET must be 3-63 lowercase letters, digits, dots, hyphens, or underscores without ".." or a "goog" prefix.',
        );
      }

      this.checkUrl("GCS_PUBLIC_URL", false);
      this.checkUrl("GCS_API_ENDPOINT", false);

      const signingSa = this.get("GCS_SIGNING_SERVICE_ACCOUNT_EMAIL");
      if (signingSa && !SIMPLE_EMAIL_REGEX.test(signingSa)) {
        this.addIssue(
          "GCS_SIGNING_SERVICE_ACCOUNT_EMAIL",
          "error",
          "GCS_SIGNING_SERVICE_ACCOUNT_EMAIL must be a valid email address.",
        );
      }
      return;
    }

    if (storage !== "s3") {
      return;
    }

    if (!this.get("S3_BUCKET")) {
      this.addIssue("S3_BUCKET", "error", "S3_BUCKET is required when STORAGE_PROVIDER=s3.");
    }
    if (!this.get("S3_REGION")) {
      this.addIssue("S3_REGION", "error", "S3_REGION is required when STORAGE_PROVIDER=s3.");
    }

    this.checkUrl("S3_ENDPOINT", false);
    this.checkUrl("S3_PUBLIC_URL", false);

    const hasEndpoint = Boolean(this.get("S3_ENDPOINT"));
    const accessKey = this.get("S3_ACCESS_KEY_ID");
    const secretKey = this.get("S3_SECRET_ACCESS_KEY");

    if (accessKey && !secretKey) {
      this.addIssue(
        "S3_SECRET_ACCESS_KEY",
        "error",
        "S3_SECRET_ACCESS_KEY is required when S3_ACCESS_KEY_ID is configured.",
      );
    } else if (!accessKey && secretKey) {
      this.addIssue(
        "S3_ACCESS_KEY_ID",
        "error",
        "S3_ACCESS_KEY_ID is required when S3_SECRET_ACCESS_KEY is configured.",
      );
    } else if (!accessKey && !secretKey) {
      if (hasEndpoint) {
        this.addIssue(
          "S3_ACCESS_KEY_ID",
          "error",
          "S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required when S3_ENDPOINT is configured.",
        );
        this.addIssue(
          "S3_SECRET_ACCESS_KEY",
          "error",
          "S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required when S3_ENDPOINT is configured.",
        );
      } else {
        this.addIssue(
          "S3_ACCESS_KEY_ID",
          "warning",
          "S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are omitted; ambient AWS IAM role credentials will be used.",
        );
      }
    }
  }

  private checkEncryptionProvider(): void {
    this.checkEnum("ENCRYPTION_READ_ONLY", VALID_BOOLEAN_STRINGS, false);

    const encryption = this.get("ENCRYPTION_PROVIDER") ?? "local";
    if (encryption === "local") {
      const localKey = this.get("ENCRYPTION_LOCAL_KEY");
      if (!localKey) {
        this.addIssue(
          "ENCRYPTION_LOCAL_KEY",
          "error",
          "ENCRYPTION_LOCAL_KEY is required when ENCRYPTION_PROVIDER=local.",
        );
      } else if (!HEX_64_REGEX.test(localKey)) {
        this.addIssue(
          "ENCRYPTION_LOCAL_KEY",
          "error",
          "ENCRYPTION_LOCAL_KEY must be 64 hex characters (32 bytes).",
        );
      } else if (ALL_ZEROS_64_REGEX.test(localKey) || KNOWN_PLACEHOLDER_SECRETS.has(localKey)) {
        this.addIssue(
          "ENCRYPTION_LOCAL_KEY",
          "error",
          "ENCRYPTION_LOCAL_KEY must not be all-zeros or a placeholder value.",
        );
      }

      const keyId = this.get("ENCRYPTION_LOCAL_KEY_ID");
      if (keyId && !ENCRYPTION_KEY_ID_REGEX.test(keyId)) {
        this.addIssue(
          "ENCRYPTION_LOCAL_KEY_ID",
          "error",
          "ENCRYPTION_LOCAL_KEY_ID must match /^[a-zA-Z0-9_-]{1,64}$/.",
        );
      }

      const localKeys = this.get("ENCRYPTION_LOCAL_KEYS");
      if (localKeys) {
        const seenIds = new Set<string>();
        const activeId = keyId || "default";
        for (const rawEntry of localKeys.split(",")) {
          const entry = rawEntry.trim();
          if (!entry) {
            this.addIssue(
              "ENCRYPTION_LOCAL_KEYS",
              "error",
              "ENCRYPTION_LOCAL_KEYS must not contain empty comma-separated entries.",
            );
            break;
          }
          const colonIdx = entry.indexOf(":");
          if (colonIdx <= 0) {
            this.addIssue(
              "ENCRYPTION_LOCAL_KEYS",
              "error",
              "Each ENCRYPTION_LOCAL_KEYS entry must use <keyId>:<64hex> format.",
            );
            break;
          }
          const entryKeyId = entry.slice(0, colonIdx).trim();
          const entryHex = entry.slice(colonIdx + 1).trim();
          if (!ENCRYPTION_KEY_ID_REGEX.test(entryKeyId)) {
            this.addIssue(
              "ENCRYPTION_LOCAL_KEYS",
              "error",
              `Invalid keyId "${entryKeyId}" in ENCRYPTION_LOCAL_KEYS.`,
            );
            break;
          }
          if (seenIds.has(entryKeyId) || entryKeyId === activeId) {
            this.addIssue(
              "ENCRYPTION_LOCAL_KEYS",
              "error",
              `Duplicate keyId "${entryKeyId}" in ENCRYPTION_LOCAL_KEYS.`,
            );
            break;
          }
          seenIds.add(entryKeyId);
          if (!HEX_64_REGEX.test(entryHex) || ALL_ZEROS_64_REGEX.test(entryHex)) {
            this.addIssue(
              "ENCRYPTION_LOCAL_KEYS",
              "error",
              `Key "${entryKeyId}" in ENCRYPTION_LOCAL_KEYS must be a non-zero 64-hex string.`,
            );
            break;
          }
        }
      }
    } else if (encryption === "aws-kms") {
      if (!this.get("AWS_KMS_KEY_ID")) {
        this.addIssue(
          "AWS_KMS_KEY_ID",
          "error",
          "AWS_KMS_KEY_ID is required when ENCRYPTION_PROVIDER=aws-kms.",
        );
      }
      if (!this.get("AWS_REGION")) {
        this.addIssue(
          "AWS_REGION",
          "error",
          "AWS_REGION is required when ENCRYPTION_PROVIDER=aws-kms.",
        );
      }
    } else if (encryption === "gcp-kms") {
      const kmsKeyName = this.get("GCP_KMS_KEY_NAME");
      if (!kmsKeyName) {
        this.addIssue(
          "GCP_KMS_KEY_NAME",
          "error",
          "GCP_KMS_KEY_NAME is required when ENCRYPTION_PROVIDER=gcp-kms.",
        );
      } else if (!GCP_KMS_KEY_NAME_REGEX.test(kmsKeyName)) {
        this.addIssue(
          "GCP_KMS_KEY_NAME",
          "error",
          "GCP_KMS_KEY_NAME must match projects/<project>/locations/<location>/keyRings/<ring>/cryptoKeys/<key>.",
        );
      }

      const keyAlias = this.get("GCP_KMS_KEY_ALIAS");
      if (keyAlias && !ENCRYPTION_KEY_ID_REGEX.test(keyAlias)) {
        this.addIssue(
          "GCP_KMS_KEY_ALIAS",
          "error",
          "GCP_KMS_KEY_ALIAS must match /^[a-zA-Z0-9_-]{1,64}$/.",
        );
      }
    }
  }

  private checkEmailProvider(): void {
    const email = this.get("EMAIL_PROVIDER") ?? "console";
    if (email !== "console") {
      const fromAddress = this.get("EMAIL_FROM_ADDRESS");
      if (!fromAddress || !SIMPLE_EMAIL_REGEX.test(fromAddress)) {
        this.addIssue(
          "EMAIL_FROM_ADDRESS",
          "error",
          `A valid EMAIL_FROM_ADDRESS is required for EMAIL_PROVIDER=${email}.`,
        );
      }
    }

    if (email === "resend") {
      if (!this.get("RESEND_API_KEY")) {
        this.addIssue(
          "RESEND_API_KEY",
          "error",
          "RESEND_API_KEY is required for EMAIL_PROVIDER=resend.",
        );
      }
    } else if (email === "nodemailer") {
      if (!this.get("SMTP_HOST")) {
        this.addIssue("SMTP_HOST", "error", "SMTP_HOST is required for EMAIL_PROVIDER=nodemailer.");
      }
      const smtpPortRaw = this.get("SMTP_PORT") ?? "587";
      const smtpPort = Number(smtpPortRaw);
      if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
        this.addIssue(
          "SMTP_PORT",
          "error",
          "SMTP_PORT must be a valid integer between 1 and 65535.",
        );
      }
      this.checkCredentialPair("SMTP_USER", "SMTP_PASS");
      this.checkEnum("SMTP_SECURE", VALID_BOOLEAN_STRINGS, false);
      this.checkEnum("SMTP_REQUIRE_TLS", VALID_BOOLEAN_STRINGS, false);
    } else if (email === "ses") {
      if (!this.get("AWS_SES_REGION") && !this.get("AWS_REGION")) {
        this.addIssue(
          "AWS_SES_REGION",
          "error",
          "AWS_SES_REGION or AWS_REGION is required for EMAIL_PROVIDER=ses.",
        );
      }
    }

    this.checkEnum("ALLOW_PRIVATE_SMTP_TARGETS", VALID_BOOLEAN_STRINGS, false);
  }

  private checkDomainProvider(): void {
    if (this.serviceRole === "orchestrator") {
      return;
    }

    const provider = this.get("DOMAIN_PROVIDER") ?? "caddy";

    if (provider === "cloudflare") {
      if (!this.get("CLOUDFLARE_API_TOKEN")) {
        this.addIssue(
          "CLOUDFLARE_API_TOKEN",
          "error",
          "CLOUDFLARE_API_TOKEN is required when DOMAIN_PROVIDER=cloudflare.",
        );
      }
      if (!this.get("CLOUDFLARE_ZONE_ID")) {
        this.addIssue(
          "CLOUDFLARE_ZONE_ID",
          "error",
          "CLOUDFLARE_ZONE_ID is required when DOMAIN_PROVIDER=cloudflare.",
        );
      }
      const fallbackOrigin = this.get("CLOUDFLARE_SAAS_FALLBACK_ORIGIN");
      if (!fallbackOrigin) {
        this.addIssue(
          "CLOUDFLARE_SAAS_FALLBACK_ORIGIN",
          "error",
          "CLOUDFLARE_SAAS_FALLBACK_ORIGIN is required when DOMAIN_PROVIDER=cloudflare.",
        );
      } else if (!DOMAIN_HOSTNAME_REGEX.test(fallbackOrigin.toLowerCase())) {
        this.addIssue(
          "CLOUDFLARE_SAAS_FALLBACK_ORIGIN",
          "error",
          "CLOUDFLARE_SAAS_FALLBACK_ORIGIN must be a valid FQDN hostname.",
        );
      }
      return;
    }

    const caddyTarget = this.get("CADDY_CNAME_TARGET");
    if (caddyTarget && !DOMAIN_HOSTNAME_REGEX.test(caddyTarget.toLowerCase())) {
      this.addIssue(
        "CADDY_CNAME_TARGET",
        "error",
        "CADDY_CNAME_TARGET must be a valid FQDN hostname.",
      );
    }

    const askSecret = this.get("CADDY_ASK_SECRET");
    if (askSecret) {
      if (KNOWN_PLACEHOLDER_SECRETS.has(askSecret)) {
        this.addIssue(
          "CADDY_ASK_SECRET",
          "error",
          "CADDY_ASK_SECRET must not use a known placeholder value.",
        );
      } else if (!/^[A-Za-z0-9._~-]{16,256}$/.test(askSecret)) {
        this.addIssue(
          "CADDY_ASK_SECRET",
          "error",
          "CADDY_ASK_SECRET must be 16-256 URL-safe characters matching /^[A-Za-z0-9._~-]{16,256}$/.",
        );
      }
    } else {
      const nodeEnv = this.get("NODE_ENV");
      const mainUrl = this.get("MAIN_URL");
      let isNonLocalHttpsMain = false;
      if (mainUrl) {
        try {
          const parsed = new URL(mainUrl);
          isNonLocalHttpsMain =
            parsed.protocol === "https:" &&
            parsed.hostname !== "localhost" &&
            parsed.hostname !== "127.0.0.1" &&
            parsed.hostname !== "[::1]";
        } catch {
          isNonLocalHttpsMain = false;
        }
      }
      if (nodeEnv === "production" && Boolean(caddyTarget)) {
        this.addIssue(
          "CADDY_ASK_SECRET",
          "error",
          "CADDY_ASK_SECRET is required in production when DOMAIN_PROVIDER=caddy and CADDY_CNAME_TARGET is configured.",
        );
      } else if (nodeEnv === "production" || Boolean(caddyTarget) || isNonLocalHttpsMain) {
        this.addIssue(
          "CADDY_ASK_SECRET",
          "warning",
          "CADDY_ASK_SECRET is not configured; /api/domains/caddy/ask fails closed until a shared secret is set.",
        );
      }
    }
  }

  private checkAuthProviders(): void {
    this.checkCredentialPair("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET");
    this.checkCredentialPair("GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET");

    if (this.get("GENERIC_OIDC_ENABLED") === "true") {
      const issuerUrl = this.get("GENERIC_OIDC_ISSUER_URL");
      if (!issuerUrl) {
        this.addIssue(
          "GENERIC_OIDC_ISSUER_URL",
          "error",
          "GENERIC_OIDC_ISSUER_URL is required when GENERIC_OIDC_ENABLED=true.",
        );
      } else {
        try {
          const parsed = new URL(issuerUrl);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            this.addIssue(
              "GENERIC_OIDC_ISSUER_URL",
              "error",
              "GENERIC_OIDC_ISSUER_URL must use http:// or https://.",
            );
          }
        } catch {
          this.addIssue(
            "GENERIC_OIDC_ISSUER_URL",
            "error",
            "GENERIC_OIDC_ISSUER_URL is not a valid URL.",
          );
        }
      }

      if (!this.get("GENERIC_OIDC_CLIENT_ID")) {
        this.addIssue(
          "GENERIC_OIDC_CLIENT_ID",
          "error",
          "GENERIC_OIDC_CLIENT_ID is required when GENERIC_OIDC_ENABLED=true.",
        );
      }
      if (!this.get("GENERIC_OIDC_CLIENT_SECRET")) {
        this.addIssue(
          "GENERIC_OIDC_CLIENT_SECRET",
          "error",
          "GENERIC_OIDC_CLIENT_SECRET is required when GENERIC_OIDC_ENABLED=true.",
        );
      }

      this.checkEnum("GENERIC_OIDC_DEFAULT_ROLE", VALID_GENERIC_OIDC_DEFAULT_ROLES, false);
    }
  }

  private checkCredentialPair(idKey: string, secretKey: string): void {
    const idVal = this.get(idKey);
    const secretVal = this.get(secretKey);

    if (idVal && !secretVal) {
      this.addIssue(secretKey, "error", `${secretKey} is required when ${idKey} is configured.`);
    } else if (!idVal && secretVal) {
      this.addIssue(idKey, "error", `${idKey} is required when ${secretKey} is configured.`);
    }
  }

  private checkBilling(): void {
    if (this.get("BILLING_ENABLED") !== "true") {
      return;
    }

    if (!this.get("STRIPE_SECRET_KEY")) {
      this.addIssue(
        "STRIPE_SECRET_KEY",
        "error",
        "STRIPE_SECRET_KEY is required when BILLING_ENABLED=true.",
      );
    }
    if (this.serviceRole !== "orchestrator" && !this.get("STRIPE_WEBHOOK_SECRET")) {
      this.addIssue(
        "STRIPE_WEBHOOK_SECRET",
        "error",
        "STRIPE_WEBHOOK_SECRET is required when BILLING_ENABLED=true.",
      );
    }

    const plansJson = this.get("BILLING_PLANS_JSON");
    const plansFile = this.get("BILLING_PLANS_FILE");
    let parsedCatalog: BillingCatalogV2 | null = null;

    if (plansJson && plansFile) {
      this.addIssue(
        "BILLING_PLANS_JSON",
        "error",
        "Configure either BILLING_PLANS_JSON or BILLING_PLANS_FILE, not both.",
      );
    } else if (!plansJson && !plansFile) {
      this.addIssue(
        "BILLING_PLANS_JSON",
        "error",
        "BILLING_PLANS_JSON or BILLING_PLANS_FILE is required when BILLING_ENABLED=true.",
      );
    } else if (plansFile) {
      if (plansFile.includes("\0")) {
        this.addIssue(
          "BILLING_PLANS_FILE",
          "error",
          "BILLING_PLANS_FILE must not contain null bytes.",
        );
      } else if (!this.readFileSyncFn) {
        this.addIssue(
          "BILLING_PLANS_FILE",
          "error",
          "Unable to read BILLING_PLANS_FILE because no filesystem reader was supplied to ConfigurationChecker.",
        );
      } else {
        try {
          const fileContents = this.readFileSyncFn(plansFile);
          const result = parseBillingPlansJson(fileContents, "BILLING_PLANS_FILE");
          if (result.ok) {
            parsedCatalog = result.catalog;
          } else {
            for (const err of result.errors) {
              this.addIssue(err.key, "error", err.message);
            }
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          this.addIssue(
            "BILLING_PLANS_FILE",
            "error",
            `Failed to read BILLING_PLANS_FILE "${plansFile}": ${reason}`,
          );
        }
      }
    } else if (plansJson) {
      const result = parseBillingPlansJson(plansJson, "BILLING_PLANS_JSON");
      if (result.ok) {
        parsedCatalog = result.catalog;
      } else {
        for (const err of result.errors) {
          this.addIssue(err.key, "error", err.message);
        }
      }
    }

    const meteredPlans = parsedCatalog ? findCatalogStripeMeteredPlans(parsedCatalog) : [];
    const issuedEvent = this.get("STRIPE_METER_EVENT_ISSUED");
    const activeHostedEvent = this.get("STRIPE_METER_EVENT_ACTIVE_HOSTED");
    const meterEventRegex = /^[a-zA-Z0-9._-]{1,100}$/;

    if (meteredPlans.length > 0 && !issuedEvent) {
      this.addIssue(
        "STRIPE_METER_EVENT_ISSUED",
        "error",
        `STRIPE_METER_EVENT_ISSUED is required when BILLING_ENABLED=true and plan(s) [${meteredPlans.join(", ")}] configure overage.mode="stripe_metered".`,
      );
    }
    if (issuedEvent && !meterEventRegex.test(issuedEvent)) {
      this.addIssue(
        "STRIPE_METER_EVENT_ISSUED",
        "error",
        "STRIPE_METER_EVENT_ISSUED must match /^[a-zA-Z0-9._-]{1,100}$/.",
      );
    }
    if (activeHostedEvent && !meterEventRegex.test(activeHostedEvent)) {
      this.addIssue(
        "STRIPE_METER_EVENT_ACTIVE_HOSTED",
        "error",
        "STRIPE_METER_EVENT_ACTIVE_HOSTED must match /^[a-zA-Z0-9._-]{1,100}$/.",
      );
    }
  }

  private checkTemporal(): void {
    const address = this.get("TEMPORAL_ADDRESS");
    if (address) {
      this.checkTemporalAddress(address);
    }

    const namespace = this.get("TEMPORAL_NAMESPACE");
    if (namespace && !TEMPORAL_NAMESPACE_REGEX.test(namespace)) {
      this.addIssue(
        "TEMPORAL_NAMESPACE",
        "error",
        "TEMPORAL_NAMESPACE must match /^[a-zA-Z0-9._-]{1,128}$/.",
      );
    }

    this.checkEnum("TEMPORAL_TLS", VALID_BOOLEAN_STRINGS, false);

    const apiKey = this.get("TEMPORAL_API_KEY");
    if (apiKey) {
      if (KNOWN_PLACEHOLDER_SECRETS.has(apiKey)) {
        this.addIssue(
          "TEMPORAL_API_KEY",
          "error",
          "TEMPORAL_API_KEY must not use a placeholder value.",
        );
      }
      if (this.get("TEMPORAL_TLS") !== "true") {
        this.addIssue(
          "TEMPORAL_TLS",
          "error",
          'TEMPORAL_TLS must be "true" whenever TEMPORAL_API_KEY is configured.',
        );
      }
    }

    this.checkPositiveIntRange("TEMPORAL_MAIN_MAX_CONCURRENT", 1, 1000);
    this.checkPositiveIntRange("TEMPORAL_RENDER_MAX_CONCURRENT", 1, 128);
    this.checkPositiveIntRange("TEMPORAL_EMAIL_MAX_CONCURRENT", 1, 500);
    this.checkPositiveIntRange("TEMPORAL_WEBHOOKS_MAX_CONCURRENT", 1, 1000);

    const emailRpsRaw = this.get("TEMPORAL_EMAIL_RPS");
    if (emailRpsRaw !== undefined && emailRpsRaw.length > 0) {
      const emailRps = Number(emailRpsRaw);
      if (!Number.isFinite(emailRps) || emailRps <= 0 || emailRps > 1000) {
        this.addIssue(
          "TEMPORAL_EMAIL_RPS",
          "error",
          "TEMPORAL_EMAIL_RPS must be a finite number greater than 0 and at most 1000.",
        );
      }
    }

    const enabledQueuesRaw = this.get("TEMPORAL_ENABLED_QUEUES");
    if (enabledQueuesRaw) {
      try {
        parseTemporalEnabledQueues(enabledQueuesRaw);
      } catch (err) {
        this.addIssue(
          "TEMPORAL_ENABLED_QUEUES",
          "error",
          err instanceof Error ? err.message : "TEMPORAL_ENABLED_QUEUES is invalid.",
        );
      }
    }
  }

  private checkTemporalAddress(address: string): void {
    const lower = address.toLowerCase();
    if (lower.startsWith("http://") || lower.startsWith("https://")) {
      this.addIssue(
        "TEMPORAL_ADDRESS",
        "error",
        "TEMPORAL_ADDRESS must be a gRPC host:port without http:// or https://",
      );
      return;
    }

    if (/\s/.test(address) || address.includes("/")) {
      this.addIssue(
        "TEMPORAL_ADDRESS",
        "error",
        "TEMPORAL_ADDRESS must be in <host>:<port> format without whitespace or path segments.",
      );
      return;
    }

    let host: string;
    let portStr: string;

    if (address.startsWith("[")) {
      const closeBracket = address.indexOf("]:");
      if (closeBracket <= 1) {
        this.addIssue(
          "TEMPORAL_ADDRESS",
          "error",
          "TEMPORAL_ADDRESS IPv6 address must use [<ipv6>]:<port> format.",
        );
        return;
      }
      host = address.slice(1, closeBracket);
      portStr = address.slice(closeBracket + 2);
    } else {
      const firstColon = address.indexOf(":");
      const lastColon = address.lastIndexOf(":");
      if (firstColon <= 0 || firstColon !== lastColon) {
        this.addIssue(
          "TEMPORAL_ADDRESS",
          "error",
          "TEMPORAL_ADDRESS must be in <host>:<port> format (use [<ipv6>]:<port> for IPv6).",
        );
        return;
      }
      host = address.slice(0, lastColon);
      portStr = address.slice(lastColon + 1);
    }

    if (!host || !/^\d+$/.test(portStr)) {
      this.addIssue(
        "TEMPORAL_ADDRESS",
        "error",
        "TEMPORAL_ADDRESS must specify a valid host and numeric port (1-65535).",
      );
      return;
    }

    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      this.addIssue(
        "TEMPORAL_ADDRESS",
        "error",
        "TEMPORAL_ADDRESS port must be an integer between 1 and 65535.",
      );
    }
  }

  private checkPositiveIntRange(key: string, min: number, max: number): void {
    const raw = this.get(key);
    if (!raw) {
      return;
    }

    if (!/^\d+$/.test(raw)) {
      this.addIssue(key, "error", `${key} must be an integer between ${min} and ${max}.`);
      return;
    }

    const num = Number(raw);
    if (!Number.isInteger(num) || num < min || num > max) {
      this.addIssue(key, "error", `${key} must be an integer between ${min} and ${max}.`);
    }
  }

  private checkTrustProxy(): void {
    const raw = this.get("TRUST_PROXY");
    if (!raw) {
      return;
    }

    const lower = raw.toLowerCase();
    if (lower === "false") {
      return;
    }
    if (lower === "true") {
      this.addIssue(
        "TRUST_PROXY",
        "error",
        'TRUST_PROXY="true" trusts all proxies and allows X-Forwarded-For spoofing. Set an explicit hop count (e.g. "1" or "2") or trusted subnet list (e.g. "loopback").',
      );
      return;
    }

    if (/^\d+$/.test(raw)) {
      const hops = Number(raw);
      if (hops >= 0 && hops <= 10) {
        return;
      }
      this.addIssue(
        "TRUST_PROXY",
        "error",
        'TRUST_PROXY hop count must be an integer between 0 and 10 (or "false", "loopback").',
      );
      return;
    }

    const allowedKeywords = new Set(["loopback", "linklocal", "uniquelocal"]);
    const parts = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const valid =
      parts.length > 0 &&
      parts.every(
        (part) =>
          allowedKeywords.has(part.toLowerCase()) || /^[0-9a-fA-F:.]+(?:\/\d{1,3})?$/.test(part),
      );
    if (!valid) {
      this.addIssue(
        "TRUST_PROXY",
        "error",
        'TRUST_PROXY must be "false", a hop count (0..10), or a comma-separated list of Express trust-proxy subnets/IPs (never "true").',
      );
    }
  }

  private normalizePemForValidation(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) {
      return "";
    }
    const unescaped = trimmed
      .replace(/\\r\\n/g, "\n")
      .replace(/\\n/g, "\n")
      .trim();
    if (unescaped.includes("-----BEGIN ")) {
      return unescaped;
    }

    // Attempt pure-JS base64 decoding (browser-safe, zero node:buffer imports)
    const compact = unescaped.replace(/\s+/g, "");
    if (/^[A-Za-z0-9+/=]+$/.test(compact) && compact.length >= 32) {
      try {
        if (typeof atob === "function") {
          const decoded = atob(compact).replace(/\r\n/g, "\n").trim();
          if (decoded.includes("-----BEGIN ")) {
            return decoded;
          }
        }
      } catch {
        // Fall through to unescaped string so validator reports invalid PEM
      }
    }
    return unescaped;
  }

  private validatePemCertificate(key: string, raw: string): void {
    const normalized = this.normalizePemForValidation(raw);
    const certBegin = `${"-----BEGIN "}CERTIFICATE-----`;
    const certEnd = `${"-----END "}CERTIFICATE-----`;
    if (
      KNOWN_PLACEHOLDER_SECRETS.has(normalized.toLowerCase()) ||
      !normalized.includes(certBegin) ||
      !normalized.includes(certEnd)
    ) {
      this.addIssue(
        key,
        "error",
        `${key} must be a valid X.509 PEM certificate (literal newlines, \\n-escaped, or base64-encoded PEM).`,
      );
    }
  }

  private validatePemPrivateKey(key: string, raw: string): void {
    const normalized = this.normalizePemForValidation(raw);
    const encryptedMarker = `${"-----BEGIN "}ENCRYPTED PRIVATE KEY-----`;
    if (normalized.includes(encryptedMarker)) {
      this.addIssue(
        key,
        "error",
        `${key} must not be password-encrypted; supply an unencrypted PKCS#8, PKCS#1, or SEC1 PEM key.`,
      );
      return;
    }

    const validHeaders = [
      `${"-----BEGIN "}PRIVATE KEY-----`,
      `${"-----BEGIN "}RSA PRIVATE KEY-----`,
      `${"-----BEGIN "}EC PRIVATE KEY-----`,
    ];
    const validFooters = [
      `${"-----END "}PRIVATE KEY-----`,
      `${"-----END "}RSA PRIVATE KEY-----`,
      `${"-----END "}EC PRIVATE KEY-----`,
    ];
    const hasHeader = validHeaders.some((marker) => normalized.includes(marker));
    const hasFooter = validFooters.some((marker) => normalized.includes(marker));
    if (KNOWN_PLACEHOLDER_SECRETS.has(normalized.toLowerCase()) || !hasHeader || !hasFooter) {
      this.addIssue(
        key,
        "error",
        `${key} must be a valid unencrypted PEM private key (literal newlines, \\n-escaped, or base64-encoded PEM).`,
      );
    }
  }

  private checkDigitalWallets(): void {
    const applePassTypeId = this.get("APPLE_WALLET_PASS_TYPE_ID");
    const appleTeamId = this.get("APPLE_WALLET_TEAM_ID");
    const appleSignerCert = this.get("APPLE_WALLET_SIGNER_CERT_PEM");
    const appleSignerKey = this.get("APPLE_WALLET_SIGNER_KEY_PEM");
    const appleWwdrCert = this.get("APPLE_WALLET_WWDR_CERT_PEM");

    const appleValues = [
      applePassTypeId,
      appleTeamId,
      appleSignerCert,
      appleSignerKey,
      appleWwdrCert,
    ];
    if (appleValues.some((v) => Boolean(v))) {
      if (!applePassTypeId) {
        this.addIssue(
          "APPLE_WALLET_PASS_TYPE_ID",
          "error",
          "APPLE_WALLET_PASS_TYPE_ID is required when any APPLE_WALLET_* variable is set.",
        );
      } else if (!applePassTypeId.startsWith("pass.") || applePassTypeId.length > 128) {
        this.addIssue(
          "APPLE_WALLET_PASS_TYPE_ID",
          "error",
          'APPLE_WALLET_PASS_TYPE_ID must start with "pass." and be at most 128 characters.',
        );
      }

      if (!appleTeamId) {
        this.addIssue(
          "APPLE_WALLET_TEAM_ID",
          "error",
          "APPLE_WALLET_TEAM_ID is required when any APPLE_WALLET_* variable is set.",
        );
      } else if (!/^[A-Z0-9]{10}$/.test(appleTeamId)) {
        this.addIssue(
          "APPLE_WALLET_TEAM_ID",
          "error",
          "APPLE_WALLET_TEAM_ID must be a 10-character uppercase alphanumeric Apple Team ID.",
        );
      }

      if (!appleSignerCert) {
        this.addIssue(
          "APPLE_WALLET_SIGNER_CERT_PEM",
          "error",
          "APPLE_WALLET_SIGNER_CERT_PEM is required when any APPLE_WALLET_* variable is set.",
        );
      } else {
        this.validatePemCertificate("APPLE_WALLET_SIGNER_CERT_PEM", appleSignerCert);
      }

      if (!appleSignerKey) {
        this.addIssue(
          "APPLE_WALLET_SIGNER_KEY_PEM",
          "error",
          "APPLE_WALLET_SIGNER_KEY_PEM is required when any APPLE_WALLET_* variable is set.",
        );
      } else {
        this.validatePemPrivateKey("APPLE_WALLET_SIGNER_KEY_PEM", appleSignerKey);
      }

      if (!appleWwdrCert) {
        this.addIssue(
          "APPLE_WALLET_WWDR_CERT_PEM",
          "error",
          "APPLE_WALLET_WWDR_CERT_PEM is required when any APPLE_WALLET_* variable is set.",
        );
      } else {
        this.validatePemCertificate("APPLE_WALLET_WWDR_CERT_PEM", appleWwdrCert);
      }
    }

    const googleIssuerId = this.get("GOOGLE_WALLET_ISSUER_ID");
    const googleSaEmail = this.get("GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL");
    const googlePrivateKey = this.get("GOOGLE_WALLET_PRIVATE_KEY_PEM");

    const googleValues = [googleIssuerId, googleSaEmail, googlePrivateKey];
    if (googleValues.some((v) => Boolean(v))) {
      if (!googleIssuerId) {
        this.addIssue(
          "GOOGLE_WALLET_ISSUER_ID",
          "error",
          "GOOGLE_WALLET_ISSUER_ID is required when any GOOGLE_WALLET_* variable is set.",
        );
      } else if (!/^\d{10,30}$/.test(googleIssuerId)) {
        this.addIssue(
          "GOOGLE_WALLET_ISSUER_ID",
          "error",
          "GOOGLE_WALLET_ISSUER_ID must be a 10 to 30 digit Google Wallet Issuer ID.",
        );
      }

      if (!googleSaEmail) {
        this.addIssue(
          "GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL",
          "error",
          "GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL is required when any GOOGLE_WALLET_* variable is set.",
        );
      } else if (!SIMPLE_EMAIL_REGEX.test(googleSaEmail)) {
        this.addIssue(
          "GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL",
          "error",
          "GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL must be a valid email address.",
        );
      }

      if (!googlePrivateKey) {
        this.addIssue(
          "GOOGLE_WALLET_PRIVATE_KEY_PEM",
          "error",
          "GOOGLE_WALLET_PRIVATE_KEY_PEM is required when any GOOGLE_WALLET_* variable is set.",
        );
      } else {
        this.validatePemPrivateKey("GOOGLE_WALLET_PRIVATE_KEY_PEM", googlePrivateKey);
      }
    }
  }

  private checkRuntimeHardening(): void {
    this.checkPositiveIntRange("SHUTDOWN_GRACE_MS", 0, 120_000);

    const multiplierRaw = this.get("RATE_LIMIT_MULTIPLIER");
    if (multiplierRaw) {
      const parsed = Number(multiplierRaw);
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 100) {
        this.addIssue(
          "RATE_LIMIT_MULTIPLIER",
          "error",
          "RATE_LIMIT_MULTIPLIER must be a finite number greater than 0 and at most 100.",
        );
      }
    }

    this.checkEnum("CREDIFY_MAINTENANCE_MODE", VALID_BOOLEAN_STRINGS, false);
    for (const flagKey of RUNTIME_FLAG_KEYS) {
      this.checkEnum(`CREDIFY_FLAG_${flagKey.toUpperCase()}`, VALID_BOOLEAN_STRINGS, false);
    }

    this.checkEnum("VERIFIER_CACHE_ENABLED", VALID_BOOLEAN_STRINGS, false);
    this.checkPositiveIntRange("VERIFIER_PROOF_CACHE_MAX", 1, 10_000);
    this.checkPositiveIntRange("VERIFIER_STATUS_LIST_CACHE_MAX", 1, 4_096);
    this.checkPositiveIntRange("VERIFIER_CACHE_TTL_MS", 1_000, 3_600_000);
  }

  private checkObservability(): void {
    this.checkEnum("LOG_LEVEL", VALID_LOG_LEVELS, false);
    this.checkEnum("LOG_FORMAT", VALID_LOG_FORMATS, false);

    const gcpProjectId = this.get("GCP_PROJECT_ID");
    if (gcpProjectId && !GCP_PROJECT_ID_REGEX.test(gcpProjectId)) {
      this.addIssue(
        "GCP_PROJECT_ID",
        "error",
        "GCP_PROJECT_ID must be a valid Google Cloud project ID matching /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.",
      );
    }

    this.checkEnum("OTEL_ENABLED", VALID_BOOLEAN_STRINGS, false);
    const otelEnabled = this.get("OTEL_ENABLED") === "true";
    const otlpEndpoint = this.get("OTEL_EXPORTER_OTLP_ENDPOINT");
    if (otelEnabled && !otlpEndpoint) {
      this.addIssue(
        "OTEL_EXPORTER_OTLP_ENDPOINT",
        "error",
        "OTEL_EXPORTER_OTLP_ENDPOINT is required when OTEL_ENABLED=true.",
      );
    } else if (otlpEndpoint) {
      if (otlpEndpoint.endsWith("/")) {
        this.addIssue(
          "OTEL_EXPORTER_OTLP_ENDPOINT",
          "error",
          "OTEL_EXPORTER_OTLP_ENDPOINT must not end with a trailing slash.",
        );
      } else {
        try {
          const parsed = new URL(otlpEndpoint);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            this.addIssue(
              "OTEL_EXPORTER_OTLP_ENDPOINT",
              "error",
              "OTEL_EXPORTER_OTLP_ENDPOINT must use http:// or https://.",
            );
          }
        } catch {
          this.addIssue(
            "OTEL_EXPORTER_OTLP_ENDPOINT",
            "error",
            "OTEL_EXPORTER_OTLP_ENDPOINT is not a valid URL.",
          );
        }
      }
    }

    const otlpHeaders = this.get("OTEL_EXPORTER_OTLP_HEADERS");
    if (otlpHeaders) {
      const entries = otlpHeaders.split(",");
      for (const entry of entries) {
        const eqIdx = entry.indexOf("=");
        const key = eqIdx > 0 ? entry.slice(0, eqIdx).trim() : "";
        if (eqIdx <= 0 || key.length === 0) {
          this.addIssue(
            "OTEL_EXPORTER_OTLP_HEADERS",
            "error",
            "OTEL_EXPORTER_OTLP_HEADERS must be comma-separated key=value pairs with non-empty keys.",
          );
          break;
        }
      }
    }

    const otelRatio = this.get("OTEL_TRACES_SAMPLER_RATIO");
    if (otelRatio) {
      const parsed = Number(otelRatio);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        this.addIssue(
          "OTEL_TRACES_SAMPLER_RATIO",
          "error",
          "OTEL_TRACES_SAMPLER_RATIO must be a finite number between 0 and 1.",
        );
      }
    }

    const otelServiceName = this.get("OTEL_SERVICE_NAME");
    if (otelServiceName && otelServiceName.length > 100) {
      this.addIssue(
        "OTEL_SERVICE_NAME",
        "error",
        "OTEL_SERVICE_NAME must be at most 100 characters.",
      );
    }

    this.checkEnum("METRICS_ENABLED", VALID_BOOLEAN_STRINGS, false);
    const metricsEnabled = this.get("METRICS_ENABLED") === "true";
    const metricsPortRaw = this.get("METRICS_PORT");
    let parsedMetricsPort: number | null = null;
    if (metricsPortRaw) {
      const parsed = Number(metricsPortRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        this.addIssue(
          "METRICS_PORT",
          "error",
          "METRICS_PORT must be a valid integer between 1 and 65535.",
        );
      } else {
        parsedMetricsPort = parsed;
      }
    }

    if (metricsEnabled) {
      const isOrchestrator =
        this.serviceRole === "orchestrator" || otelServiceName === "credify-orchestrator";
      const portRaw = this.get("PORT");
      const appPort = portRaw ? Number(portRaw) : isOrchestrator ? 4100 : 4000;
      const effectiveMetricsPort = parsedMetricsPort ?? (isOrchestrator ? 9091 : 9090);
      if (Number.isInteger(appPort) && effectiveMetricsPort === appPort) {
        this.addIssue(
          "METRICS_PORT",
          "error",
          `METRICS_PORT (${effectiveMetricsPort}) must not collide with the HTTP server PORT (${appPort}).`,
        );
      }
    }

    const metricsHost = this.get("METRICS_HOST");
    if (metricsHost && /\s/.test(metricsHost)) {
      this.addIssue(
        "METRICS_HOST",
        "error",
        "METRICS_HOST must be a valid bind host without whitespace.",
      );
    }

    const sentryDsn = this.get("SENTRY_DSN");
    if (sentryDsn) {
      try {
        const parsed = new URL(sentryDsn);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          this.addIssue("SENTRY_DSN", "error", "SENTRY_DSN must use http:// or https://.");
        }
      } catch {
        this.addIssue("SENTRY_DSN", "error", "SENTRY_DSN is not a valid URL.");
      }
    }

    const sentryEnv = this.get("SENTRY_ENVIRONMENT");
    if (sentryEnv && sentryEnv.length > 64) {
      this.addIssue(
        "SENTRY_ENVIRONMENT",
        "error",
        "SENTRY_ENVIRONMENT must be at most 64 characters.",
      );
    }

    const sentryRate = this.get("SENTRY_TRACES_SAMPLE_RATE");
    if (sentryRate) {
      const parsed = Number(sentryRate);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        this.addIssue(
          "SENTRY_TRACES_SAMPLE_RATE",
          "error",
          "SENTRY_TRACES_SAMPLE_RATE must be a finite number between 0 and 1.",
        );
      }
    }

    const credifyVersion = this.get("CREDIFY_VERSION");
    if (credifyVersion && !SAFE_APP_VERSION_REGEX.test(credifyVersion)) {
      this.addIssue(
        "CREDIFY_VERSION",
        "warning",
        "CREDIFY_VERSION must be 1-64 characters matching [A-Za-z0-9._+-]; falling back to default dev version.",
      );
    }

    this.checkMaintenanceCleanup();
  }

  private checkMaintenanceCleanup(): void {
    this.checkPositiveIntRange("RETENTION_WEBHOOK_DAYS", 7, 3650);
    this.checkPositiveIntRange("RETENTION_WEBHOOK_DELETE_DAYS", 30, 3650);
    this.checkPositiveIntRange("RETENTION_JOBS_DAYS", 7, 3650);
    this.checkPositiveIntRange("RETENTION_AUDIT_LOG_DAYS", 30, 3650);
    this.checkPositiveIntRange("RETENTION_EMAIL_DELIVERY_DAYS", 30, 3650);

    const webhookDaysRaw = this.get("RETENTION_WEBHOOK_DAYS");
    const webhookDeleteDaysRaw = this.get("RETENTION_WEBHOOK_DELETE_DAYS");
    if (webhookDeleteDaysRaw && /^\d+$/.test(webhookDeleteDaysRaw)) {
      const deleteDays = Number(webhookDeleteDaysRaw);
      const compactDays =
        webhookDaysRaw && /^\d+$/.test(webhookDaysRaw) ? Number(webhookDaysRaw) : 90;
      if (
        Number.isInteger(deleteDays) &&
        deleteDays >= 30 &&
        deleteDays <= 3650 &&
        Number.isInteger(compactDays) &&
        deleteDays < compactDays
      ) {
        this.addIssue(
          "RETENTION_WEBHOOK_DELETE_DAYS",
          "error",
          `RETENTION_WEBHOOK_DELETE_DAYS (${deleteDays}) must be greater than or equal to RETENTION_WEBHOOK_DAYS (${compactDays}).`,
        );
      }
    }

    this.checkEnum("MAINTENANCE_CLEANUP_ENABLED", VALID_BOOLEAN_STRINGS, false);

    const cronExpr = this.get("MAINTENANCE_CLEANUP_CRON");
    if (cronExpr) {
      const fields = cronExpr.split(/\s+/).filter(Boolean);
      const validCronField = /^[0-9*,/-]+$/;
      if (fields.length !== 5 || !fields.every((field) => validCronField.test(field))) {
        this.addIssue(
          "MAINTENANCE_CLEANUP_CRON",
          "error",
          "MAINTENANCE_CLEANUP_CRON must be a valid 5-field UTC cron expression (e.g. '0 3 * * *').",
        );
      }
    }

    const auditIpSalt = this.get("AUDIT_IP_HASH_SALT");
    if (auditIpSalt && auditIpSalt.length < 16) {
      this.addIssue(
        "AUDIT_IP_HASH_SALT",
        "error",
        "AUDIT_IP_HASH_SALT must be at least 16 characters when configured.",
      );
    }

    this.checkSafetyQuotas();
  }

  private checkSafetyQuotas(): void {
    this.checkPositiveIntRange("MAX_FREE_ORGS_PER_USER", 1, 100);
    this.checkPositiveIntRange("MAX_UPLOAD_DESIGN_BYTES", 1024, 16 * 1024 * 1024);
    this.checkPositiveIntRange("MAX_UPLOAD_LOGO_BYTES", 1024, 8 * 1024 * 1024);
    this.checkPositiveIntRange("MAX_UPLOAD_ROSTER_BYTES", 1024, 32 * 1024 * 1024);
    this.checkPositiveIntRange("MAX_LEARNER_EXTERNAL_CREDENTIALS", 1, 100_000);
    this.checkPositiveIntRange("MAX_OAUTH_DCR_CLIENTS_PER_IP_DAY", 1, 10_000);
    this.checkPositiveIntRange("TRY_PLAYGROUND_RENDERS_PER_IP_MIN", 1, 1_000);
    this.checkPositiveIntRange("TEST_CREDENTIAL_RETENTION_DAYS", 0, 3650);

    this.checkPositiveIntRange("SAFETY_TEST_CREDENTIALS_MONTHLY", 0, 10_000_000);
    this.checkPositiveIntRange("SAFETY_MAX_BATCH_SIZE", 1, 50_000);
    this.checkPositiveIntRange("SAFETY_MAX_CONCURRENT_BATCHES", 1, 1_000);
    this.checkPositiveIntRange("SAFETY_RERENDERS_PER_DAY", 1, 1_000_000);
    this.checkPositiveIntRange("SAFETY_DSAR_EXPORTS_PER_DAY", 1, 10_000);
    this.checkPositiveIntRange("SAFETY_MAX_API_KEYS", 1, 10_000);
    this.checkPositiveIntRange("SAFETY_MAX_WEBHOOKS", 1, 10_000);
    this.checkPositiveIntRange("SAFETY_MAX_LMS_RULES", 1, 100_000);
    this.checkPositiveIntRange("SAFETY_MAX_SIGNING_KEYS", 1, 1_000);
    this.checkPositiveIntRange("SAFETY_MAX_STAGED_ROSTERS", 1, 10_000);
    this.checkPositiveIntRange("SAFETY_MAX_STORAGE_MB", 0, 10_000_000);
    this.checkPositiveIntRange("SAFETY_EMAILS_PER_DAY", 1, 10_000_000);
    this.checkPositiveIntRange("SAFETY_WEBHOOK_DELIVERIES_PER_DAY", 1, 50_000_000);
    this.checkPositiveIntRange("SAFETY_API_RATE_LIMIT_PER_MIN", 1, 1_000_000);
    this.checkPositiveIntRange("SAFETY_MCP_RATE_LIMIT_PER_MIN", 1, 1_000_000);
    this.checkPositiveIntRange("SAFETY_MCP_IP_RATE_LIMIT_PER_MIN", 1, 1_000_000);
  }

  private checkSupportChannel(): void {
    const nodeEnv = this.get("NODE_ENV");
    const urlCheck = validateSupportUrl(this.env["SUPPORT_URL"], {
      allowHttp: nodeEnv !== "production",
    });
    if (!urlCheck.valid && urlCheck.error) {
      this.addIssue("SUPPORT_URL", "error", urlCheck.error);
    }

    const emailCheck = validateSupportEmail(this.env["SUPPORT_EMAIL"]);
    if (!emailCheck.valid && emailCheck.error) {
      this.addIssue("SUPPORT_EMAIL", "error", emailCheck.error);
    }

    const marketingCheck = validateMarketingUrl(this.env["MARKETING_URL"], {
      allowLoopbackHttp: nodeEnv !== "production",
    });
    if (!marketingCheck.valid && marketingCheck.error) {
      this.addIssue("MARKETING_URL", "error", marketingCheck.error);
    }

    this.checkEnum("SHOW_RUNTIME_DIAGNOSTICS", VALID_BOOLEAN_STRINGS, false);
  }

  private checkTrustAndDeliverability(): void {
    const turnstileSiteKey = this.get("TURNSTILE_SITE_KEY");
    const turnstileSecretKey = this.get("TURNSTILE_SECRET_KEY");
    if (Boolean(turnstileSiteKey) !== Boolean(turnstileSecretKey)) {
      if (!turnstileSiteKey) {
        this.addIssue(
          "TURNSTILE_SITE_KEY",
          "error",
          "TURNSTILE_SITE_KEY is required when TURNSTILE_SECRET_KEY is configured.",
        );
      }
      if (!turnstileSecretKey) {
        this.addIssue(
          "TURNSTILE_SECRET_KEY",
          "error",
          "TURNSTILE_SECRET_KEY is required when TURNSTILE_SITE_KEY is configured.",
        );
      }
    } else if (turnstileSiteKey && turnstileSecretKey) {
      if (/\s/.test(turnstileSiteKey)) {
        this.addIssue(
          "TURNSTILE_SITE_KEY",
          "error",
          "TURNSTILE_SITE_KEY must not contain whitespace.",
        );
      }
      if (/\s/.test(turnstileSecretKey)) {
        this.addIssue(
          "TURNSTILE_SECRET_KEY",
          "error",
          "TURNSTILE_SECRET_KEY must not contain whitespace.",
        );
      }
    }

    const extraReservedSlugs = this.get("EXTRA_RESERVED_SLUGS");
    if (extraReservedSlugs) {
      const parts = extraReservedSlugs
        .split(",")
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean);
      for (const slug of parts) {
        if (!EXTRA_RESERVED_SLUG_REGEX.test(slug)) {
          this.addIssue(
            "EXTRA_RESERVED_SLUGS",
            "error",
            `EXTRA_RESERVED_SLUGS contains invalid slug "${slug}". Each slug must match /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.`,
          );
          break;
        }
      }
    }

    const resendWebhookSecret = this.get("RESEND_WEBHOOK_SECRET");
    if (resendWebhookSecret && !RESEND_WEBHOOK_SECRET_REGEX.test(resendWebhookSecret)) {
      this.addIssue(
        "RESEND_WEBHOOK_SECRET",
        "error",
        "RESEND_WEBHOOK_SECRET must start with 'whsec_' followed by at least 16 Base64/token characters.",
      );
    }

    const sesSnsTopicArn = this.get("SES_SNS_TOPIC_ARN");
    if (sesSnsTopicArn && !AWS_SNS_TOPIC_ARN_REGEX.test(sesSnsTopicArn)) {
      this.addIssue(
        "SES_SNS_TOPIC_ARN",
        "error",
        "SES_SNS_TOPIC_ARN must be a valid AWS SNS topic ARN (arn:aws:sns:<region>:<account-id>:<topic>).",
      );
    }

    this.checkPositiveIntRange("NEW_ORG_EMAIL_RAMP_DAY1", 1, 100_000);
    this.checkPositiveIntRange("NEW_ORG_EMAIL_RAMP_DAY7", 1, 1_000_000);

    const day1Raw = this.get("NEW_ORG_EMAIL_RAMP_DAY1");
    const day7Raw = this.get("NEW_ORG_EMAIL_RAMP_DAY7");
    if (day1Raw && day7Raw && /^\d+$/.test(day1Raw) && /^\d+$/.test(day7Raw)) {
      const day1 = Number(day1Raw);
      const day7 = Number(day7Raw);
      if (Number.isInteger(day1) && Number.isInteger(day7) && day7 < day1) {
        this.addIssue(
          "NEW_ORG_EMAIL_RAMP_DAY7",
          "error",
          `NEW_ORG_EMAIL_RAMP_DAY7 (${day7}) must be greater than or equal to NEW_ORG_EMAIL_RAMP_DAY1 (${day1}).`,
        );
      }
    }
  }
}
