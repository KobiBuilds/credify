import { proxyActivities } from "@temporalio/workflow";
import type { MaintenanceCleanupResultDto } from "@credify/helpers";
import type { MainQueueActivities } from "../activities/main-queue.activities.js";

const mainActivities = proxyActivities<Pick<MainQueueActivities, "runMaintenanceCleanupV1">>({
  taskQueue: "main",
  startToCloseTimeout: "15m",
  retry: {
    maximumAttempts: 3,
    initialInterval: "5s",
    backoffCoefficient: 2,
  },
});

export interface MaintenanceCleanupWorkflowInput {
  dryRun?: boolean;
  batchSize?: number;
}

/**
 * Scheduled data-hygiene cleanup workflow (F022 §4.3, Law #5, Law #7).
 * Purges expired tokens, idempotency rows, expired RosterPreflight rows (+ staged objects),
 * and compacts/purges aged webhook deliveries & terminal async jobs.
 * Never deletes IssuedCredential, StatusList, OrganizationKey, or AuditLog rows.
 */
export async function maintenanceCleanupWorkflowV1(
  input: MaintenanceCleanupWorkflowInput = {},
): Promise<MaintenanceCleanupResultDto> {
  return mainActivities.runMaintenanceCleanupV1({
    dryRun: input.dryRun ?? false,
    batchSize: input.batchSize,
  });
}
