import { Controller, Get, HttpStatus, Optional, Res } from "@nestjs/common";
import type { Response } from "express";
import { resolveAppVersion, type ReadinessResponse } from "@credify/helpers";
import { HealthProbeService } from "@credify/server";

@Controller("health")
export class HealthController {
  constructor(@Optional() private readonly healthProbeService?: HealthProbeService) {}

  @Get()
  getHealth() {
    return {
      status: "ok",
      service: "credify-backend",
      version: resolveAppVersion(),
      timestamp: new Date().toISOString(),
    };
  }

  @Get("live")
  getLiveness(@Res({ passthrough: true }) res: Response) {
    const draining = this.healthProbeService?.isDraining() ?? false;
    if (draining) {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
    } else {
      res.status(HttpStatus.OK);
    }
    return {
      status: draining ? "draining" : "ok",
      service: "credify-backend",
      version: resolveAppVersion(),
      timestamp: new Date().toISOString(),
      draining,
    };
  }

  @Get("ready")
  async getReadiness(@Res({ passthrough: true }) res: Response): Promise<ReadinessResponse> {
    if (!this.healthProbeService) {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
      return {
        status: "degraded",
        service: "credify-backend",
        version: resolveAppVersion(),
        timestamp: new Date().toISOString(),
        draining: false,
        checks: {},
      };
    }

    const readiness = await this.healthProbeService.checkBackendReadiness();
    res.status(readiness.status === "ok" ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return readiness;
  }
}
