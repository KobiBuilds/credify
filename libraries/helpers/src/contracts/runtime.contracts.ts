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
