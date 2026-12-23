import { Injectable } from "@nestjs/common";
import {
  CredentialArtifactService,
  StorageProviderManager,
  type QueueProbeReport,
  type RenderCredentialInput,
  type RenderCredentialOutput,
  type RenderCredentialV2Input,
  type RenderCredentialV2Output,
} from "@credify/server";

@Injectable()
export class RenderQueueActivities {
  constructor(
    private readonly storageProviderManager: StorageProviderManager,
    private readonly credentialArtifactService: CredentialArtifactService,
  ) {}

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

  async renderAndBakeCredentialV1(input: RenderCredentialInput): Promise<RenderCredentialOutput> {
    return this.credentialArtifactService.renderAndBakeAndStore(input);
  }

  async renderAndBakeCredentialV2(
    input: RenderCredentialV2Input,
  ): Promise<RenderCredentialV2Output> {
    return this.credentialArtifactService.renderAndBakeAndStoreV2(input);
  }
}
