import { BeforeApplicationShutdown, Injectable } from "@nestjs/common";
import {
  resolveAppVersion,
  type DependencyHealthCheck,
  type ReadinessResponse,
} from "@credify/helpers";
import { SystemMetaRepository } from "../../database/repositories/system-meta.repository.js";
import { EncryptionService } from "../../providers/encryption/encryption.service.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import { TemporalClientService } from "../../temporal/temporal-client.service.js";
import { RateLimiterService } from "../auth/rate-limiter.service.js";

const DEFAULT_CHECK_TIMEOUT_MS = 2_500;

async function runWithTimeout<T>(fn: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Health check timed out")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function resolveShutdownGraceMs(): number {
  const raw = process.env.SHUTDOWN_GRACE_MS?.trim();
  if (raw !== undefined && raw.length > 0 && /^\d+$/.test(raw)) {
    return Math.min(Number(raw), 120_000);
  }
  return process.env.NODE_ENV === "production" ? 5_000 : 0;
}

@Injectable()
export class HealthProbeService implements BeforeApplicationShutdown {
  private draining = false;
  private onDrainCallback: (() => void | Promise<void>) | null = null;

  constructor(
    private readonly systemMetaRepository: SystemMetaRepository,
    private readonly rateLimiter: RateLimiterService,
    private readonly temporalClient: TemporalClientService,
    private readonly encryptionService: EncryptionService,
    private readonly storageService: StorageService,
  ) {}

  setDrainCallback(callback: (() => void | Promise<void>) | null): void {
    this.onDrainCallback = callback;
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.draining = true;
    const graceMs = resolveShutdownGraceMs();
    if (graceMs > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, graceMs);
      });
    }
    await this.onDrainCallback?.();
  }

  isDraining(): boolean {
    return this.draining;
  }

  markDraining(value = true): void {
    this.draining = value;
  }

  async checkBackendReadiness(timeoutMs = DEFAULT_CHECK_TIMEOUT_MS): Promise<ReadinessResponse> {
    const [dbRes, redisRes, temporalRes, encryptionRes, storageRes] = await Promise.allSettled([
      this.measureCheck(
        async () => {
          await this.systemMetaRepository.ping();
          return { status: "ok" as const };
        },
        timeoutMs,
        "Database connectivity check failed",
      ),
      this.measureCheck(
        async () => {
          const result = await this.rateLimiter.checkHealth();
          if (result.status !== "ok") {
            return {
              status: result.status,
              detail: result.detail ?? "Redis connectivity check failed",
            };
          }
          return { status: "ok" as const };
        },
        timeoutMs,
        "Redis connectivity check failed",
      ),
      this.measureCheck(
        async () => {
          const result = await this.temporalClient.checkHealth();
          if (!result.connected) {
            return {
              status: "error" as const,
              detail: "Temporal connectivity check failed",
            };
          }
          return { status: "ok" as const };
        },
        timeoutMs,
        "Temporal connectivity check failed",
      ),
      this.measureCheck(
        async () => {
          await this.encryptionService.verifyHealth();
          return { status: "ok" as const };
        },
        timeoutMs,
        "Encryption provider health check failed",
      ),
      this.measureCheck(
        async () => {
          await this.storageService.verifyHealth();
          return { status: "ok" as const };
        },
        timeoutMs,
        "Storage provider health check failed",
      ),
    ]);

    const checks: ReadinessResponse["checks"] = {
      database: this.unwrapSettled(dbRes, "Database connectivity check failed"),
      redis: this.unwrapSettled(redisRes, "Redis connectivity check failed"),
      temporal: this.unwrapSettled(temporalRes, "Temporal connectivity check failed"),
      encryption: this.unwrapSettled(encryptionRes, "Encryption provider health check failed"),
      storage: this.unwrapSettled(storageRes, "Storage provider health check failed"),
    };

    const allHealthy = Object.values(checks).every((check) => check?.status === "ok");

    return {
      status: !this.draining && allHealthy ? "ok" : "degraded",
      service: "credify-backend",
      version: resolveAppVersion(),
      timestamp: new Date().toISOString(),
      draining: this.draining,
      checks,
    };
  }

  private async measureCheck(
    fn: () => Promise<{ status: DependencyHealthCheck["status"]; detail?: string }>,
    timeoutMs: number,
    fallbackErrorDetail: string,
  ): Promise<DependencyHealthCheck> {
    const start = Date.now();
    try {
      const outcome = await runWithTimeout(fn, timeoutMs);
      return {
        status: outcome.status,
        latencyMs: Date.now() - start,
        ...(outcome.detail ? { detail: outcome.detail } : {}),
      };
    } catch {
      return {
        status: "error",
        latencyMs: Date.now() - start,
        detail: fallbackErrorDetail,
      };
    }
  }

  private unwrapSettled(
    result: PromiseSettledResult<DependencyHealthCheck>,
    fallbackErrorDetail: string,
  ): DependencyHealthCheck {
    if (result.status === "fulfilled") {
      return result.value;
    }
    return {
      status: "error",
      latencyMs: 0,
      detail: fallbackErrorDetail,
    };
  }
}
