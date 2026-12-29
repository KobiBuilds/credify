import { Injectable } from "@nestjs/common";
import { ApplicationFailure } from "@temporalio/common";
import type { IssuanceBatchErrorItem, MaintenanceCleanupResultDto } from "@credify/helpers";
import {
  B2bCredentialsService,
  BillingService,
  MaintenanceCleanupService,
  OrganizationSuspendedError,
  RoleRepository,
  type FlushBillingMeterEventsResult,
  type QueueProbeReport,
  type SnapshotActiveHostedMeterResult,
  type StoredBatchItem,
} from "@credify/server";

@Injectable()
export class MainQueueActivities {
  constructor(
    private readonly roleRepository: RoleRepository,
    private readonly b2bCredentialsService: B2bCredentialsService,
    private readonly billingService: BillingService,
    private readonly maintenanceCleanupService: MaintenanceCleanupService,
  ) {}

  async probeMainQueue(): Promise<QueueProbeReport> {
    const roles = await this.roleRepository.listSystemRoles();
    return {
      queue: "main",
      ok: true,
      workerPid: process.pid,
      checkedAtIso: new Date().toISOString(),
      systemRoleCount: roles.length,
    };
  }

  async markBatchProcessingV1(input: { batchId: string }): Promise<{ totalCount: number }> {
    return this.b2bCredentialsService.markBatchProcessing(input.batchId);
  }

  async loadBatchSliceV1(input: {
    itemsStorageKey: string;
    offset: number;
    limit: number;
  }): Promise<StoredBatchItem[]> {
    return this.b2bCredentialsService.loadBatchSlice(
      input.itemsStorageKey,
      input.offset,
      input.limit,
    );
  }

  async signSingleBatchItemV1(input: {
    organizationId: string;
    workspaceId: string;
    batchId: string;
    achievementId?: string | null;
    certificateDesignId?: string | null;
    badgeDesignId?: string | null;
    isTest: boolean;
    item: StoredBatchItem;
  }): Promise<{
    credentialId: string;
    revision: number;
    certificateDesignId: string | null;
    badgeDesignId: string | null;
    sendRecipientEmail: boolean;
    validFromIso: string | null;
    skipChildWorkflow: boolean;
    deduplicated: boolean;
  }> {
    try {
      return await this.b2bCredentialsService.signSingleBatchItem(input);
    } catch (err) {
      if (err instanceof OrganizationSuspendedError) {
        throw ApplicationFailure.nonRetryable(err.message, "ORGANIZATION_SUSPENDED");
      }
      const errResponse =
        typeof err === "object" &&
        err !== null &&
        "getResponse" in err &&
        typeof (err as { getResponse?: () => unknown }).getResponse === "function"
          ? (err as { getResponse: () => unknown }).getResponse()
          : null;
      const errCode =
        typeof errResponse === "object" && errResponse !== null && "code" in errResponse
          ? (errResponse as { code?: unknown }).code
          : undefined;
      if (errCode === "DUPLICATE_RECIPIENT_CREDENTIAL") {
        throw ApplicationFailure.nonRetryable(
          err instanceof Error ? err.message : "Duplicate active credential for recipient email.",
          "DUPLICATE_RECIPIENT_CREDENTIAL",
        );
      }
      throw err;
    }
  }

  async recordBatchProgressV1(input: {
    batchId: string;
    processedCount: number;
    failedCount: number;
  }): Promise<void> {
    await this.b2bCredentialsService.recordBatchProgress(
      input.batchId,
      input.processedCount,
      input.failedCount,
    );
  }

  async finalizeBatchV1(input: {
    batchId: string;
    processedCount: number;
    failedCount: number;
    errors: IssuanceBatchErrorItem[];
  }): Promise<{ status: string }> {
    return this.b2bCredentialsService.finalizeBatch(input);
  }

  async markBatchCancelledV1(input: {
    batchId: string;
    processedCount: number;
    failedCount: number;
    errors: IssuanceBatchErrorItem[];
  }): Promise<{ status: string }> {
    return this.b2bCredentialsService.markBatchCancelled(input);
  }

  async appendBatchErrorsV1(input: {
    organizationId: string;
    batchId: string;
    errors: IssuanceBatchErrorItem[];
  }): Promise<{ errorsStorageKey: string | null; totalErrors: number }> {
    return this.b2bCredentialsService.appendBatchErrors(input);
  }

  async runMaintenanceCleanupV1(input?: {
    dryRun?: boolean;
    batchSize?: number;
  }): Promise<MaintenanceCleanupResultDto> {
    return this.maintenanceCleanupService.runCleanup(input);
  }

  async snapshotActiveHostedCredentialsMeterV1(input: {
    snapshotBucketKey?: string;
  }): Promise<SnapshotActiveHostedMeterResult> {
    return this.billingService.snapshotActiveHostedCredentialsMeter(input.snapshotBucketKey);
  }

  async flushPendingBillingMeterEventsV1(input: {
    batchSize?: number;
  }): Promise<FlushBillingMeterEventsResult> {
    return this.billingService.flushPendingBillingMeterEvents(input.batchSize);
  }
}
