-- CreateEnum
CREATE TYPE "roster_preflight_status" AS ENUM ('STAGED', 'DISPATCHED', 'EXPIRED');

-- AlterTable
ALTER TABLE "issuance_batches" ADD COLUMN     "source_file_name" TEXT;

-- CreateTable
CREATE TABLE "roster_preflights" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "template_id" TEXT,
    "created_by_user_id" TEXT,
    "status" "roster_preflight_status" NOT NULL DEFAULT 'STAGED',
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "file_name" TEXT NOT NULL,
    "file_format" TEXT NOT NULL,
    "sheet_name" TEXT,
    "available_sheets_json" JSONB,
    "raw_storage_key" TEXT NOT NULL,
    "overflow_previews_storage_key" TEXT,
    "headers_json" JSONB NOT NULL,
    "mapping_json" JSONB NOT NULL,
    "row_overrides_json" JSONB,
    "summary_json" JSONB NOT NULL,
    "total_rows" INTEGER NOT NULL,
    "valid_count" INTEGER NOT NULL DEFAULT 0,
    "warning_count" INTEGER NOT NULL DEFAULT 0,
    "error_count" INTEGER NOT NULL DEFAULT 0,
    "dispatched_batch_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "roster_preflights_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "roster_preflights_dispatched_batch_id_key" ON "roster_preflights"("dispatched_batch_id");

-- CreateIndex
CREATE INDEX "roster_preflights_organization_id_workspace_id_created_at_idx" ON "roster_preflights"("organization_id", "workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "roster_preflights_expires_at_status_idx" ON "roster_preflights"("expires_at", "status");

-- CreateIndex
CREATE INDEX "issuance_batches_organization_id_workspace_id_is_test_creat_idx" ON "issuance_batches"("organization_id", "workspace_id", "is_test", "created_at");

-- AddForeignKey
ALTER TABLE "roster_preflights" ADD CONSTRAINT "roster_preflights_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_preflights" ADD CONSTRAINT "roster_preflights_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_preflights" ADD CONSTRAINT "roster_preflights_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "credential_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_preflights" ADD CONSTRAINT "roster_preflights_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_preflights" ADD CONSTRAINT "roster_preflights_dispatched_batch_id_fkey" FOREIGN KEY ("dispatched_batch_id") REFERENCES "issuance_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;
