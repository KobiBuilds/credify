import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import {
  RUNTIME_FLAG_KEYS,
  type RuntimeFlagKey,
  type RuntimeFlagsSnapshot,
} from "@credify/helpers";
import { SystemMetaRepository } from "../../database/repositories/system-meta.repository.js";

const FLAG_KEY_PREFIX = "flag:";
const CACHE_TTL_MS = 5_000;

const DEFAULT_RUNTIME_FLAGS: RuntimeFlagsSnapshot = {
  maintenance_mode: false,
  batch_ingestion_enabled: true,
  public_registration_enabled: true,
  mcp_transport_enabled: true,
  lms_auto_issuance_enabled: true,
  wallet_passes_enabled: true,
};

function parseBooleanOverride(raw: string | undefined): boolean | null {
  const trimmed = raw?.trim().toLowerCase();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  return null;
}

@Injectable()
export class RuntimeFlagsService {
  private readonly logger = new Logger(RuntimeFlagsService.name);
  private cachedDbFlags: Partial<RuntimeFlagsSnapshot> | null = null;
  private cacheExpiresAtMs = 0;

  constructor(private readonly systemMetaRepository: SystemMetaRepository) {}

  invalidateCache(): void {
    this.cachedDbFlags = null;
    this.cacheExpiresAtMs = 0;
  }

  async getSnapshot(): Promise<RuntimeFlagsSnapshot> {
    const dbFlags = await this.loadDbFlags();
    const snapshot: RuntimeFlagsSnapshot = { ...DEFAULT_RUNTIME_FLAGS };

    for (const key of RUNTIME_FLAG_KEYS) {
      const envOverride = this.readEnvOverride(key);
      if (envOverride !== null) {
        snapshot[key] = envOverride;
      } else if (typeof dbFlags[key] === "boolean") {
        snapshot[key] = dbFlags[key];
      }
    }

    return snapshot;
  }

  async isEnabled(flag: RuntimeFlagKey): Promise<boolean> {
    const envOverride = this.readEnvOverride(flag);
    if (envOverride !== null) {
      return envOverride;
    }
    const snapshot = await this.getSnapshot();
    return snapshot[flag];
  }

  async setFlag(flag: RuntimeFlagKey, value: boolean): Promise<RuntimeFlagsSnapshot> {
    await this.systemMetaRepository.upsertFlag(
      `${FLAG_KEY_PREFIX}${flag}`,
      value ? "true" : "false",
    );
    this.invalidateCache();
    return this.getSnapshot();
  }

  async assertFeatureEnabled(flag: Exclude<RuntimeFlagKey, "maintenance_mode">): Promise<void> {
    const enabled = await this.isEnabled(flag);
    if (!enabled) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: "FEATURE_DISABLED",
        flag,
        message: `Feature "${flag}" is temporarily disabled.`,
      });
    }
  }

  private readEnvOverride(flag: RuntimeFlagKey): boolean | null {
    if (flag === "maintenance_mode") {
      const primary = parseBooleanOverride(process.env.CREDIFY_MAINTENANCE_MODE);
      if (primary !== null) {
        return primary;
      }
    }
    return parseBooleanOverride(process.env[`CREDIFY_FLAG_${flag.toUpperCase()}`]);
  }

  private async loadDbFlags(): Promise<Partial<RuntimeFlagsSnapshot>> {
    const now = Date.now();
    if (this.cachedDbFlags !== null && now < this.cacheExpiresAtMs) {
      return this.cachedDbFlags;
    }

    const storageKeys = RUNTIME_FLAG_KEYS.map((key) => `${FLAG_KEY_PREFIX}${key}`);
    try {
      const records = await this.systemMetaRepository.findByKeys(storageKeys);
      const parsed: Partial<RuntimeFlagsSnapshot> = {};
      for (const record of records) {
        const flagName = record.key.startsWith(FLAG_KEY_PREFIX)
          ? (record.key.slice(FLAG_KEY_PREFIX.length) as RuntimeFlagKey)
          : null;
        if (flagName && (RUNTIME_FLAG_KEYS as readonly string[]).includes(flagName)) {
          const boolVal = parseBooleanOverride(record.value);
          if (boolVal !== null) {
            parsed[flagName] = boolVal;
          }
        }
      }
      this.cachedDbFlags = parsed;
      this.cacheExpiresAtMs = now + CACHE_TTL_MS;
      return parsed;
    } catch (err) {
      this.logger.warn(
        `Failed to load runtime flags from system_meta; falling back to defaults: ${
          err instanceof Error ? err.message : "unknown error"
        }`,
      );
      return this.cachedDbFlags ?? {};
    }
  }
}
