/*
  Warnings:

  - You are about to drop the column `template_id` on the `credential_analytics_daily` table. All the data in the column will be lost.
  - You are about to drop the column `template_id` on the `issuance_batches` table. All the data in the column will be lost.
  - You are about to drop the column `pdf_key` on the `issued_credentials` table. All the data in the column will be lost.
  - You are about to drop the column `png_key` on the `issued_credentials` table. All the data in the column will be lost.
  - You are about to drop the column `svg_key` on the `issued_credentials` table. All the data in the column will be lost.
  - You are about to drop the column `template_id` on the `issued_credentials` table. All the data in the column will be lost.
  - You are about to drop the column `template_id` on the `lms_course_rules` table. All the data in the column will be lost.
  - You are about to drop the column `template_id` on the `roster_preflights` table. All the data in the column will be lost.
  - You are about to drop the `credential_templates` table. If the table is not empty, all the data it contains will be lost.
  - Added the required column `achievement_id` to the `lms_course_rules` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "design_kind" AS ENUM ('CERTIFICATE', 'BADGE');

-- CreateEnum
CREATE TYPE "design_preset" AS ENUM ('A4_LANDSCAPE', 'A4_PORTRAIT', 'LETTER_LANDSCAPE', 'LETTER_PORTRAIT', 'BADGE_SQUARE', 'CUSTOM');

-- CreateEnum
CREATE TYPE "design_tint_mode" AS ENUM ('ORG_BRAND', 'CUSTOM', 'ORIGINAL');

-- DropForeignKey
ALTER TABLE "credential_analytics_daily" DROP CONSTRAINT "credential_analytics_daily_template_id_fkey";

-- DropForeignKey
ALTER TABLE "credential_templates" DROP CONSTRAINT "credential_templates_organization_id_fkey";

-- DropForeignKey
ALTER TABLE "credential_templates" DROP CONSTRAINT "credential_templates_workspace_id_fkey";

-- DropForeignKey
ALTER TABLE "issuance_batches" DROP CONSTRAINT "issuance_batches_template_id_fkey";

-- DropForeignKey
ALTER TABLE "issued_credentials" DROP CONSTRAINT "issued_credentials_template_id_fkey";

-- DropForeignKey
ALTER TABLE "lms_course_rules" DROP CONSTRAINT "lms_course_rules_template_id_fkey";

-- DropForeignKey
ALTER TABLE "roster_preflights" DROP CONSTRAINT "roster_preflights_template_id_fkey";

-- DropIndex
DROP INDEX "credential_analytics_daily_workspace_id_template_id_date_idx";

-- DropIndex
DROP INDEX "issued_credentials_template_id_deleted_at_idx";

-- AlterTable
ALTER TABLE "credential_analytics_daily" DROP COLUMN "template_id",
ADD COLUMN     "achievement_id" TEXT;

-- AlterTable
ALTER TABLE "issuance_batches" DROP COLUMN "template_id",
ADD COLUMN     "achievement_id" TEXT,
ADD COLUMN     "badge_design_id" TEXT,
ADD COLUMN     "certificate_design_id" TEXT;

-- AlterTable
ALTER TABLE "issued_credentials" DROP COLUMN "pdf_key",
DROP COLUMN "png_key",
DROP COLUMN "svg_key",
DROP COLUMN "template_id",
ADD COLUMN     "achievement_id" TEXT,
ADD COLUMN     "badge_design_id" TEXT,
ADD COLUMN     "badge_png_key" TEXT,
ADD COLUMN     "badge_svg_key" TEXT,
ADD COLUMN     "certificate_design_id" TEXT,
ADD COLUMN     "certificate_pdf_key" TEXT,
ADD COLUMN     "certificate_png_key" TEXT,
ADD COLUMN     "certificate_svg_key" TEXT;

-- AlterTable
ALTER TABLE "lms_course_rules" DROP COLUMN "template_id",
ADD COLUMN     "achievement_id" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "logo_storage_key" TEXT;

-- AlterTable
ALTER TABLE "roster_preflights" DROP COLUMN "template_id",
ADD COLUMN     "achievement_id" TEXT;

-- DropTable
DROP TABLE "credential_templates";

-- DropEnum
DROP TYPE "template_format";

-- CreateTable
CREATE TABLE "design_templates" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "kind" "design_kind" NOT NULL DEFAULT 'CERTIFICATE',
    "preset" "design_preset" NOT NULL DEFAULT 'A4_LANDSCAPE',
    "width_px" INTEGER NOT NULL,
    "height_px" INTEGER NOT NULL,
    "transparent_bg" BOOLEAN NOT NULL DEFAULT false,
    "starter_key" TEXT,
    "tint_mode" "design_tint_mode" NOT NULL DEFAULT 'ORG_BRAND',
    "accent_color_hex" TEXT,
    "background_storage_key" TEXT,
    "background_content_type" TEXT,
    "elements_json" JSONB NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "design_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "achievements" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "criteria_narrative" TEXT,
    "certificate_design_id" TEXT,
    "badge_design_id" TEXT,
    "achievement_type" TEXT,
    "achievement_metadata_json" JSONB,
    "attached_endorsements_json" JSONB,
    "default_cryptosuite" TEXT NOT NULL DEFAULT 'eddsa-rdfc-2022',
    "default_mandatory_pointers_json" JSONB,
    "default_expires_in_days" INTEGER,
    "email_subject_template" TEXT,
    "email_intro_text" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "achievements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "design_templates_organization_id_workspace_id_deleted_at_cr_idx" ON "design_templates"("organization_id", "workspace_id", "deleted_at", "created_at");

-- CreateIndex
CREATE INDEX "design_templates_organization_id_workspace_id_kind_deleted__idx" ON "design_templates"("organization_id", "workspace_id", "kind", "deleted_at");

-- CreateIndex
CREATE INDEX "achievements_organization_id_workspace_id_deleted_at_create_idx" ON "achievements"("organization_id", "workspace_id", "deleted_at", "created_at");

-- CreateIndex
CREATE INDEX "achievements_organization_id_workspace_id_achievement_type_idx" ON "achievements"("organization_id", "workspace_id", "achievement_type");

-- CreateIndex
CREATE INDEX "achievements_certificate_design_id_idx" ON "achievements"("certificate_design_id");

-- CreateIndex
CREATE INDEX "achievements_badge_design_id_idx" ON "achievements"("badge_design_id");

-- CreateIndex
CREATE INDEX "credential_analytics_daily_workspace_id_achievement_id_date_idx" ON "credential_analytics_daily"("workspace_id", "achievement_id", "date");

-- CreateIndex
CREATE INDEX "issued_credentials_achievement_id_deleted_at_idx" ON "issued_credentials"("achievement_id", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_credentials_certificate_design_id_idx" ON "issued_credentials"("certificate_design_id");

-- CreateIndex
CREATE INDEX "issued_credentials_badge_design_id_idx" ON "issued_credentials"("badge_design_id");

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_achievement_id_fkey" FOREIGN KEY ("achievement_id") REFERENCES "achievements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_certificate_design_id_fkey" FOREIGN KEY ("certificate_design_id") REFERENCES "design_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_badge_design_id_fkey" FOREIGN KEY ("badge_design_id") REFERENCES "design_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "design_templates" ADD CONSTRAINT "design_templates_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "design_templates" ADD CONSTRAINT "design_templates_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "achievements" ADD CONSTRAINT "achievements_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "achievements" ADD CONSTRAINT "achievements_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "achievements" ADD CONSTRAINT "achievements_certificate_design_id_fkey" FOREIGN KEY ("certificate_design_id") REFERENCES "design_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "achievements" ADD CONSTRAINT "achievements_badge_design_id_fkey" FOREIGN KEY ("badge_design_id") REFERENCES "design_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issuance_batches" ADD CONSTRAINT "issuance_batches_achievement_id_fkey" FOREIGN KEY ("achievement_id") REFERENCES "achievements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issuance_batches" ADD CONSTRAINT "issuance_batches_certificate_design_id_fkey" FOREIGN KEY ("certificate_design_id") REFERENCES "design_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issuance_batches" ADD CONSTRAINT "issuance_batches_badge_design_id_fkey" FOREIGN KEY ("badge_design_id") REFERENCES "design_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_preflights" ADD CONSTRAINT "roster_preflights_achievement_id_fkey" FOREIGN KEY ("achievement_id") REFERENCES "achievements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credential_analytics_daily" ADD CONSTRAINT "credential_analytics_daily_achievement_id_fkey" FOREIGN KEY ("achievement_id") REFERENCES "achievements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_course_rules" ADD CONSTRAINT "lms_course_rules_achievement_id_fkey" FOREIGN KEY ("achievement_id") REFERENCES "achievements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
