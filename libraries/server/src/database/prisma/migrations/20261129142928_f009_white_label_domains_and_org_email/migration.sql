-- CreateEnum
CREATE TYPE "custom_domain_status" AS ENUM ('PENDING_DNS', 'PENDING_TLS', 'ACTIVE', 'FAILED');

-- CreateEnum
CREATE TYPE "email_config_mode" AS ENUM ('PLATFORM_DEFAULT', 'CUSTOM_SMTP', 'SES_DKIM');

-- CreateEnum
CREATE TYPE "email_verification_status" AS ENUM ('UNVERIFIED', 'PENDING', 'VERIFIED', 'FAILED');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "brand_primary_color" TEXT,
ADD COLUMN     "favicon_url" TEXT,
ADD COLUMN     "hide_credify_branding" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "issuer_website_url" TEXT,
ADD COLUMN     "portal_footer_text" TEXT,
ADD COLUMN     "portal_support_email" TEXT;

-- CreateTable
CREATE TABLE "custom_domains" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "hostname" TEXT NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "provider" TEXT NOT NULL,
    "provider_external_id" TEXT,
    "status" "custom_domain_status" NOT NULL DEFAULT 'PENDING_DNS',
    "verification_token" TEXT NOT NULL,
    "cname_target" TEXT NOT NULL,
    "dns_records_json" JSONB NOT NULL,
    "last_checked_at" TIMESTAMP(3),
    "verified_at" TIMESTAMP(3),
    "last_error" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "custom_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "smtp_configs" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "active_mode" "email_config_mode" NOT NULL DEFAULT 'PLATFORM_DEFAULT',
    "configured_mode" "email_config_mode" NOT NULL DEFAULT 'PLATFORM_DEFAULT',
    "verification_status" "email_verification_status" NOT NULL DEFAULT 'UNVERIFIED',
    "from_name" TEXT,
    "from_address" TEXT,
    "reply_to" TEXT,
    "smtp_host" TEXT,
    "smtp_port" INTEGER,
    "smtp_secure" BOOLEAN NOT NULL DEFAULT false,
    "smtp_username" TEXT,
    "encrypted_password" TEXT,
    "ses_domain" TEXT,
    "ses_ownership_token" TEXT,
    "ses_region" TEXT,
    "ses_dkim_tokens_json" JSONB,
    "ses_dkim_records_json" JSONB,
    "verified_at" TIMESTAMP(3),
    "last_tested_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "smtp_configs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "custom_domains_organization_id_deleted_at_idx" ON "custom_domains"("organization_id", "deleted_at");

-- CreateIndex
CREATE INDEX "custom_domains_hostname_status_deleted_at_idx" ON "custom_domains"("hostname", "status", "deleted_at");

-- CreateIndex
CREATE UNIQUE INDEX "smtp_configs_organization_id_key" ON "smtp_configs"("organization_id");

-- AddForeignKey
ALTER TABLE "custom_domains" ADD CONSTRAINT "custom_domains_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smtp_configs" ADD CONSTRAINT "smtp_configs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Partial Unique Indexes (F009)
CREATE UNIQUE INDEX "custom_domains_active_hostname_uidx" ON "custom_domains"("hostname") WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX "custom_domains_org_primary_uidx" ON "custom_domains"("organization_id") WHERE "is_primary" = true AND "deleted_at" IS NULL;
CREATE UNIQUE INDEX "smtp_configs_ses_domain_uidx" ON "smtp_configs"("ses_domain") WHERE "ses_domain" IS NOT NULL;

