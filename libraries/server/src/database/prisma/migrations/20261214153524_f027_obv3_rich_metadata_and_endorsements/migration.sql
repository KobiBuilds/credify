-- CreateEnum
CREATE TYPE "endorsed_target_type" AS ENUM ('PROFILE', 'ACHIEVEMENT', 'CREDENTIAL');

-- AlterTable
ALTER TABLE "credential_templates" ADD COLUMN     "achievement_metadata_json" JSONB,
ADD COLUMN     "achievement_type" TEXT,
ADD COLUMN     "attached_endorsements_json" JSONB;

-- AlterTable
ALTER TABLE "issued_credentials" ADD COLUMN     "achievement_metadata_json" JSONB,
ADD COLUMN     "achievement_type" TEXT,
ADD COLUMN     "subject_metadata_json" JSONB;

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "attached_endorsements_json" JSONB;

-- CreateTable
CREATE TABLE "issued_endorsements" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "signing_key_id" TEXT,
    "status" "credential_status" NOT NULL DEFAULT 'ACTIVE',
    "name" TEXT NOT NULL,
    "description" TEXT,
    "endorsed_target_id" TEXT NOT NULL,
    "endorsed_target_type" "endorsed_target_type" NOT NULL,
    "endorsement_comment" TEXT,
    "signed_payload_json" JSONB NOT NULL,
    "proof_summary_json" JSONB NOT NULL,
    "status_list_id" TEXT NOT NULL,
    "status_list_index" INTEGER NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "revocation_reason" TEXT,
    "external_id" TEXT,
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "issued_endorsements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "issued_endorsements_organization_id_workspace_id_deleted_at_idx" ON "issued_endorsements"("organization_id", "workspace_id", "deleted_at", "created_at");

-- CreateIndex
CREATE INDEX "issued_endorsements_organization_id_status_deleted_at_idx" ON "issued_endorsements"("organization_id", "status", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_endorsements_workspace_id_is_test_deleted_at_idx" ON "issued_endorsements"("workspace_id", "is_test", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_endorsements_workspace_id_external_id_idx" ON "issued_endorsements"("workspace_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "issued_endorsements_status_list_id_status_list_index_key" ON "issued_endorsements"("status_list_id", "status_list_index");

-- CreateIndex
CREATE INDEX "credential_templates_organization_id_workspace_id_achieveme_idx" ON "credential_templates"("organization_id", "workspace_id", "achievement_type");

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_workspace_id_achievement_idx" ON "issued_credentials"("organization_id", "workspace_id", "achievement_type");

-- CreateIndex
CREATE INDEX "issued_credentials_template_id_deleted_at_idx" ON "issued_credentials"("template_id", "deleted_at");

-- AddForeignKey
ALTER TABLE "issued_endorsements" ADD CONSTRAINT "issued_endorsements_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_endorsements" ADD CONSTRAINT "issued_endorsements_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_endorsements" ADD CONSTRAINT "issued_endorsements_signing_key_id_fkey" FOREIGN KEY ("signing_key_id") REFERENCES "organization_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_endorsements" ADD CONSTRAINT "issued_endorsements_status_list_id_fkey" FOREIGN KEY ("status_list_id") REFERENCES "status_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
