export type HealthComponentStatus = "ok" | "degraded" | "error" | "skipped";

export interface DependencyHealthCheck {
  status: HealthComponentStatus;
  latencyMs: number;
  detail?: string;
}

export interface ReadinessResponse {
  status: "ok" | "degraded";
  service: "credify-backend" | "credify-orchestrator";
  version: string;
  timestamp: string;
  draining: boolean;
  checks: {
    database?: DependencyHealthCheck;
    redis?: DependencyHealthCheck;
    temporal?: DependencyHealthCheck;
    encryption?: DependencyHealthCheck;
    storage?: DependencyHealthCheck;
  };
}

export const RUNTIME_FLAG_KEYS = [
  "maintenance_mode",
  "batch_ingestion_enabled",
  "public_registration_enabled",
  "mcp_transport_enabled",
  "lms_auto_issuance_enabled",
  "wallet_passes_enabled",
] as const;

export type RuntimeFlagKey = (typeof RUNTIME_FLAG_KEYS)[number];
export type RuntimeFlagsSnapshot = Record<RuntimeFlagKey, boolean>;

export function isRuntimeFlagKey(value: string): value is RuntimeFlagKey {
  return (RUNTIME_FLAG_KEYS as readonly string[]).includes(value);
}

export const DEFAULT_APP_VERSION = "0.0.0-dev";
export const SAFE_APP_VERSION_REGEX = /^[A-Za-z0-9._+-]{1,64}$/;
const LEADING_V_SEMVER_PREFIX_REGEX = /^v\d+\.\d+\.\d+/;

export function resolveAppVersion(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): string {
  const raw = env.CREDIFY_VERSION?.trim();
  if (!raw) {
    return DEFAULT_APP_VERSION;
  }
  const normalized = LEADING_V_SEMVER_PREFIX_REGEX.test(raw) ? raw.slice(1) : raw;
  return SAFE_APP_VERSION_REGEX.test(normalized) ? normalized : DEFAULT_APP_VERSION;
}
