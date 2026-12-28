import { Injectable } from "@nestjs/common";
import { ApplicationFailure } from "@temporalio/common";
import type { EmailSuppressionReasonValue } from "@credify/helpers";
import {
  B2bCredentialsService,
  EmailProviderManager,
  EmailVelocityRampExceededError,
  OrganizationSuspendedError,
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
    forceResend?: boolean;
    existingJobId?: string | null;
  }): Promise<{
    sent: boolean;
    suppressed?: boolean;
    suppressionReason?: EmailSuppressionReasonValue;
    skipped?: boolean;
    skipReason?: string;
    messageId?: string | null;
  }> {
    try {
      return await this.b2bCredentialsService.sendCredentialEmail(input);
    } catch (err) {
      if (err instanceof OrganizationSuspendedError) {
        throw ApplicationFailure.nonRetryable(err.message, "ORGANIZATION_SUSPENDED");
      }
      if (err instanceof EmailVelocityRampExceededError) {
        throw ApplicationFailure.nonRetryable(err.message, "EMAIL_VELOCITY_RAMP_EXCEEDED");
      }
      throw err;
    }
  }
}
