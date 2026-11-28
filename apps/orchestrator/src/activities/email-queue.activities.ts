import { Injectable } from "@nestjs/common";
import {
  B2bCredentialsService,
  EmailProviderManager,
  type QueueProbeReport,
} from "@credify/server";

@Injectable()
export class EmailQueueActivities {
  constructor(
    private readonly emailProviderManager: EmailProviderManager,
    private readonly b2bCredentialsService: B2bCredentialsService,
  ) {}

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

  async sendCredentialEmailV1(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
  }): Promise<{ sent: boolean; messageId?: string }> {
    return this.b2bCredentialsService.sendCredentialEmail(input);
  }
}
