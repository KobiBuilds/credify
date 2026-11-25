import { Injectable } from "@nestjs/common";
import { RoleRepository, type QueueProbeReport } from "@credify/server";

@Injectable()
export class MainQueueActivities {
  constructor(private readonly roleRepository: RoleRepository) {}

  async probeMainQueue(): Promise<QueueProbeReport> {
    const roles = await this.roleRepository.listSystemRoles();
    return {
      queue: "main",
      ok: true,
      workerPid: process.pid,
      checkedAtIso: new Date().toISOString(),
      systemRoleCount: roles.length,
    };
  }
}
