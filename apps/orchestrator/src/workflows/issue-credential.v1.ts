import { ParentClosePolicy, proxyActivities, startChild } from "@temporalio/workflow";
import { deliverWebhookWorkflowV1 } from "./deliver-webhook.v1.js";

export interface IssueCredentialWorkflowInput {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  revision: number;
  certificateDesignId?: string | null;
  badgeDesignId?: string | null;
  isTest: boolean;
  sendRecipientEmail: boolean;
}

interface RenderActivitiesProxy {
  renderAndBakeCredentialV1(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    revision: number;
    certificateDesignId?: string | null;
    badgeDesignId?: string | null;
    isTest?: boolean;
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

interface EmailActivitiesProxy {
  sendCredentialEmailV1(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
  }): Promise<{
    sent: boolean;
    suppressed?: boolean;
    suppressionReason?: string;
    messageId?: string | null;
  }>;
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

const renderActivities = proxyActivities<RenderActivitiesProxy>({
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
 * Clean v1.0 dual-artifact credential issuance workflow (F031 §4.4, Law #7).
 */
export async function issueCredentialWorkflowV1(input: IssueCredentialWorkflowInput): Promise<{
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
  const rendered = await renderActivities.renderAndBakeCredentialV1({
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
