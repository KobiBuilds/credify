import { ParentClosePolicy, proxyActivities, startChild } from "@temporalio/workflow";
import { deliverWebhookWorkflowV1 } from "./deliver-webhook.v1.js";

export interface ReRenderCredentialWorkflowV2Input {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  revision: number;
}

interface RenderActivitiesV2Proxy {
  renderAndBakeCredentialV2(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    revision: number;
  }): Promise<{
    certificatePdfKey: string | null;
    certificatePngKey: string | null;
    certificateSvgKey: string | null;
    badgePngKey: string | null;
    badgeSvgKey: string | null;
    ogImageKey: string;
    isTest: boolean;
    warnings: unknown[];
  }>;
}

interface WebhookEnqueueActivitiesProxy {
  enqueueWebhookDeliveriesV1(input: {
    organizationId: string;
    workspaceId: string;
    eventType: "credential.updated";
    isTest: boolean;
    payload: Record<string, unknown>;
  }): Promise<string[]>;
}

const renderActivities = proxyActivities<RenderActivitiesV2Proxy>({
  taskQueue: "render",
  startToCloseTimeout: "2m",
  retry: {
    initialInterval: "2s",
    maximumAttempts: 3,
  },
});

const webhookActivities = proxyActivities<WebhookEnqueueActivitiesProxy>({
  taskQueue: "webhooks",
  startToCloseTimeout: "30s",
  retry: {
    initialInterval: "2s",
    maximumAttempts: 3,
  },
});

/**
 * Versioned V2 dual-artifact credential re-render workflow (F030 §4.3, Law #7).
 * Leaves reRenderCredentialWorkflowV1 100% immutable.
 */
export async function reRenderCredentialWorkflowV2(
  input: ReRenderCredentialWorkflowV2Input,
): Promise<{
  credentialId: string;
  revision: number;
  webhookDeliveryCount: number;
}> {
  const rendered = await renderActivities.renderAndBakeCredentialV2({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    credentialId: input.credentialId,
    revision: input.revision,
  });

  const deliveryIds = await webhookActivities.enqueueWebhookDeliveriesV1({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    eventType: "credential.updated",
    isTest: rendered.isTest,
    payload: {
      credentialId: input.credentialId,
      revision: input.revision,
      isTest: rendered.isTest,
      certificatePdfKey: rendered.certificatePdfKey,
      certificatePngKey: rendered.certificatePngKey,
      certificateSvgKey: rendered.certificateSvgKey,
      badgePngKey: rendered.badgePngKey,
      badgeSvgKey: rendered.badgeSvgKey,
      ogImageKey: rendered.ogImageKey,
    },
  });

  for (const deliveryId of deliveryIds) {
    await startChild(deliverWebhookWorkflowV1, {
      taskQueue: "main",
      workflowId: `deliver-webhook:${deliveryId}`,
      args: [{ deliveryId }],
      parentClosePolicy: ParentClosePolicy.ABANDON,
    });
  }

  return {
    credentialId: input.credentialId,
    revision: input.revision,
    webhookDeliveryCount: deliveryIds.length,
  };
}
