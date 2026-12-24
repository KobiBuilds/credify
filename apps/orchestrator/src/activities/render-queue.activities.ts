import { Injectable } from "@nestjs/common";
import { ApplicationFailure } from "@temporalio/common";
import {
  CredentialArtifactService,
  OrganizationSuspendedError,
  StorageProviderManager,
  type QueueProbeReport,
  type RenderCredentialInput,
  type RenderCredentialOutput,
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
    try {
      return await this.credentialArtifactService.renderAndBakeAndStore(input);
    } catch (err) {
      if (err instanceof OrganizationSuspendedError) {
        throw ApplicationFailure.nonRetryable(err.message, "ORGANIZATION_SUSPENDED");
      }
      throw err;
    }
  }
}
