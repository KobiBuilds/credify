export type ConfigSeverity = "error" | "warning";

export interface ConfigIssue {
  key: string;
  severity: ConfigSeverity;
  message: string;
}

const KNOWN_PLACEHOLDER_SECRETS = new Set([
  "replace-with-a-random-32-plus-character-secret-key",
  "changeme",
  "secret",
  "localdevsecretkeychangeinprod123!",
]);

const VALID_STORAGE_PROVIDERS = new Set(["local", "s3"]);
const VALID_ENCRYPTION_PROVIDERS = new Set(["local", "aws-kms"]);
const VALID_EMAIL_PROVIDERS = new Set(["console", "nodemailer", "resend", "ses"]);
const VALID_DOMAIN_PROVIDERS = new Set(["caddy", "cloudflare"]);
const VALID_GENERIC_OIDC_DEFAULT_ROLES = new Set(["MEMBER", "VIEWER"]);

export class ConfigurationChecker {
  private readonly env: Record<string, string | undefined>;
  private readonly issues: ConfigIssue[] = [];

  constructor(env: Record<string, string | undefined> = process.env) {
    this.env = env;
  }

  check(): ConfigIssue[] {
    this.issues.length = 0;

    this.checkDatabaseUrl();
    this.checkRedisUrl();
    this.checkJwtSecret();

    this.checkUrl("MAIN_URL", false);
    this.checkUrl("FRONTEND_URL", true);
    this.checkUrl("API_BASE_URL", true);

    this.checkEnum("STORAGE_PROVIDER", VALID_STORAGE_PROVIDERS, false);
    this.checkEnum("ENCRYPTION_PROVIDER", VALID_ENCRYPTION_PROVIDERS, false);
    this.checkEnum("EMAIL_PROVIDER", VALID_EMAIL_PROVIDERS, false);
    this.checkEnum("DOMAIN_PROVIDER", VALID_DOMAIN_PROVIDERS, false);

    this.checkAuthProviders();
    this.checkProviderRequirements();
    this.checkBilling();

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

  private checkProviderRequirements(): void {
    const storage = this.get("STORAGE_PROVIDER") ?? "local";
    if (storage === "s3") {
      if (!this.get("S3_BUCKET")) {
        this.addIssue("S3_BUCKET", "error", "S3_BUCKET is required when STORAGE_PROVIDER=s3.");
      }
      if (!this.get("S3_ACCESS_KEY_ID")) {
        this.addIssue(
          "S3_ACCESS_KEY_ID",
          "error",
          "S3_ACCESS_KEY_ID is required when STORAGE_PROVIDER=s3.",
        );
      }
      if (!this.get("S3_SECRET_ACCESS_KEY")) {
        this.addIssue(
          "S3_SECRET_ACCESS_KEY",
          "error",
          "S3_SECRET_ACCESS_KEY is required when STORAGE_PROVIDER=s3.",
        );
      }
    }

    const encryption = this.get("ENCRYPTION_PROVIDER") ?? "local";
    if (encryption === "local") {
      const localKey = this.get("ENCRYPTION_LOCAL_KEY");
      if (!localKey) {
        this.addIssue(
          "ENCRYPTION_LOCAL_KEY",
          "warning",
          "ENCRYPTION_LOCAL_KEY is empty; sensitive org keys cannot be encrypted until configured.",
        );
      } else if (!/^[0-9a-fA-F]{64}$/.test(localKey)) {
        this.addIssue(
          "ENCRYPTION_LOCAL_KEY",
          "error",
          "ENCRYPTION_LOCAL_KEY must be 64 hex characters (32 bytes).",
        );
      }
    } else if (encryption === "aws-kms" && !this.get("AWS_KMS_KEY_ID")) {
      this.addIssue(
        "AWS_KMS_KEY_ID",
        "error",
        "AWS_KMS_KEY_ID is required when ENCRYPTION_PROVIDER=aws-kms.",
      );
    }

    const email = this.get("EMAIL_PROVIDER") ?? "console";
    if (email === "resend" && !this.get("RESEND_API_KEY")) {
      this.addIssue("RESEND_API_KEY", "error", "RESEND_API_KEY is required for EMAIL_PROVIDER=resend.");
    } else if (email === "nodemailer" && !this.get("SMTP_HOST")) {
      this.addIssue("SMTP_HOST", "error", "SMTP_HOST is required for EMAIL_PROVIDER=nodemailer.");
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
    if (!this.get("STRIPE_WEBHOOK_SECRET")) {
      this.addIssue(
        "STRIPE_WEBHOOK_SECRET",
        "error",
        "STRIPE_WEBHOOK_SECRET is required when BILLING_ENABLED=true.",
      );
    }
  }
}
