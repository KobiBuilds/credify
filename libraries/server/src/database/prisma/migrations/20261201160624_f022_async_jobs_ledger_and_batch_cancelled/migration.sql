-- CreateEnum
CREATE TYPE "async_job_type" AS ENUM ('BATCH_ISSUANCE', 'CREDENTIAL_RENDER', 'CREDENTIAL_RERENDER', 'RECIPIENT_EMAIL', 'WEBHOOK_DELIVERY', 'LMS_ISSUANCE', 'DATA_EXPORT');

-- CreateEnum
CREATE TYPE "async_job_status" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'PARTIAL_FAILURE', 'FAILED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "batch_status" ADD VALUE 'CANCELLED';

-- AlterTable
ALTER TABLE "issuance_batches" ADD COLUMN     "errors_storage_key" TEXT;

-- CreateTable
CREATE TABLE "async_jobs" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT,
    "type" "async_job_type" NOT NULL,
    "status" "async_job_status" NOT NULL DEFAULT 'QUEUED',
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "progress_current" INTEGER NOT NULL DEFAULT 0,
    "progress_total" INTEGER NOT NULL DEFAULT 1,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "attempt_count" INTEGER NOT NULL DEFAULT 1,
    "temporal_workflow_id" TEXT,
    "created_by_user_id" TEXT,
    "error_summary" TEXT,
    "metadata_json" JSONB,
    "cancel_requested_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "async_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "async_job_events" (
    "id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "detail_json" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "async_job_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "async_jobs_organization_id_workspace_id_created_at_idx" ON "async_jobs"("organization_id", "workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "async_jobs_workspace_id_status_created_at_idx" ON "async_jobs"("workspace_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "async_jobs_workspace_id_type_is_test_created_at_idx" ON "async_jobs"("workspace_id", "type", "is_test", "created_at");

-- CreateIndex
CREATE INDEX "async_jobs_workspace_id_resource_type_resource_id_idx" ON "async_jobs"("workspace_id", "resource_type", "resource_id");

-- CreateIndex
CREATE INDEX "async_jobs_temporal_workflow_id_idx" ON "async_jobs"("temporal_workflow_id");

-- CreateIndex
CREATE INDEX "async_job_events_job_id_created_at_idx" ON "async_job_events"("job_id", "created_at");

-- AddForeignKey
ALTER TABLE "async_jobs" ADD CONSTRAINT "async_jobs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "async_jobs" ADD CONSTRAINT "async_jobs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "async_jobs" ADD CONSTRAINT "async_jobs_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "async_job_events" ADD CONSTRAINT "async_job_events_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "async_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
