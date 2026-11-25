import { Injectable } from "@nestjs/common";
import { StorageProviderManager, type QueueProbeReport } from "@credify/server";

@Injectable()
export class RenderQueueActivities {
  constructor(private readonly storageProviderManager: StorageProviderManager) {}

  async probeRenderQueue(): Promise<QueueProbeReport> {
    const provider = this.storageProviderManager.getActiveProvider();
    return {
      queue: "render",
      ok: true,
      workerPid: process.pid,
      checkedAtIso: new Date().toISOString(),
      storageProvider: provider.id,
    };
  }
}
