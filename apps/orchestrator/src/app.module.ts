import { Module } from "@nestjs/common";
import { DatabaseModule } from "@credify/server";
import { HealthController } from "./health.controller.js";

@Module({
  imports: [DatabaseModule],
  controllers: [HealthController],
})
export class AppModule {}
