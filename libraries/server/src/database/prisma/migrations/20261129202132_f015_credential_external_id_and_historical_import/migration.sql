-- AlterTable
ALTER TABLE "issued_credentials" ADD COLUMN     "external_id" TEXT;

-- CreateIndex
CREATE INDEX "issued_credentials_workspace_id_external_id_idx" ON "issued_credentials"("workspace_id", "external_id");

-- F015 §3.1: Partial unique index enforcing 1:1 external_id per active workspace while allowing soft-deleted re-imports
CREATE UNIQUE INDEX "issued_credentials_active_workspace_external_id_uidx"
  ON "issued_credentials" ("workspace_id", "external_id")
  WHERE "external_id" IS NOT NULL AND "deleted_at" IS NULL;
