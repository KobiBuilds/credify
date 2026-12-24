-- DropIndex
DROP INDEX "achievements_organization_id_workspace_id_deleted_at_create_idx";

-- DropIndex
DROP INDEX "async_jobs_organization_id_workspace_id_created_at_idx";

-- DropIndex
DROP INDEX "audit_logs_organization_id_created_at_idx";

-- DropIndex
DROP INDEX "audit_logs_organization_id_workspace_id_created_at_idx";

-- DropIndex
DROP INDEX "design_templates_organization_id_workspace_id_deleted_at_cr_idx";

-- DropIndex
DROP INDEX "issuance_batches_organization_id_workspace_id_created_at_idx";

-- DropIndex
DROP INDEX "issued_credentials_organization_id_workspace_id_deleted_at__idx";

-- DropIndex
DROP INDEX "issued_endorsements_organization_id_workspace_id_deleted_at_idx";

-- DropIndex
DROP INDEX "webhook_deliveries_webhook_endpoint_id_created_at_idx";

-- AlterTable
ALTER TABLE "api_keys" ALTER COLUMN "api_version" SET DEFAULT '2027-01-01';

-- Backfill any pre-launch API keys to the 2027-01-01 baseline
UPDATE "api_keys" SET "api_version" = '2027-01-01' WHERE "api_version" = '2026-11-01';

-- CreateIndex
CREATE INDEX "achievements_organization_id_workspace_id_deleted_at_create_idx" ON "achievements"("organization_id", "workspace_id", "deleted_at", "created_at", "id");

-- CreateIndex
CREATE INDEX "async_jobs_organization_id_workspace_id_created_at_id_idx" ON "async_jobs"("organization_id", "workspace_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "audit_logs_organization_id_created_at_id_idx" ON "audit_logs"("organization_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "audit_logs_organization_id_workspace_id_created_at_id_idx" ON "audit_logs"("organization_id", "workspace_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "design_templates_organization_id_workspace_id_deleted_at_cr_idx" ON "design_templates"("organization_id", "workspace_id", "deleted_at", "created_at", "id");

-- CreateIndex
CREATE INDEX "issuance_batches_organization_id_workspace_id_created_at_id_idx" ON "issuance_batches"("organization_id", "workspace_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_workspace_id_deleted_at__idx" ON "issued_credentials"("organization_id", "workspace_id", "deleted_at", "created_at", "id");

-- CreateIndex
CREATE INDEX "issued_endorsements_organization_id_workspace_id_deleted_at_idx" ON "issued_endorsements"("organization_id", "workspace_id", "deleted_at", "created_at", "id");

-- CreateIndex
CREATE INDEX "webhook_deliveries_webhook_endpoint_id_created_at_id_idx" ON "webhook_deliveries"("webhook_endpoint_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "webhook_deliveries_organization_id_workspace_id_created_at__idx" ON "webhook_deliveries"("organization_id", "workspace_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "webhook_endpoints_organization_id_workspace_id_deleted_at_c_idx" ON "webhook_endpoints"("organization_id", "workspace_id", "deleted_at", "created_at", "id");
