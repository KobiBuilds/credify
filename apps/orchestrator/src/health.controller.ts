import { Controller, Get, HttpStatus, Res } from "@nestjs/common";
import { SERVER_VERSION } from "@credify/server";
import { TemporalWorkerService } from "./temporal-worker.service.js";

interface HttpStatusResponse {
  status(code: number): unknown;
}

@Controller("health")
export class HealthController {
  constructor(private readonly temporalWorkerService: TemporalWorkerService) {}

  @Get()
  getHealth(@Res({ passthrough: true }) res: HttpStatusResponse) {
    const snapshot = this.temporalWorkerService.getHealthSnapshot();

    if (snapshot.status === "ok") {
      res.status(HttpStatus.OK);
    } else {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
    }

    return {
      status: snapshot.status,
      service: "credify-orchestrator",
      version: SERVER_VERSION,
      timestamp: new Date().toISOString(),
      temporal: {
        connected: snapshot.connected,
        namespace: snapshot.namespace,
        queues: snapshot.queues,
      },
    };
  }
}
