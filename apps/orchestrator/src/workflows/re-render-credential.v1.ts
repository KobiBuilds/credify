import { ParentClosePolicy, proxyActivities, startChild } from "@temporalio/workflow";
import { deliverWebhookWorkflowV1 } from "./deliver-webhook.v1.js";

export interface ReRenderCredentialWorkflowInput {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  revision: number;
  designSource?: "live" | "snapshot";
}

interface RenderActivitiesProxy {
  renderAndBakeCredentialV1(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    revision: number;
    designSource?: "live" | "snapshot";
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

const renderActivities = proxyActivities<RenderActivitiesProxy>({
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
 * Clean v1.0 dual-artifact credential re-render workflow supporting live or snapshot
 * design source (F031 §4.3 & §4.4, Law #7).
 */
export async function reRenderCredentialWorkflowV1(
  input: ReRenderCredentialWorkflowInput,
): Promise<{
  credentialId: string;
  revision: number;
  webhookDeliveryCount: number;
}> {
  const rendered = await renderActivities.renderAndBakeCredentialV1({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    credentialId: input.credentialId,
    revision: input.revision,
    ...(input.designSource ? { designSource: input.designSource } : {}),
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
