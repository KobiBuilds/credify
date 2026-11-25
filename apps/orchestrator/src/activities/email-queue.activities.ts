import { Injectable } from "@nestjs/common";
import { EmailProviderManager, type QueueProbeReport } from "@credify/server";

@Injectable()
export class EmailQueueActivities {
  constructor(private readonly emailProviderManager: EmailProviderManager) {}

  async probeEmailQueue(): Promise<QueueProbeReport> {
    const provider = this.emailProviderManager.getActiveProvider();
    return {
      queue: "email",
      ok: true,
      workerPid: process.pid,
      checkedAtIso: new Date().toISOString(),
      emailProvider: provider.id,
    };
  }
}
