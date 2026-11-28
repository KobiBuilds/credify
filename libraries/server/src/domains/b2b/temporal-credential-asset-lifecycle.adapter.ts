import { Injectable, Logger } from "@nestjs/common";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { TemporalClientService } from "../../temporal/temporal-client.service.js";
import type { CredentialAssetLifecyclePort } from "../credentials/credential-asset-lifecycle.port.js";
import { WebhooksService } from "./webhooks.service.js";

@Injectable()
export class TemporalCredentialAssetLifecycleAdapter implements CredentialAssetLifecyclePort {
  private readonly logger = new Logger(TemporalCredentialAssetLifecycleAdapter.name);

  constructor(
    private readonly temporalClient: TemporalClientService,
    private readonly webhooksService: WebhooksService,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
  ) {}

  async onCredentialPatched(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    revision: number;
  }): Promise<void> {
    try {
      await this.temporalClient.startReRenderCredentialWorkflow({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        credentialId: input.credentialId,
        revision: input.revision,
      });
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch reRenderCredentialWorkflowV1 for credential ${input.credentialId}: ${err instanceof Error ? err.message : String(err)}`,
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
