import { Injectable, Logger, Optional } from "@nestjs/common";
import { generatePrefixedId, type ReRenderDesignSource } from "@credify/helpers";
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
    designSource?: ReRenderDesignSource;
  }): Promise<void> {
    const designSource: ReRenderDesignSource = input.designSource ?? "snapshot";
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
          metadataJson: { revision: input.revision, designSource },
        });
        createdJobId = job.id;
      } catch {
        createdJobId = null;
      }
    }

    try {
      const { workflowId } = await this.temporalClient.startReRenderCredentialWorkflow({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        credentialId: input.credentialId,
        revision: input.revision,
        designSource,
      });
      if (createdJobId && this.asyncJobsService) {
        await this.asyncJobsService.setWorkflowId(createdJobId, workflowId).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch reRenderCredentialWorkflowV1 for credential ${input.credentialId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async requestManualReRender(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    revision: number;
    isTest: boolean;
    achievementName: string;
    designSource: ReRenderDesignSource;
    actorUserId?: string | null;
  }): Promise<{ jobId: string; temporalWorkflowId: string }> {
    const jobId = generatePrefixedId("job");
    if (this.asyncJobsService) {
      await this.asyncJobsService.createJob({
        id: jobId,
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        type: "CREDENTIAL_RERENDER",
        status: "QUEUED",
        isTest: input.isTest,
        resourceType: "credential",
        resourceId: input.credentialId,
        title: `Re-render (${input.designSource}, r${input.revision}) — ${input.achievementName}`,
        progressCurrent: 0,
        progressTotal: 1,
        createdByUserId: input.actorUserId ?? null,
        metadataJson: {
          revision: input.revision,
          designSource: input.designSource,
          trigger: "manual",
        },
        initialStep: {
          step: "queued",
          status: "info",
          message: `Queued manual re-render using "${input.designSource}" design configuration.`,
        },
      });
    }

    const expectedWorkflowId = `re-render-credential:${input.credentialId}:r${input.revision}:${jobId}`;
    let temporalWorkflowId = expectedWorkflowId;
    try {
      const { workflowId } = await this.temporalClient.startReRenderCredentialWorkflow(
        {
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          credentialId: input.credentialId,
          revision: input.revision,
          designSource: input.designSource,
        },
        { workflowIdSuffix: jobId },
      );
      temporalWorkflowId = workflowId;
      if (this.asyncJobsService) {
        await this.asyncJobsService.setWorkflowId(jobId, workflowId).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn(
        `Manual re-render job ${jobId} persisted, but Temporal dispatch failed for credential ${input.credentialId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return { jobId, temporalWorkflowId };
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

  async onCredentialSuspended(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    reason?: string | null;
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
        eventType: "credential.suspended",
        isTest: credential?.isTest ?? false,
        payload: {
          credentialId: input.credentialId,
          reason: input.reason ?? credential?.suspensionReason ?? null,
          suspendedAt: credential?.suspendedAt?.toISOString() ?? new Date().toISOString(),
        },
      });

      for (const deliveryId of deliveryIds) {
        await this.temporalClient.startDeliverWebhookWorkflow({ deliveryId });
      }
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch credential.suspended webhook workflow for credential ${input.credentialId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async onCredentialReinstated(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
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
        eventType: "credential.reinstated",
        isTest: credential?.isTest ?? false,
        payload: {
          credentialId: input.credentialId,
          reinstatedAt: new Date().toISOString(),
        },
      });

      for (const deliveryId of deliveryIds) {
        await this.temporalClient.startDeliverWebhookWorkflow({ deliveryId });
      }
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch credential.reinstated webhook workflow for credential ${input.credentialId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
