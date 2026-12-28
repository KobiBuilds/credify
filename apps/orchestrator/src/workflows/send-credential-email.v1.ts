import { proxyActivities, sleep } from "@temporalio/workflow";

export interface SendCredentialEmailWorkflowInput {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  validFromIso?: string | null;
  forceResend?: boolean;
  existingJobId?: string | null;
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

const emailActivities = proxyActivities<EmailActivitiesProxy>({
  taskQueue: "email",
  startToCloseTimeout: "1m",
  retry: {
    initialInterval: "2s",
    maximumAttempts: 3,
  },
});

/**
 * Detached recipient claim email workflow (F040 §4.4, CONSTITUTION.md Law #7).
 * Supports durable Temporal sleep() until future `validFromIso` without blocking
 * `issueCredentialWorkflowV1` or `issueBatchWorkflowV1`, and also backs manual/retry resends.
 */
export async function sendCredentialEmailWorkflowV1(
  input: SendCredentialEmailWorkflowInput,
): Promise<{
  sent: boolean;
  suppressed?: boolean;
  suppressionReason?: string;
  skipped?: boolean;
  skipReason?: string;
  messageId?: string | null;
}> {
  if (input.validFromIso) {
    const targetMs = Date.parse(input.validFromIso);
    if (Number.isFinite(targetMs)) {
      const delayMs = targetMs - Date.now();
      if (delayMs > 0) {
        await sleep(delayMs);
      }
    }
  }

  return emailActivities.sendCredentialEmailV1({
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    credentialId: input.credentialId,
    ...(input.forceResend !== undefined ? { forceResend: input.forceResend } : {}),
    ...(input.existingJobId !== undefined ? { existingJobId: input.existingJobId } : {}),
  });
}
