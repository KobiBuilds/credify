import { Injectable, Logger, Optional } from "@nestjs/common";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { TemporalClientService } from "../../temporal/temporal-client.service.js";
import type { CredentialAssetLifecyclePort } from "../credentials/credential-asset-lifecycle.port.js";
import { AsyncJobsService } from "../jobs/async-jobs.service.js";
import { WebhooksService } from "./webhooks.service.js";

@Injectable()
export class TemporalCredentialAssetLifecycleAdapter implements CredentialAssetLifecyclePort {
  private readonly logger = new Logger(TemporalCredentialAssetLifecycleAdapter.name);

  constructor(
    private readonly temporalClient: TemporalClientService,
    private readonly webhooksService: WebhooksService,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    @Optional() private readonly asyncJobsService?: AsyncJobsService,
  ) {}

  async onCredentialPatched(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    revision: number;
  }): Promise<void> {
    let createdJobId: string | null = null;
    if (this.asyncJobsService) {
      try {
        const credential = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
          input.organizationId,
          input.workspaceId,
          input.credentialId,
        );
        const job = await this.asyncJobsService.createJob({
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          type: "CREDENTIAL_RERENDER",
          status: "QUEUED",
          isTest: credential?.isTest ?? false,
          resourceType: "credential",
          resourceId: input.credentialId,
          title: `Re-render (r${input.revision}) — ${credential?.achievementName ?? input.credentialId}`,
          progressCurrent: 0,
          progressTotal: 1,
          metadataJson: { revision: input.revision },
        });
        createdJobId = job.id;
      } catch {
        createdJobId = null;
      }
    }

    try {
      const { workflowId } = await this.temporalClient.startReRenderCredentialWorkflowV2({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        credentialId: input.credentialId,
        revision: input.revision,
      });
      if (createdJobId && this.asyncJobsService) {
        await this.asyncJobsService.setWorkflowId(createdJobId, workflowId).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch reRenderCredentialWorkflowV2 for credential ${input.credentialId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async onCredentialRevoked(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    reason: string;
  }): Promise<void> {
    try {
      const credential = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
        input.organizationId,
        input.workspaceId,
        input.credentialId,
      );
      const deliveryIds = await this.webhooksService.enqueueDeliveriesForEvent({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        eventType: "credential.revoked",
        isTest: credential?.isTest ?? false,
        payload: {
          credentialId: input.credentialId,
          reason: input.reason,
          revokedAt: credential?.revokedAt?.toISOString() ?? new Date().toISOString(),
        },
      });

      for (const deliveryId of deliveryIds) {
        await this.temporalClient.startDeliverWebhookWorkflow({ deliveryId });
      }
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch credential.revoked webhook workflow for credential ${input.credentialId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
