import { Controller, Get } from "@nestjs/common";
import { SERVER_VERSION } from "@credify/server";

@Controller("health")
export class HealthController {
  @Get()
  getHealth() {
    return {
      status: "ok",
      service: "credify-orchestrator",
      version: SERVER_VERSION,
      timestamp: new Date().toISOString(),
    };
  }
}
