-- CreateEnum
CREATE TYPE "credential_status_mode" AS ENUM ('REVOCATION_ONLY', 'SUSPENSION_ONLY', 'REVOCATION_AND_SUSPENSION');

-- AlterEnum
ALTER TYPE "credential_status" ADD VALUE 'SUSPENDED';

-- AlterEnum
ALTER TYPE "status_list_purpose" ADD VALUE 'SUSPENSION';

-- AlterTable
ALTER TABLE "achievements" ADD COLUMN     "default_status_mode" "credential_status_mode" NOT NULL DEFAULT 'REVOCATION_ONLY';

-- AlterTable
ALTER TABLE "issued_credentials" ADD COLUMN     "status_mode" "credential_status_mode" NOT NULL DEFAULT 'REVOCATION_ONLY',
ADD COLUMN     "suspended_at" TIMESTAMP(3),
ADD COLUMN     "suspension_reason" TEXT,
ADD COLUMN     "suspension_status_list_id" TEXT,
ADD COLUMN     "suspension_status_list_index" INTEGER,
ADD COLUMN     "valid_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "status_list_id" DROP NOT NULL,
ALTER COLUMN "status_list_index" DROP NOT NULL;

-- Backfill valid_from from issued_at for any pre-existing rows on upgrade
UPDATE "issued_credentials" SET "valid_from" = "issued_at";

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_workspace_id_status_vali_idx" ON "issued_credentials"("organization_id", "workspace_id", "status", "valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "issued_credentials_suspension_status_list_id_suspension_sta_key" ON "issued_credentials"("suspension_status_list_id", "suspension_status_list_index");

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_suspension_status_list_id_fkey" FOREIGN KEY ("suspension_status_list_id") REFERENCES "status_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Enforce strict 1:1 status_mode <-> revocation/suspension status list invariants (F032 §3.2)
ALTER TABLE "issued_credentials"
  ADD CONSTRAINT "issued_credentials_status_mode_lists_chk" CHECK (
    ("status_mode" = 'REVOCATION_ONLY'
      AND "status_list_id" IS NOT NULL AND "status_list_index" IS NOT NULL
      AND "suspension_status_list_id" IS NULL AND "suspension_status_list_index" IS NULL)
    OR
    ("status_mode" = 'SUSPENSION_ONLY'
      AND "suspension_status_list_id" IS NOT NULL AND "suspension_status_list_index" IS NOT NULL
      AND "status_list_id" IS NULL AND "status_list_index" IS NULL)
    OR
    ("status_mode" = 'REVOCATION_AND_SUSPENSION'
      AND "status_list_id" IS NOT NULL AND "status_list_index" IS NOT NULL
      AND "suspension_status_list_id" IS NOT NULL AND "suspension_status_list_index" IS NOT NULL)
  );
