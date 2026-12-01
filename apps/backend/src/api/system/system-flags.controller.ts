import { Controller, Get, Header } from "@nestjs/common";
import type { RuntimeFlagsSnapshot } from "@credify/helpers";
import { RuntimeFlagsService } from "@credify/server";

@Controller("system")
export class SystemFlagsController {
  constructor(private readonly runtimeFlagsService: RuntimeFlagsService) {}

  @Get("flags")
  @Header("Cache-Control", "no-store")
  async getFlags(): Promise<RuntimeFlagsSnapshot> {
    return this.runtimeFlagsService.getSnapshot();
  }
}
