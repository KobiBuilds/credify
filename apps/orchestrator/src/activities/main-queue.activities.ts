import { Injectable } from "@nestjs/common";
import type { IssuanceBatchErrorItem, MaintenanceCleanupResultDto } from "@credify/helpers";
import {
  B2bCredentialsService,
  BillingService,
  MaintenanceCleanupService,
  RoleRepository,
  type FlushBillingMeterEventsResult,
  type QueueProbeReport,
  type SnapshotActiveHostedMeterResult,
  type StoredBatchItem,
  type StoredBatchItemV2,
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
    templateId?: string | null;
    isTest: boolean;
    item: StoredBatchItem;
  }): Promise<{ credentialId: string; revision: number; sendRecipientEmail: boolean }> {
    return this.b2bCredentialsService.signSingleBatchItem(input);
  }

  async loadBatchSliceV2(input: {
    itemsStorageKey: string;
    offset: number;
    limit: number;
  }): Promise<StoredBatchItemV2[]> {
    return this.b2bCredentialsService.loadBatchSliceV2(
      input.itemsStorageKey,
      input.offset,
      input.limit,
    );
  }

  async signSingleBatchItemV2(input: {
    organizationId: string;
    workspaceId: string;
    batchId: string;
    templateId?: string | null;
    isTest: boolean;
    item: StoredBatchItemV2;
  }): Promise<{
    credentialId: string;
    revision: number;
    sendRecipientEmail: boolean;
    skipChildWorkflow: boolean;
  }> {
    return this.b2bCredentialsService.signSingleBatchItemV2(input);
  }

  async signSingleBatchItemV3(input: {
    organizationId: string;
    workspaceId: string;
    batchId: string;
    achievementId?: string | null;
    certificateDesignId?: string | null;
    badgeDesignId?: string | null;
    isTest: boolean;
    item: StoredBatchItemV2;
  }): Promise<{
    credentialId: string;
    revision: number;
    certificateDesignId: string | null;
    badgeDesignId: string | null;
    sendRecipientEmail: boolean;
    skipChildWorkflow: boolean;
    deduplicated: boolean;
  }> {
    return this.b2bCredentialsService.signSingleBatchItemV3(input);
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
