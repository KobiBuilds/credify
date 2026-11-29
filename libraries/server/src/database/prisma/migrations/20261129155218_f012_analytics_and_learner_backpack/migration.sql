-- AlterTable
ALTER TABLE "issued_credentials" ADD COLUMN     "claimed_at" TIMESTAMP(3),
ADD COLUMN     "first_viewed_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "credential_analytics_daily" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "template_id" TEXT,
    "credential_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "views_count" INTEGER NOT NULL DEFAULT 0,
    "unique_views_count" INTEGER NOT NULL DEFAULT 0,
    "claims_count" INTEGER NOT NULL DEFAULT 0,
    "downloads_pdf_count" INTEGER NOT NULL DEFAULT 0,
    "downloads_png_count" INTEGER NOT NULL DEFAULT 0,
    "downloads_svg_count" INTEGER NOT NULL DEFAULT 0,
    "downloads_jsonld_count" INTEGER NOT NULL DEFAULT 0,
    "shares_linkedin_count" INTEGER NOT NULL DEFAULT 0,
    "shares_copy_link_count" INTEGER NOT NULL DEFAULT 0,
    "shares_other_count" INTEGER NOT NULL DEFAULT 0,
    "verifies_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "credential_analytics_daily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "learner_profiles" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "username" TEXT,
    "display_name" TEXT NOT NULL,
    "headline" TEXT,
    "bio" TEXT,
    "avatar_url" TEXT,
    "linkedin_url" TEXT,
    "website_url" TEXT,
    "is_public" BOOLEAN NOT NULL DEFAULT true,
    "email_verified_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "learner_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "learner_magic_link_tokens" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "context_credential_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "learner_magic_link_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "learner_credential_visibilities" (
    "id" TEXT NOT NULL,
    "learner_profile_id" TEXT NOT NULL,
    "credential_id" TEXT NOT NULL,
    "is_visible" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "learner_credential_visibilities_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "credential_analytics_daily_organization_id_workspace_id_dat_idx" ON "credential_analytics_daily"("organization_id", "workspace_id", "date");

-- CreateIndex
CREATE INDEX "credential_analytics_daily_workspace_id_template_id_date_idx" ON "credential_analytics_daily"("workspace_id", "template_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "credential_analytics_daily_credential_id_date_key" ON "credential_analytics_daily"("credential_id", "date");

-- CreateIndex
CREATE INDEX "learner_profiles_username_is_public_deleted_at_idx" ON "learner_profiles"("username", "is_public", "deleted_at");

-- CreateIndex
CREATE INDEX "learner_profiles_email_deleted_at_idx" ON "learner_profiles"("email", "deleted_at");

-- CreateIndex
CREATE UNIQUE INDEX "learner_magic_link_tokens_token_hash_key" ON "learner_magic_link_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "learner_magic_link_tokens_email_created_at_idx" ON "learner_magic_link_tokens"("email", "created_at");

-- CreateIndex
CREATE INDEX "learner_magic_link_tokens_expires_at_idx" ON "learner_magic_link_tokens"("expires_at");

-- CreateIndex
CREATE INDEX "learner_credential_visibilities_learner_profile_id_is_visib_idx" ON "learner_credential_visibilities"("learner_profile_id", "is_visible", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "learner_credential_visibilities_learner_profile_id_credenti_key" ON "learner_credential_visibilities"("learner_profile_id", "credential_id");

-- AddForeignKey
ALTER TABLE "credential_analytics_daily" ADD CONSTRAINT "credential_analytics_daily_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credential_analytics_daily" ADD CONSTRAINT "credential_analytics_daily_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credential_analytics_daily" ADD CONSTRAINT "credential_analytics_daily_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "credential_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credential_analytics_daily" ADD CONSTRAINT "credential_analytics_daily_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "issued_credentials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_credential_visibilities" ADD CONSTRAINT "learner_credential_visibilities_learner_profile_id_fkey" FOREIGN KEY ("learner_profile_id") REFERENCES "learner_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_credential_visibilities" ADD CONSTRAINT "learner_credential_visibilities_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "issued_credentials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- F012: Active-row partial unique indexes allowing soft-deleted learners to cleanly re-sign up with a fresh id
CREATE UNIQUE INDEX "learner_profiles_active_email_uidx" ON "learner_profiles" ("email") WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX "learner_profiles_active_username_uidx" ON "learner_profiles" ("username") WHERE "username" IS NOT NULL AND "deleted_at" IS NULL;
