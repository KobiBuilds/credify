import { Controller, Get, HttpStatus, Res } from "@nestjs/common";
import { resolveAppVersion } from "@credify/helpers";
import { TemporalWorkerService } from "./temporal-worker.service.js";

interface HttpStatusResponse {
  status(code: number): unknown;
}

@Controller("health")
export class HealthController {
  constructor(private readonly temporalWorkerService: TemporalWorkerService) {}

  @Get()
  getHealth(@Res({ passthrough: true }) res: HttpStatusResponse) {
    return this.buildReadinessResponse(res);
  }

  @Get("live")
  getLiveness(@Res({ passthrough: true }) res: HttpStatusResponse) {
    const snapshot = this.temporalWorkerService.getHealthSnapshot();

    if (snapshot.status === "stopping") {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
    } else {
      res.status(HttpStatus.OK);
    }

    return {
      status: snapshot.status,
      service: "credify-orchestrator",
      version: resolveAppVersion(),
      timestamp: new Date().toISOString(),
      draining: snapshot.status === "stopping",
    };
  }

  @Get("ready")
  getReadiness(@Res({ passthrough: true }) res: HttpStatusResponse) {
    return this.buildReadinessResponse(res);
  }

  private buildReadinessResponse(res: HttpStatusResponse) {
    const snapshot = this.temporalWorkerService.getHealthSnapshot();

    if (snapshot.status === "ok") {
      res.status(HttpStatus.OK);
    } else {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
    }

    return {
      status: snapshot.status,
      service: "credify-orchestrator",
      version: resolveAppVersion(),
      timestamp: new Date().toISOString(),
      draining: snapshot.status === "stopping",
      temporal: {
        connected: snapshot.connected,
        namespace: snapshot.namespace,
        enabledQueues: snapshot.enabledQueues,
        queues: snapshot.queues,
      },
    };
  }
}
