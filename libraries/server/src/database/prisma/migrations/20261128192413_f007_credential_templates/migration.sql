-- CreateEnum
CREATE TYPE "template_format" AS ENUM ('CERTIFICATE_A4_LANDSCAPE', 'CERTIFICATE_LETTER_LANDSCAPE', 'BADGE_SQUARE', 'CUSTOM_SVG', 'CUSTOM_PNG');

-- CreateTable
CREATE TABLE "credential_templates" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "format" "template_format" NOT NULL DEFAULT 'CERTIFICATE_A4_LANDSCAPE',
    "width_px" INTEGER NOT NULL,
    "height_px" INTEGER NOT NULL,
    "background_storage_key" TEXT,
    "background_content_type" TEXT,
    "elements_json" JSONB NOT NULL,
    "default_achievement_name" TEXT NOT NULL,
    "default_achievement_description" TEXT NOT NULL,
    "default_criteria_narrative" TEXT,
    "default_badge_image_key" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "credential_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "credential_templates_organization_id_workspace_id_deleted_a_idx" ON "credential_templates"("organization_id", "workspace_id", "deleted_at", "created_at");

-- AddForeignKey
ALTER TABLE "credential_templates" ADD CONSTRAINT "credential_templates_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credential_templates" ADD CONSTRAINT "credential_templates_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
