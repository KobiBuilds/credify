import { ParentClosePolicy, proxyActivities, startChild } from "@temporalio/workflow";
import { deliverWebhookWorkflowV1 } from "./deliver-webhook.v1.js";
import { sendCredentialEmailWorkflowV1 } from "./send-credential-email.v1.js";

export interface IssueCredentialWorkflowInput {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  revision: number;
  certificateDesignId?: string | null;
  badgeDesignId?: string | null;
  isTest: boolean;
  sendRecipientEmail: boolean;
  validFromIso?: string | null;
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
    forceResend?: boolean;
    existingJobId?: string | null;
  }): Promise<{
    sent: boolean;
    suppressed?: boolean;
    suppressionReason?: string;
    skipped?: boolean;
    skipReason?: string;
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
 * Clean v1.0 dual-artifact credential issuance workflow (F031 §4.4, F040 §4.4, Law #7).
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
  emailDeferred: boolean;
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
      workflowExecutionTimeout: "36h",
      parentClosePolicy: ParentClosePolicy.ABANDON,
    });
  }

  let emailSent = false;
  let emailDeferred = false;
  if (input.sendRecipientEmail && !input.isTest) {
    const validFromMs = input.validFromIso ? Date.parse(input.validFromIso) : Number.NaN;
    const isFutureValidFrom = Number.isFinite(validFromMs) && validFromMs > Date.now();
    if (isFutureValidFrom && input.validFromIso) {
      try {
        await startChild(sendCredentialEmailWorkflowV1, {
          taskQueue: "main",
          workflowId: `send-credential-email:${input.credentialId}:${input.validFromIso}`,
          args: [
            {
              organizationId: input.organizationId,
              workspaceId: input.workspaceId,
              credentialId: input.credentialId,
              validFromIso: input.validFromIso,
            },
          ],
          parentClosePolicy: ParentClosePolicy.ABANDON,
        });
        emailDeferred = true;
      } catch {
        // Non-fatal: email dispatch failure must never fail issuance or increment batch.failedCount
      }
    } else {
      try {
        const emailRes = await emailActivities.sendCredentialEmailV1({
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          credentialId: input.credentialId,
        });
        emailSent = emailRes.sent;
      } catch {
        // Non-fatal: velocity-ramp/suppression/SMTP failures are tracked on AsyncJob without failing issuance
      }
    }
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
    emailDeferred,
    webhookDeliveryCount: allDeliveryIds.length,
  };
}
