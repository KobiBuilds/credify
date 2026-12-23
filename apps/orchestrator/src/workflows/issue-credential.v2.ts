import { ParentClosePolicy, proxyActivities, startChild } from "@temporalio/workflow";
import { deliverWebhookWorkflowV1 } from "./deliver-webhook.v1.js";

export interface IssueCredentialWorkflowV2Input {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  revision: number;
  certificateDesignId?: string | null;
  badgeDesignId?: string | null;
  isTest: boolean;
  sendRecipientEmail: boolean;
}

interface RenderActivitiesV2Proxy {
  renderAndBakeCredentialV2(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    revision: number;
    certificateDesignId?: string | null;
    badgeDesignId?: string | null;
    isTest?: boolean;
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

interface EmailActivitiesProxy {
  sendCredentialEmailV1(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
  }): Promise<{ sent: boolean; messageId?: string }>;
}

interface WebhookEnqueueActivitiesProxy {
  enqueueWebhookDeliveriesV1(input: {
    organizationId: string;
    workspaceId: string;
    eventType: "credential.issued" | "credential.rendered";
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

const emailActivities = proxyActivities<EmailActivitiesProxy>({
  taskQueue: "email",
  startToCloseTimeout: "1m",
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
 * Versioned V2 dual-artifact credential issuance workflow (F030 §4.3, Law #7).
 * Leaves issueCredentialWorkflowV1 100% immutable.
 */
export async function issueCredentialWorkflowV2(input: IssueCredentialWorkflowV2Input): Promise<{
  credentialId: string;
  revision: number;
  rendered: {
    certificatePdfKey: string | null;
    certificatePngKey: string | null;
    certificateSvgKey: string | null;
    badgePngKey: string | null;
    badgeSvgKey: string | null;
    ogImageKey: string;
  };
  emailSent: boolean;
  webhookDeliveryCount: number;
}> {
  const rendered = await renderActivities.renderAndBakeCredentialV2({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    credentialId: input.credentialId,
    revision: input.revision,
    certificateDesignId: input.certificateDesignId ?? null,
    badgeDesignId: input.badgeDesignId ?? null,
    isTest: input.isTest,
  });

  let emailSent = false;
  if (input.sendRecipientEmail && !input.isTest) {
    const emailRes = await emailActivities.sendCredentialEmailV1({
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      credentialId: input.credentialId,
    });
    emailSent = emailRes.sent;
  }

  const artifactPayload = {
    credentialId: input.credentialId,
    revision: input.revision,
    isTest: input.isTest,
    certificatePdfKey: rendered.certificatePdfKey,
    certificatePngKey: rendered.certificatePngKey,
    certificateSvgKey: rendered.certificateSvgKey,
    badgePngKey: rendered.badgePngKey,
    badgeSvgKey: rendered.badgeSvgKey,
    ogImageKey: rendered.ogImageKey,
  };

  const issuedDeliveryIds = await webhookActivities.enqueueWebhookDeliveriesV1({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    eventType: "credential.issued",
    isTest: input.isTest,
    payload: artifactPayload,
  });

  const renderedDeliveryIds = await webhookActivities.enqueueWebhookDeliveriesV1({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    eventType: "credential.rendered",
    isTest: input.isTest,
    payload: artifactPayload,
  });

  const allDeliveryIds = [...issuedDeliveryIds, ...renderedDeliveryIds];
  for (const deliveryId of allDeliveryIds) {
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
    rendered: {
      certificatePdfKey: rendered.certificatePdfKey,
      certificatePngKey: rendered.certificatePngKey,
      certificateSvgKey: rendered.certificateSvgKey,
      badgePngKey: rendered.badgePngKey,
      badgeSvgKey: rendered.badgeSvgKey,
      ogImageKey: rendered.ogImageKey,
    },
    emailSent,
    webhookDeliveryCount: allDeliveryIds.length,
  };
}
