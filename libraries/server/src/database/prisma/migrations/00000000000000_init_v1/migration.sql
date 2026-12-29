-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "email_suppression_reason" AS ENUM ('HARD_BOUNCE', 'COMPLAINT', 'MANUAL');

-- CreateEnum
CREATE TYPE "billing_webhook_status" AS ENUM ('PROCESSING', 'PROCESSED', 'IGNORED', 'FAILED');

-- CreateEnum
CREATE TYPE "credential_standard" AS ENUM ('OBV3');

-- CreateEnum
CREATE TYPE "org_key_status" AS ENUM ('ACTIVE', 'RETIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "org_key_origin" AS ENUM ('GENERATED', 'BYOK');

-- CreateEnum
CREATE TYPE "credential_status" AS ENUM ('PENDING', 'PROCESSING', 'ACTIVE', 'SUSPENDED', 'REVOKED', 'EXPIRED', 'FAILED');

-- CreateEnum
CREATE TYPE "status_list_purpose" AS ENUM ('REVOCATION', 'SUSPENSION');

-- CreateEnum
CREATE TYPE "credential_status_mode" AS ENUM ('REVOCATION_ONLY', 'SUSPENSION_ONLY', 'REVOCATION_AND_SUSPENSION', 'NONE');

-- CreateEnum
CREATE TYPE "artifact_kind" AS ENUM ('CERTIFICATE', 'BADGE', 'TRANSCRIPT', 'LETTER', 'SYLLABUS', 'TRAINING_RECORD', 'ASSESSMENT', 'TRANSLATION', 'ATTACHMENT');

-- CreateEnum
CREATE TYPE "credential_visibility" AS ENUM ('PUBLIC', 'UNLISTED_NOINDEX', 'OWNER_OTP_ONLY');

-- CreateEnum
CREATE TYPE "design_kind" AS ENUM ('CERTIFICATE', 'BADGE');

-- CreateEnum
CREATE TYPE "design_preset" AS ENUM ('A4_LANDSCAPE', 'A4_PORTRAIT', 'LETTER_LANDSCAPE', 'LETTER_PORTRAIT', 'BADGE_SQUARE', 'CUSTOM');

-- CreateEnum
CREATE TYPE "design_tint_mode" AS ENUM ('ORG_BRAND', 'CUSTOM', 'ORIGINAL');

-- CreateEnum
CREATE TYPE "endorsed_target_type" AS ENUM ('PROFILE', 'ACHIEVEMENT', 'CREDENTIAL');

-- CreateEnum
CREATE TYPE "api_key_mode" AS ENUM ('LIVE', 'TEST');

-- CreateEnum
CREATE TYPE "batch_status" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'PARTIAL_FAILURE', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "webhook_delivery_status" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "custom_domain_status" AS ENUM ('PENDING_DNS', 'PENDING_TLS', 'ACTIVE', 'FAILED');

-- CreateEnum
CREATE TYPE "email_config_mode" AS ENUM ('PLATFORM_DEFAULT', 'CUSTOM_SMTP', 'SES_DKIM');

-- CreateEnum
CREATE TYPE "email_verification_status" AS ENUM ('UNVERIFIED', 'PENDING', 'VERIFIED', 'FAILED');

-- CreateEnum
CREATE TYPE "email_delivery_kind" AS ENUM ('INITIAL_CLAIM', 'RESEND', 'REMINDER_OPEN', 'REMINDER_SHARE', 'REMINDER_EXPIRY', 'REMINDER_EXPIRED', 'TEST');

-- CreateEnum
CREATE TYPE "email_delivery_status" AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'OPENED', 'CLICKED', 'SOFT_BOUNCED', 'HARD_BOUNCED', 'COMPLAINED', 'FAILED', 'SUPPRESSED');

-- CreateEnum
CREATE TYPE "roster_preflight_status" AS ENUM ('STAGED', 'DISPATCHED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "lms_trigger_source" AS ENUM ('LTI_LAUNCH', 'WEBHOOK');

-- CreateEnum
CREATE TYPE "lms_issuance_status" AS ENUM ('PROCESSING', 'ISSUED', 'SKIPPED_SCORE', 'FAILED');

-- CreateEnum
CREATE TYPE "billing_meter_delivery_status" AS ENUM ('PENDING', 'REPORTED', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "async_job_type" AS ENUM ('BATCH_ISSUANCE', 'CREDENTIAL_RENDER', 'CREDENTIAL_RERENDER', 'RECIPIENT_EMAIL', 'WEBHOOK_DELIVERY', 'LMS_ISSUANCE', 'DATA_EXPORT');

-- CreateEnum
CREATE TYPE "async_job_status" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'PARTIAL_FAILURE', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "audit_actor_type" AS ENUM ('USER', 'API_KEY', 'MCP_OAUTH', 'SYSTEM', 'LMS', 'WEBHOOK');

-- CreateEnum
CREATE TYPE "dsar_request_type" AS ENUM ('EXPORT', 'ERASURE');

-- CreateEnum
CREATE TYPE "dsar_request_status" AS ENUM ('PROCESSING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "system_meta" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "system_meta_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT,
    "key" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "description" TEXT,
    "permissions" TEXT[],
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "avatar_url" TEXT,
    "password_hash" TEXT,
    "email_verified_at" TIMESTAMP(3),
    "suspended_at" TIMESTAMP(3),
    "suspension_reason" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_identities" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_account_id" TEXT NOT NULL,
    "email" TEXT,
    "display_name" TEXT,
    "avatar_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "oauth_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "family_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "replaced_by_token_id" TEXT,
    "user_agent" TEXT,
    "ip_address" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_verification_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_verification_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_suppressions" (
    "id" TEXT NOT NULL,
    "email_hash" TEXT NOT NULL,
    "domain_preview" TEXT,
    "reason" "email_suppression_reason" NOT NULL,
    "provider" TEXT NOT NULL,
    "source_event_id" TEXT,
    "diagnostic_code" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),

    CONSTRAINT "email_suppressions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizations" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "logo_url" TEXT,
    "logo_storage_key" TEXT,
    "brand_primary_color" TEXT,
    "favicon_url" TEXT,
    "hide_credify_branding" BOOLEAN NOT NULL DEFAULT false,
    "issuer_website_url" TEXT,
    "portal_support_email" TEXT,
    "portal_footer_text" TEXT,
    "linkedin_organization_id" TEXT,
    "default_locale" TEXT NOT NULL DEFAULT 'en',
    "search_engine_indexing" BOOLEAN NOT NULL DEFAULT true,
    "verified_domain" TEXT,
    "verified_domain_source" TEXT,
    "domain_verified_at" TIMESTAMP(3),
    "pending_domain_verification_host" TEXT,
    "pending_domain_verification_token" TEXT,
    "attached_endorsements_json" JSONB,
    "plan_key" TEXT NOT NULL DEFAULT 'free',
    "billing_interval" TEXT,
    "has_had_subscription" BOOLEAN NOT NULL DEFAULT false,
    "trial_ends_at" TIMESTAMP(3),
    "plan_overrides_json" JSONB,
    "quota_grace_alerted_at" TIMESTAMP(3),
    "stripe_customer_id" TEXT,
    "stripe_subscription_id" TEXT,
    "extra_credits" INTEGER NOT NULL DEFAULT 0,
    "period_credentials_issued" INTEGER NOT NULL DEFAULT 0,
    "period_test_credentials_issued" INTEGER NOT NULL DEFAULT 0,
    "test_period_start" TIMESTAMP(3),
    "annual_credentials_issued" INTEGER NOT NULL DEFAULT 0,
    "annual_period_start" TIMESTAMP(3),
    "annual_period_end" TIMESTAMP(3),
    "active_designs_count" INTEGER NOT NULL DEFAULT 0,
    "storage_used_bytes" BIGINT NOT NULL DEFAULT 0,
    "billing_period_start" TIMESTAMP(3),
    "billing_period_end" TIMESTAMP(3),
    "suspended_at" TIMESTAMP(3),
    "suspension_reason" TEXT,
    "quarantine_public_portal" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_webhook_events" (
    "id" TEXT NOT NULL,
    "stripe_event_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "organization_id" TEXT,
    "status" "billing_webhook_status" NOT NULL,
    "error_message" TEXT,
    "processed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "billing_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_members" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "org_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspaces" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "display_name" TEXT,
    "logo_url" TEXT,
    "logo_storage_key" TEXT,
    "brand_primary_color" TEXT,
    "favicon_url" TEXT,
    "issuer_website_url" TEXT,
    "portal_support_email" TEXT,
    "portal_footer_text" TEXT,
    "linkedin_organization_id" TEXT,
    "default_locale" TEXT,
    "search_engine_indexing" BOOLEAN,
    "monthly_issued_cap" INTEGER,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workspaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspace_members" (
    "id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workspace_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "org_invites" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT,
    "email" TEXT NOT NULL,
    "role_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "invited_by_user_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "accepted_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "org_invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_keys" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "key_fragment" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL DEFAULT 'Ed25519',
    "origin" "org_key_origin" NOT NULL DEFAULT 'GENERATED',
    "status" "org_key_status" NOT NULL DEFAULT 'ACTIVE',
    "signer_provider" TEXT NOT NULL DEFAULT 'LOCAL_ENCRYPTED',
    "external_key_ref" TEXT,
    "key_usage" TEXT NOT NULL DEFAULT 'ASSERTION',
    "public_key_multibase" TEXT NOT NULL,
    "public_key_jwk_json" JSONB NOT NULL,
    "encrypted_private_key" TEXT,
    "fingerprint" TEXT NOT NULL,
    "rotated_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "revocation_reason" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organization_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "status_lists" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "signing_key_id" TEXT,
    "shard_number" INTEGER NOT NULL,
    "purpose" "status_list_purpose" NOT NULL DEFAULT 'REVOCATION',
    "bit_length" INTEGER NOT NULL DEFAULT 131072,
    "next_available_index" INTEGER NOT NULL DEFAULT 0,
    "encoded_list" TEXT NOT NULL,
    "signed_list_credential_json" JSONB,
    "is_full" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "status_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "issued_credentials" (
    "id" TEXT NOT NULL,
    "public_code" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "signing_key_id" TEXT,
    "issuer_did" TEXT NOT NULL,
    "standard_type" "credential_standard" NOT NULL DEFAULT 'OBV3',
    "proof_format" TEXT NOT NULL DEFAULT 'DATA_INTEGRITY',
    "status" "credential_status" NOT NULL DEFAULT 'ACTIVE',
    "status_mode" "credential_status_mode" NOT NULL DEFAULT 'REVOCATION_ONLY',
    "visibility" "credential_visibility" NOT NULL DEFAULT 'PUBLIC',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "recipient_name" TEXT NOT NULL,
    "recipient_email" TEXT NOT NULL,
    "recipient_email_hash" TEXT NOT NULL,
    "identity_salt" TEXT NOT NULL,
    "achievement_name" TEXT NOT NULL,
    "achievement_description" TEXT NOT NULL,
    "achievement_criteria_narrative" TEXT,
    "achievement_image_url" TEXT,
    "achievement_type" TEXT,
    "achievement_metadata_json" JSONB,
    "subject_metadata_json" JSONB,
    "evidence_json" JSONB,
    "custom_fields_json" JSONB,
    "cryptosuite" TEXT NOT NULL DEFAULT 'eddsa-rdfc-2022',
    "mandatory_pointers_json" JSONB,
    "signed_payload_json" JSONB,
    "signed_payload_compact" TEXT,
    "public_signed_payload_json" JSONB,
    "proof_summary_json" JSONB NOT NULL,
    "status_list_id" TEXT,
    "status_list_index" INTEGER,
    "suspension_status_list_id" TEXT,
    "suspension_status_list_index" INTEGER,
    "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),
    "suspended_at" TIMESTAMP(3),
    "suspension_reason" TEXT,
    "revoked_at" TIMESTAMP(3),
    "revocation_reason" TEXT,
    "certificate_pdf_key" TEXT,
    "certificate_png_key" TEXT,
    "certificate_svg_key" TEXT,
    "badge_png_key" TEXT,
    "badge_svg_key" TEXT,
    "og_image_key" TEXT,
    "design_snapshot_json" JSONB,
    "achievement_id" TEXT,
    "certificate_design_id" TEXT,
    "badge_design_id" TEXT,
    "batch_id" TEXT,
    "external_id" TEXT,
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "send_recipient_email" BOOLEAN NOT NULL DEFAULT true,
    "temporal_workflow_id" TEXT,
    "first_viewed_at" TIMESTAMP(3),
    "claimed_at" TIMESTAMP(3),
    "erased_at" TIMESTAMP(3),
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "issued_credentials_pkey" PRIMARY KEY ("id")
);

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
    "default_status_mode" "credential_status_mode" NOT NULL DEFAULT 'REVOCATION_ONLY',
    "default_expires_in_days" INTEGER,
    "default_locale" TEXT,
    "search_engine_indexing" BOOLEAN,
    "default_visibility" "credential_visibility" NOT NULL DEFAULT 'PUBLIC',
    "prevent_duplicate_recipient_email" BOOLEAN NOT NULL DEFAULT false,
    "is_public_catalog" BOOLEAN NOT NULL DEFAULT false,
    "enroll_url" TEXT,
    "email_subject_template" TEXT,
    "email_intro_text" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "achievements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "achievement_design_attachments" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "achievement_id" TEXT NOT NULL,
    "design_template_id" TEXT NOT NULL,
    "kind" "artifact_kind" NOT NULL,
    "label" TEXT NOT NULL,
    "locale" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "visibility" "credential_visibility" NOT NULL DEFAULT 'PUBLIC',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "achievement_design_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "issued_credential_artifacts" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "credential_id" TEXT NOT NULL,
    "design_template_id" TEXT,
    "kind" "artifact_kind" NOT NULL,
    "label" TEXT NOT NULL,
    "locale" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "visibility" "credential_visibility" NOT NULL DEFAULT 'PUBLIC',
    "pdf_storage_key" TEXT,
    "png_storage_key" TEXT,
    "svg_storage_key" TEXT,
    "design_snapshot_json" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "issued_credential_artifacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "issued_endorsements" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "signing_key_id" TEXT,
    "issuer_did" TEXT NOT NULL,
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

-- CreateTable
CREATE TABLE "issuance_batches" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "achievement_id" TEXT,
    "certificate_design_id" TEXT,
    "badge_design_id" TEXT,
    "status" "batch_status" NOT NULL DEFAULT 'QUEUED',
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "source_file_name" TEXT,
    "total_count" INTEGER NOT NULL,
    "processed_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "items_storage_key" TEXT NOT NULL,
    "errors_storage_key" TEXT,
    "temporal_workflow_id" TEXT,
    "errors_json" JSONB,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "issuance_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_keys" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mode" "api_key_mode" NOT NULL DEFAULT 'LIVE',
    "key_prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "scopes" TEXT[],
    "api_version" TEXT NOT NULL DEFAULT '2027-01-01',
    "created_by_user_id" TEXT,
    "last_used_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_endpoints" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "description" TEXT,
    "events" TEXT[],
    "encrypted_secret" TEXT NOT NULL,
    "previous_encrypted_secret" TEXT,
    "previous_secret_expires_at" TIMESTAMP(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "webhook_endpoint_id" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "payload_json" JSONB NOT NULL,
    "status" "webhook_delivery_status" NOT NULL DEFAULT 'PENDING',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "http_status" INTEGER,
    "response_body_preview" TEXT,
    "error_message" TEXT,
    "replayed_from_delivery_id" TEXT,
    "next_attempt_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_records" (
    "id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "status_code" INTEGER,
    "response_json" JSONB,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "custom_domains" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT,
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
CREATE TABLE "organization_ses_domains" (
    "ses_domain" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_ses_domains_pkey" PRIMARY KEY ("ses_domain")
);

-- CreateTable
CREATE TABLE "smtp_configs" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT,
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

-- CreateTable
CREATE TABLE "email_deliveries" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT,
    "credential_id" TEXT,
    "recipient_email_hash" TEXT NOT NULL,
    "kind" "email_delivery_kind" NOT NULL DEFAULT 'INITIAL_CLAIM',
    "provider" TEXT NOT NULL,
    "provider_message_id" TEXT,
    "status" "email_delivery_status" NOT NULL DEFAULT 'QUEUED',
    "bounce_type" TEXT,
    "bounce_reason" TEXT,
    "error_summary" TEXT,
    "sent_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "opened_at" TIMESTAMP(3),
    "clicked_at" TIMESTAMP(3),
    "bounced_at" TIMESTAMP(3),
    "complained_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "email_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roster_preflights" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "achievement_id" TEXT,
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

-- CreateTable
CREATE TABLE "credential_analytics_daily" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "achievement_id" TEXT,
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
    "shares_linkedin_profile_count" INTEGER NOT NULL DEFAULT 0,
    "shares_linkedin_feed_count" INTEGER NOT NULL DEFAULT 0,
    "shares_copy_link_count" INTEGER NOT NULL DEFAULT 0,
    "shares_x_count" INTEGER NOT NULL DEFAULT 0,
    "shares_email_count" INTEGER NOT NULL DEFAULT 0,
    "shares_wallet_count" INTEGER NOT NULL DEFAULT 0,
    "shares_embed_count" INTEGER NOT NULL DEFAULT 0,
    "shares_other_count" INTEGER NOT NULL DEFAULT 0,
    "cta_clicks_count" INTEGER NOT NULL DEFAULT 0,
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
    "learner_did" TEXT,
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

-- CreateTable
CREATE TABLE "learner_external_credentials" (
    "id" TEXT NOT NULL,
    "learner_profile_id" TEXT NOT NULL,
    "credential_uri" TEXT NOT NULL,
    "issuer_id" TEXT NOT NULL,
    "issuer_name" TEXT,
    "achievement_name" TEXT,
    "proof_format" TEXT NOT NULL,
    "cryptosuite" TEXT,
    "raw_payload_json" JSONB,
    "raw_compact_jws" TEXT,
    "recipient_verified" BOOLEAN NOT NULL DEFAULT false,
    "valid_from" TIMESTAMP(3),
    "valid_until" TIMESTAMP(3),
    "is_visible" BOOLEAN NOT NULL DEFAULT false,
    "source_client_id" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "learner_external_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "obv3_oauth_clients" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "client_secret_hash" TEXT,
    "client_name" TEXT NOT NULL,
    "client_uri" TEXT NOT NULL,
    "logo_uri" TEXT,
    "tos_uri" TEXT,
    "policy_uri" TEXT,
    "software_id" TEXT,
    "software_version" TEXT,
    "contacts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "redirect_uris" TEXT[],
    "grant_types" TEXT[],
    "response_types" TEXT[],
    "token_endpoint_auth_method" TEXT NOT NULL DEFAULT 'client_secret_basic',
    "scope" TEXT,
    "registration_ip_hash" TEXT,
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "obv3_oauth_clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "obv3_oauth_authorization_codes" (
    "id" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "learner_profile_id" TEXT NOT NULL,
    "scopes" TEXT[],
    "redirect_uri" TEXT NOT NULL,
    "code_challenge" TEXT,
    "code_challenge_method" TEXT,
    "state" TEXT,
    "token_family_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "obv3_oauth_authorization_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "obv3_oauth_tokens" (
    "id" TEXT NOT NULL,
    "family_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "learner_profile_id" TEXT NOT NULL,
    "scopes" TEXT[],
    "access_token_prefix" TEXT NOT NULL,
    "access_token_hash" TEXT NOT NULL,
    "refresh_token_hash" TEXT NOT NULL,
    "access_expires_at" TIMESTAMP(3) NOT NULL,
    "refresh_expires_at" TIMESTAMP(3) NOT NULL,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "replaced_by_token_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "obv3_oauth_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_oauth_clients" (
    "id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "client_secret_hash" TEXT,
    "client_name" TEXT NOT NULL,
    "client_uri" TEXT,
    "logo_uri" TEXT,
    "redirect_uris" TEXT[],
    "grant_types" TEXT[],
    "response_types" TEXT[],
    "token_endpoint_auth_method" TEXT NOT NULL DEFAULT 'none',
    "scope" TEXT,
    "registration_ip_hash" TEXT,
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mcp_oauth_clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_oauth_authorization_codes" (
    "id" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "mode" "api_key_mode" NOT NULL DEFAULT 'TEST',
    "scopes" TEXT[],
    "redirect_uri" TEXT NOT NULL,
    "code_challenge" TEXT NOT NULL,
    "code_challenge_method" TEXT NOT NULL DEFAULT 'S256',
    "resource" TEXT,
    "token_family_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_oauth_authorization_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_oauth_tokens" (
    "id" TEXT NOT NULL,
    "family_id" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "mode" "api_key_mode" NOT NULL,
    "scopes" TEXT[],
    "access_token_prefix" TEXT NOT NULL,
    "access_token_hash" TEXT NOT NULL,
    "refresh_token_hash" TEXT NOT NULL,
    "access_expires_at" TIMESTAMP(3) NOT NULL,
    "refresh_expires_at" TIMESTAMP(3) NOT NULL,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "replaced_by_token_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mcp_oauth_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lms_registrations" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'lti-1.3',
    "name" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "deployment_id" TEXT,
    "auth_login_url" TEXT NOT NULL,
    "auth_token_url" TEXT NOT NULL,
    "jwks_url" TEXT NOT NULL,
    "platform_instance_origin" TEXT,
    "tool_key_kid" TEXT NOT NULL,
    "tool_public_key_jwk_json" JSONB NOT NULL,
    "encrypted_tool_private_key" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_launched_at" TIMESTAMP(3),
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lms_registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lms_course_rules" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "registration_id" TEXT NOT NULL,
    "achievement_id" TEXT NOT NULL,
    "context_id" TEXT NOT NULL,
    "context_title" TEXT,
    "resource_link_id" TEXT,
    "minimum_score_pct" INTEGER,
    "ags_line_item_url" TEXT,
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "send_recipient_email" BOOLEAN NOT NULL DEFAULT true,
    "encrypted_webhook_secret" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lms_course_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lms_issuance_events" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "registration_id" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "trigger_source" "lms_trigger_source" NOT NULL,
    "external_event_id" TEXT NOT NULL,
    "lms_user_sub" TEXT NOT NULL,
    "recipient_email" TEXT NOT NULL,
    "recipient_name" TEXT NOT NULL,
    "status" "lms_issuance_status" NOT NULL,
    "score_pct" DOUBLE PRECISION,
    "credential_id" TEXT,
    "error_message" TEXT,
    "processed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lms_issuance_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "apple_wallet_device_registrations" (
    "id" TEXT NOT NULL,
    "credential_id" TEXT NOT NULL,
    "device_library_identifier" TEXT NOT NULL,
    "pass_type_identifier" TEXT NOT NULL,
    "encrypted_push_token" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "apple_wallet_device_registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_meter_deliveries" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "meter_event_name" TEXT NOT NULL,
    "idempotency_identifier" TEXT NOT NULL,
    "value" INTEGER NOT NULL,
    "status" "billing_meter_delivery_status" NOT NULL DEFAULT 'PENDING',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "event_timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reported_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "billing_meter_deliveries_pkey" PRIMARY KEY ("id")
);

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

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT,
    "actor_type" "audit_actor_type" NOT NULL,
    "actor_id" TEXT,
    "actor_label" TEXT,
    "action" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT,
    "metadata_json" JSONB,
    "ip_hash" TEXT,
    "request_id" TEXT,
    "trace_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_subject_requests" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "type" "dsar_request_type" NOT NULL,
    "status" "dsar_request_status" NOT NULL DEFAULT 'PROCESSING',
    "subject_email_hash" TEXT NOT NULL,
    "requested_by_user_id" TEXT,
    "affected_credentials_count" INTEGER NOT NULL DEFAULT 0,
    "affected_events_count" INTEGER NOT NULL DEFAULT 0,
    "export_storage_key" TEXT,
    "error_message" TEXT,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_subject_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "storage_object_stats" (
    "storage_key" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "category" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "storage_object_stats_pkey" PRIMARY KEY ("storage_key")
);

-- CreateIndex
CREATE INDEX "roles_organization_id_idx" ON "roles"("organization_id");

-- CreateIndex
CREATE INDEX "users_email_deleted_at_idx" ON "users"("email", "deleted_at");

-- CreateIndex
CREATE INDEX "users_suspended_at_idx" ON "users"("suspended_at");

-- CreateIndex
CREATE INDEX "oauth_identities_user_id_idx" ON "oauth_identities"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_identities_provider_provider_account_id_key" ON "oauth_identities"("provider", "provider_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_expires_at_idx" ON "refresh_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "password_reset_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "password_reset_tokens_user_id_idx" ON "password_reset_tokens"("user_id");

-- CreateIndex
CREATE INDEX "password_reset_tokens_expires_at_idx" ON "password_reset_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_verification_tokens_token_hash_key" ON "email_verification_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "email_verification_tokens_user_id_created_at_idx" ON "email_verification_tokens"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "email_verification_tokens_expires_at_idx" ON "email_verification_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_suppressions_email_hash_key" ON "email_suppressions"("email_hash");

-- CreateIndex
CREATE INDEX "email_suppressions_reason_created_at_idx" ON "email_suppressions"("reason", "created_at");

-- CreateIndex
CREATE INDEX "email_suppressions_expires_at_idx" ON "email_suppressions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_stripe_customer_id_key" ON "organizations"("stripe_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_stripe_subscription_id_key" ON "organizations"("stripe_subscription_id");

-- CreateIndex
CREATE INDEX "organizations_slug_deleted_at_idx" ON "organizations"("slug", "deleted_at");

-- CreateIndex
CREATE INDEX "organizations_deleted_at_idx" ON "organizations"("deleted_at");

-- CreateIndex
CREATE INDEX "organizations_plan_key_deleted_at_idx" ON "organizations"("plan_key", "deleted_at");

-- CreateIndex
CREATE INDEX "organizations_suspended_at_idx" ON "organizations"("suspended_at");

-- CreateIndex
CREATE INDEX "organizations_verified_domain_idx" ON "organizations"("verified_domain");

-- CreateIndex
CREATE UNIQUE INDEX "billing_webhook_events_stripe_event_id_key" ON "billing_webhook_events"("stripe_event_id");

-- CreateIndex
CREATE INDEX "billing_webhook_events_organization_id_created_at_idx" ON "billing_webhook_events"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "billing_webhook_events_status_created_at_idx" ON "billing_webhook_events"("status", "created_at");

-- CreateIndex
CREATE INDEX "org_members_user_id_idx" ON "org_members"("user_id");

-- CreateIndex
CREATE INDEX "org_members_organization_id_role_id_idx" ON "org_members"("organization_id", "role_id");

-- CreateIndex
CREATE UNIQUE INDEX "org_members_organization_id_user_id_key" ON "org_members"("organization_id", "user_id");

-- CreateIndex
CREATE INDEX "workspaces_organization_id_slug_deleted_at_idx" ON "workspaces"("organization_id", "slug", "deleted_at");

-- CreateIndex
CREATE INDEX "workspaces_organization_id_deleted_at_idx" ON "workspaces"("organization_id", "deleted_at");

-- CreateIndex
CREATE INDEX "workspace_members_user_id_idx" ON "workspace_members"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "workspace_members_workspace_id_user_id_key" ON "workspace_members"("workspace_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "org_invites_token_hash_key" ON "org_invites"("token_hash");

-- CreateIndex
CREATE INDEX "org_invites_organization_id_email_idx" ON "org_invites"("organization_id", "email");

-- CreateIndex
CREATE INDEX "org_invites_expires_at_idx" ON "org_invites"("expires_at");

-- CreateIndex
CREATE INDEX "organization_keys_organization_id_status_deleted_at_idx" ON "organization_keys"("organization_id", "status", "deleted_at");

-- CreateIndex
CREATE INDEX "organization_keys_organization_id_algorithm_key_usage_statu_idx" ON "organization_keys"("organization_id", "algorithm", "key_usage", "status", "deleted_at");

-- CreateIndex
CREATE UNIQUE INDEX "organization_keys_organization_id_key_fragment_key" ON "organization_keys"("organization_id", "key_fragment");

-- CreateIndex
CREATE INDEX "status_lists_organization_id_purpose_is_full_idx" ON "status_lists"("organization_id", "purpose", "is_full");

-- CreateIndex
CREATE UNIQUE INDEX "status_lists_organization_id_purpose_shard_number_key" ON "status_lists"("organization_id", "purpose", "shard_number");

-- CreateIndex
CREATE UNIQUE INDEX "issued_credentials_public_code_key" ON "issued_credentials"("public_code");

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_workspace_id_deleted_at__idx" ON "issued_credentials"("organization_id", "workspace_id", "deleted_at", "created_at", "id");

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_workspace_id_status_vali_idx" ON "issued_credentials"("organization_id", "workspace_id", "status", "valid_from");

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_workspace_id_achievement_idx" ON "issued_credentials"("organization_id", "workspace_id", "achievement_type");

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_issuer_did_deleted_at_idx" ON "issued_credentials"("organization_id", "issuer_did", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_credentials_achievement_id_deleted_at_idx" ON "issued_credentials"("achievement_id", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_credentials_workspace_id_achievement_id_recipient_em_idx" ON "issued_credentials"("workspace_id", "achievement_id", "recipient_email_hash", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_credentials_certificate_design_id_idx" ON "issued_credentials"("certificate_design_id");

-- CreateIndex
CREATE INDEX "issued_credentials_badge_design_id_idx" ON "issued_credentials"("badge_design_id");

-- CreateIndex
CREATE INDEX "issued_credentials_workspace_id_status_deleted_at_idx" ON "issued_credentials"("workspace_id", "status", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_credentials_workspace_id_is_test_deleted_at_idx" ON "issued_credentials"("workspace_id", "is_test", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_credentials_workspace_id_external_id_idx" ON "issued_credentials"("workspace_id", "external_id");

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_is_test_status_deleted_a_idx" ON "issued_credentials"("organization_id", "is_test", "status", "deleted_at", "expires_at");

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_recipient_email_idx" ON "issued_credentials"("organization_id", "recipient_email");

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_recipient_email_hash_idx" ON "issued_credentials"("organization_id", "recipient_email_hash");

-- CreateIndex
CREATE INDEX "issued_credentials_batch_id_idx" ON "issued_credentials"("batch_id");

-- CreateIndex
CREATE INDEX "issued_credentials_recipient_email_idx" ON "issued_credentials"("recipient_email");

-- CreateIndex
CREATE INDEX "issued_credentials_recipient_email_hash_idx" ON "issued_credentials"("recipient_email_hash");

-- CreateIndex
CREATE UNIQUE INDEX "issued_credentials_status_list_id_status_list_index_key" ON "issued_credentials"("status_list_id", "status_list_index");

-- CreateIndex
CREATE UNIQUE INDEX "issued_credentials_suspension_status_list_id_suspension_sta_key" ON "issued_credentials"("suspension_status_list_id", "suspension_status_list_index");

-- CreateIndex
CREATE INDEX "design_templates_organization_id_workspace_id_deleted_at_cr_idx" ON "design_templates"("organization_id", "workspace_id", "deleted_at", "created_at", "id");

-- CreateIndex
CREATE INDEX "design_templates_organization_id_workspace_id_kind_deleted__idx" ON "design_templates"("organization_id", "workspace_id", "kind", "deleted_at");

-- CreateIndex
CREATE INDEX "achievements_organization_id_workspace_id_deleted_at_create_idx" ON "achievements"("organization_id", "workspace_id", "deleted_at", "created_at", "id");

-- CreateIndex
CREATE INDEX "achievements_organization_id_workspace_id_achievement_type_idx" ON "achievements"("organization_id", "workspace_id", "achievement_type");

-- CreateIndex
CREATE INDEX "achievements_certificate_design_id_idx" ON "achievements"("certificate_design_id");

-- CreateIndex
CREATE INDEX "achievements_badge_design_id_idx" ON "achievements"("badge_design_id");

-- CreateIndex
CREATE INDEX "achievement_design_attachments_achievement_id_sort_order_idx" ON "achievement_design_attachments"("achievement_id", "sort_order");

-- CreateIndex
CREATE INDEX "achievement_design_attachments_design_template_id_idx" ON "achievement_design_attachments"("design_template_id");

-- CreateIndex
CREATE INDEX "achievement_design_attachments_organization_id_workspace_id_idx" ON "achievement_design_attachments"("organization_id", "workspace_id");

-- CreateIndex
CREATE INDEX "issued_credential_artifacts_credential_id_sort_order_idx" ON "issued_credential_artifacts"("credential_id", "sort_order");

-- CreateIndex
CREATE INDEX "issued_credential_artifacts_organization_id_workspace_id_cr_idx" ON "issued_credential_artifacts"("organization_id", "workspace_id", "credential_id");

-- CreateIndex
CREATE INDEX "issued_endorsements_organization_id_workspace_id_deleted_at_idx" ON "issued_endorsements"("organization_id", "workspace_id", "deleted_at", "created_at", "id");

-- CreateIndex
CREATE INDEX "issued_endorsements_organization_id_issuer_did_deleted_at_idx" ON "issued_endorsements"("organization_id", "issuer_did", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_endorsements_organization_id_status_deleted_at_idx" ON "issued_endorsements"("organization_id", "status", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_endorsements_workspace_id_is_test_deleted_at_idx" ON "issued_endorsements"("workspace_id", "is_test", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_endorsements_workspace_id_external_id_idx" ON "issued_endorsements"("workspace_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "issued_endorsements_status_list_id_status_list_index_key" ON "issued_endorsements"("status_list_id", "status_list_index");

-- CreateIndex
CREATE INDEX "issuance_batches_organization_id_workspace_id_created_at_id_idx" ON "issuance_batches"("organization_id", "workspace_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "issuance_batches_organization_id_workspace_id_is_test_creat_idx" ON "issuance_batches"("organization_id", "workspace_id", "is_test", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_key_hash_key" ON "api_keys"("key_hash");

-- CreateIndex
CREATE INDEX "api_keys_organization_id_workspace_id_revoked_at_idx" ON "api_keys"("organization_id", "workspace_id", "revoked_at");

-- CreateIndex
CREATE INDEX "webhook_endpoints_organization_id_workspace_id_is_active_de_idx" ON "webhook_endpoints"("organization_id", "workspace_id", "is_active", "deleted_at");

-- CreateIndex
CREATE INDEX "webhook_endpoints_organization_id_workspace_id_deleted_at_c_idx" ON "webhook_endpoints"("organization_id", "workspace_id", "deleted_at", "created_at", "id");

-- CreateIndex
CREATE INDEX "webhook_deliveries_webhook_endpoint_id_created_at_id_idx" ON "webhook_deliveries"("webhook_endpoint_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "webhook_deliveries_organization_id_workspace_id_created_at__idx" ON "webhook_deliveries"("organization_id", "workspace_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "webhook_deliveries_workspace_id_status_created_at_idx" ON "webhook_deliveries"("workspace_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "idempotency_records_expires_at_idx" ON "idempotency_records"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_records_workspace_id_method_path_idempotency_ke_key" ON "idempotency_records"("workspace_id", "method", "path", "idempotency_key");

-- CreateIndex
CREATE INDEX "custom_domains_organization_id_deleted_at_idx" ON "custom_domains"("organization_id", "deleted_at");

-- CreateIndex
CREATE INDEX "custom_domains_organization_id_workspace_id_deleted_at_idx" ON "custom_domains"("organization_id", "workspace_id", "deleted_at");

-- CreateIndex
CREATE INDEX "custom_domains_hostname_status_deleted_at_idx" ON "custom_domains"("hostname", "status", "deleted_at");

-- CreateIndex
CREATE INDEX "organization_ses_domains_organization_id_idx" ON "organization_ses_domains"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "organization_ses_domains_organization_id_ses_domain_key" ON "organization_ses_domains"("organization_id", "ses_domain");

-- CreateIndex
CREATE INDEX "smtp_configs_organization_id_workspace_id_idx" ON "smtp_configs"("organization_id", "workspace_id");

-- CreateIndex
CREATE INDEX "email_deliveries_organization_id_workspace_id_created_at_idx" ON "email_deliveries"("organization_id", "workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "email_deliveries_credential_id_created_at_idx" ON "email_deliveries"("credential_id", "created_at");

-- CreateIndex
CREATE INDEX "email_deliveries_provider_provider_message_id_idx" ON "email_deliveries"("provider", "provider_message_id");

-- CreateIndex
CREATE INDEX "email_deliveries_organization_id_recipient_email_hash_creat_idx" ON "email_deliveries"("organization_id", "recipient_email_hash", "created_at");

-- CreateIndex
CREATE INDEX "email_deliveries_created_at_idx" ON "email_deliveries"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "roster_preflights_dispatched_batch_id_key" ON "roster_preflights"("dispatched_batch_id");

-- CreateIndex
CREATE INDEX "roster_preflights_organization_id_workspace_id_created_at_idx" ON "roster_preflights"("organization_id", "workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "roster_preflights_expires_at_status_idx" ON "roster_preflights"("expires_at", "status");

-- CreateIndex
CREATE INDEX "credential_analytics_daily_organization_id_workspace_id_dat_idx" ON "credential_analytics_daily"("organization_id", "workspace_id", "date");

-- CreateIndex
CREATE INDEX "credential_analytics_daily_workspace_id_achievement_id_date_idx" ON "credential_analytics_daily"("workspace_id", "achievement_id", "date");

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

-- CreateIndex
CREATE INDEX "learner_external_credentials_learner_profile_id_deleted_at__idx" ON "learner_external_credentials"("learner_profile_id", "deleted_at", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "obv3_oauth_clients_client_id_key" ON "obv3_oauth_clients"("client_id");

-- CreateIndex
CREATE INDEX "obv3_oauth_clients_created_at_idx" ON "obv3_oauth_clients"("created_at");

-- CreateIndex
CREATE INDEX "obv3_oauth_clients_revoked_at_idx" ON "obv3_oauth_clients"("revoked_at");

-- CreateIndex
CREATE UNIQUE INDEX "obv3_oauth_authorization_codes_code_hash_key" ON "obv3_oauth_authorization_codes"("code_hash");

-- CreateIndex
CREATE INDEX "obv3_oauth_authorization_codes_client_id_created_at_idx" ON "obv3_oauth_authorization_codes"("client_id", "created_at");

-- CreateIndex
CREATE INDEX "obv3_oauth_authorization_codes_learner_profile_id_idx" ON "obv3_oauth_authorization_codes"("learner_profile_id");

-- CreateIndex
CREATE INDEX "obv3_oauth_authorization_codes_token_family_id_idx" ON "obv3_oauth_authorization_codes"("token_family_id");

-- CreateIndex
CREATE INDEX "obv3_oauth_authorization_codes_expires_at_idx" ON "obv3_oauth_authorization_codes"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "obv3_oauth_tokens_access_token_hash_key" ON "obv3_oauth_tokens"("access_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "obv3_oauth_tokens_refresh_token_hash_key" ON "obv3_oauth_tokens"("refresh_token_hash");

-- CreateIndex
CREATE INDEX "obv3_oauth_tokens_learner_profile_id_revoked_at_replaced_by_idx" ON "obv3_oauth_tokens"("learner_profile_id", "revoked_at", "replaced_by_token_id");

-- CreateIndex
CREATE INDEX "obv3_oauth_tokens_family_id_idx" ON "obv3_oauth_tokens"("family_id");

-- CreateIndex
CREATE INDEX "obv3_oauth_tokens_refresh_expires_at_idx" ON "obv3_oauth_tokens"("refresh_expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_oauth_clients_client_id_key" ON "mcp_oauth_clients"("client_id");

-- CreateIndex
CREATE INDEX "mcp_oauth_clients_created_at_idx" ON "mcp_oauth_clients"("created_at");

-- CreateIndex
CREATE INDEX "mcp_oauth_clients_revoked_at_idx" ON "mcp_oauth_clients"("revoked_at");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_oauth_authorization_codes_code_hash_key" ON "mcp_oauth_authorization_codes"("code_hash");

-- CreateIndex
CREATE INDEX "mcp_oauth_authorization_codes_client_id_created_at_idx" ON "mcp_oauth_authorization_codes"("client_id", "created_at");

-- CreateIndex
CREATE INDEX "mcp_oauth_authorization_codes_user_id_organization_id_idx" ON "mcp_oauth_authorization_codes"("user_id", "organization_id");

-- CreateIndex
CREATE INDEX "mcp_oauth_authorization_codes_token_family_id_idx" ON "mcp_oauth_authorization_codes"("token_family_id");

-- CreateIndex
CREATE INDEX "mcp_oauth_authorization_codes_expires_at_idx" ON "mcp_oauth_authorization_codes"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_oauth_tokens_access_token_hash_key" ON "mcp_oauth_tokens"("access_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_oauth_tokens_refresh_token_hash_key" ON "mcp_oauth_tokens"("refresh_token_hash");

-- CreateIndex
CREATE INDEX "mcp_oauth_tokens_organization_id_workspace_id_revoked_at_re_idx" ON "mcp_oauth_tokens"("organization_id", "workspace_id", "revoked_at", "replaced_by_token_id");

-- CreateIndex
CREATE INDEX "mcp_oauth_tokens_user_id_revoked_at_idx" ON "mcp_oauth_tokens"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "mcp_oauth_tokens_family_id_idx" ON "mcp_oauth_tokens"("family_id");

-- CreateIndex
CREATE INDEX "mcp_oauth_tokens_refresh_expires_at_idx" ON "mcp_oauth_tokens"("refresh_expires_at");

-- CreateIndex
CREATE INDEX "lms_registrations_organization_id_workspace_id_deleted_at_idx" ON "lms_registrations"("organization_id", "workspace_id", "deleted_at");

-- CreateIndex
CREATE INDEX "lms_registrations_issuer_client_id_deleted_at_idx" ON "lms_registrations"("issuer", "client_id", "deleted_at");

-- CreateIndex
CREATE INDEX "lms_course_rules_organization_id_workspace_id_deleted_at_idx" ON "lms_course_rules"("organization_id", "workspace_id", "deleted_at");

-- CreateIndex
CREATE INDEX "lms_course_rules_registration_id_context_id_resource_link_i_idx" ON "lms_course_rules"("registration_id", "context_id", "resource_link_id", "deleted_at");

-- CreateIndex
CREATE INDEX "lms_issuance_events_organization_id_workspace_id_created_at_idx" ON "lms_issuance_events"("organization_id", "workspace_id", "created_at");

-- CreateIndex
CREATE INDEX "lms_issuance_events_rule_id_external_event_id_idx" ON "lms_issuance_events"("rule_id", "external_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "lms_issuance_events_rule_id_lms_user_sub_key" ON "lms_issuance_events"("rule_id", "lms_user_sub");

-- CreateIndex
CREATE INDEX "apple_wallet_device_registrations_device_library_identifier_idx" ON "apple_wallet_device_registrations"("device_library_identifier", "pass_type_identifier");

-- CreateIndex
CREATE INDEX "apple_wallet_device_registrations_credential_id_idx" ON "apple_wallet_device_registrations"("credential_id");

-- CreateIndex
CREATE UNIQUE INDEX "apple_wallet_device_registrations_device_library_identifier_key" ON "apple_wallet_device_registrations"("device_library_identifier", "pass_type_identifier", "credential_id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_meter_deliveries_idempotency_identifier_key" ON "billing_meter_deliveries"("idempotency_identifier");

-- CreateIndex
CREATE INDEX "billing_meter_deliveries_organization_id_created_at_idx" ON "billing_meter_deliveries"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "billing_meter_deliveries_status_created_at_idx" ON "billing_meter_deliveries"("status", "created_at");

-- CreateIndex
CREATE INDEX "async_jobs_organization_id_workspace_id_created_at_id_idx" ON "async_jobs"("organization_id", "workspace_id", "created_at", "id");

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

-- CreateIndex
CREATE INDEX "audit_logs_organization_id_created_at_id_idx" ON "audit_logs"("organization_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "audit_logs_organization_id_workspace_id_created_at_id_idx" ON "audit_logs"("organization_id", "workspace_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "audit_logs_organization_id_action_created_at_idx" ON "audit_logs"("organization_id", "action", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_organization_id_resource_type_resource_id_idx" ON "audit_logs"("organization_id", "resource_type", "resource_id");

-- CreateIndex
CREATE INDEX "data_subject_requests_organization_id_created_at_idx" ON "data_subject_requests"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "data_subject_requests_organization_id_subject_email_hash_idx" ON "data_subject_requests"("organization_id", "subject_email_hash");

-- CreateIndex
CREATE INDEX "storage_object_stats_organization_id_category_idx" ON "storage_object_stats"("organization_id", "category");

-- CreateIndex
CREATE INDEX "storage_object_stats_category_created_at_idx" ON "storage_object_stats"("category", "created_at");

-- AddForeignKey
ALTER TABLE "roles" ADD CONSTRAINT "roles_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_identities" ADD CONSTRAINT "oauth_identities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_verification_tokens" ADD CONSTRAINT "email_verification_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_webhook_events" ADD CONSTRAINT "billing_webhook_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_members" ADD CONSTRAINT "org_members_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_members" ADD CONSTRAINT "org_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_members" ADD CONSTRAINT "org_members_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_invited_by_user_id_fkey" FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_keys" ADD CONSTRAINT "organization_keys_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "status_lists" ADD CONSTRAINT "status_lists_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "status_lists" ADD CONSTRAINT "status_lists_signing_key_id_fkey" FOREIGN KEY ("signing_key_id") REFERENCES "organization_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_signing_key_id_fkey" FOREIGN KEY ("signing_key_id") REFERENCES "organization_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_status_list_id_fkey" FOREIGN KEY ("status_list_id") REFERENCES "status_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_suspension_status_list_id_fkey" FOREIGN KEY ("suspension_status_list_id") REFERENCES "status_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_achievement_id_fkey" FOREIGN KEY ("achievement_id") REFERENCES "achievements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_certificate_design_id_fkey" FOREIGN KEY ("certificate_design_id") REFERENCES "design_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_badge_design_id_fkey" FOREIGN KEY ("badge_design_id") REFERENCES "design_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credentials" ADD CONSTRAINT "issued_credentials_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "issuance_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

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
ALTER TABLE "achievement_design_attachments" ADD CONSTRAINT "achievement_design_attachments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "achievement_design_attachments" ADD CONSTRAINT "achievement_design_attachments_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "achievement_design_attachments" ADD CONSTRAINT "achievement_design_attachments_achievement_id_fkey" FOREIGN KEY ("achievement_id") REFERENCES "achievements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "achievement_design_attachments" ADD CONSTRAINT "achievement_design_attachments_design_template_id_fkey" FOREIGN KEY ("design_template_id") REFERENCES "design_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credential_artifacts" ADD CONSTRAINT "issued_credential_artifacts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credential_artifacts" ADD CONSTRAINT "issued_credential_artifacts_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credential_artifacts" ADD CONSTRAINT "issued_credential_artifacts_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "issued_credentials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_credential_artifacts" ADD CONSTRAINT "issued_credential_artifacts_design_template_id_fkey" FOREIGN KEY ("design_template_id") REFERENCES "design_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_endorsements" ADD CONSTRAINT "issued_endorsements_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_endorsements" ADD CONSTRAINT "issued_endorsements_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_endorsements" ADD CONSTRAINT "issued_endorsements_signing_key_id_fkey" FOREIGN KEY ("signing_key_id") REFERENCES "organization_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issued_endorsements" ADD CONSTRAINT "issued_endorsements_status_list_id_fkey" FOREIGN KEY ("status_list_id") REFERENCES "status_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issuance_batches" ADD CONSTRAINT "issuance_batches_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issuance_batches" ADD CONSTRAINT "issuance_batches_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issuance_batches" ADD CONSTRAINT "issuance_batches_achievement_id_fkey" FOREIGN KEY ("achievement_id") REFERENCES "achievements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issuance_batches" ADD CONSTRAINT "issuance_batches_certificate_design_id_fkey" FOREIGN KEY ("certificate_design_id") REFERENCES "design_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issuance_batches" ADD CONSTRAINT "issuance_batches_badge_design_id_fkey" FOREIGN KEY ("badge_design_id") REFERENCES "design_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "issuance_batches" ADD CONSTRAINT "issuance_batches_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_endpoint_id_fkey" FOREIGN KEY ("webhook_endpoint_id") REFERENCES "webhook_endpoints"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_domains" ADD CONSTRAINT "custom_domains_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_domains" ADD CONSTRAINT "custom_domains_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_ses_domains" ADD CONSTRAINT "organization_ses_domains_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smtp_configs" ADD CONSTRAINT "smtp_configs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smtp_configs" ADD CONSTRAINT "smtp_configs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "smtp_configs" ADD CONSTRAINT "smtp_configs_organization_id_ses_domain_fkey" FOREIGN KEY ("organization_id", "ses_domain") REFERENCES "organization_ses_domains"("organization_id", "ses_domain") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "issued_credentials"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_preflights" ADD CONSTRAINT "roster_preflights_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_preflights" ADD CONSTRAINT "roster_preflights_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_preflights" ADD CONSTRAINT "roster_preflights_achievement_id_fkey" FOREIGN KEY ("achievement_id") REFERENCES "achievements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_preflights" ADD CONSTRAINT "roster_preflights_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_preflights" ADD CONSTRAINT "roster_preflights_dispatched_batch_id_fkey" FOREIGN KEY ("dispatched_batch_id") REFERENCES "issuance_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credential_analytics_daily" ADD CONSTRAINT "credential_analytics_daily_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credential_analytics_daily" ADD CONSTRAINT "credential_analytics_daily_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credential_analytics_daily" ADD CONSTRAINT "credential_analytics_daily_achievement_id_fkey" FOREIGN KEY ("achievement_id") REFERENCES "achievements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credential_analytics_daily" ADD CONSTRAINT "credential_analytics_daily_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "issued_credentials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_credential_visibilities" ADD CONSTRAINT "learner_credential_visibilities_learner_profile_id_fkey" FOREIGN KEY ("learner_profile_id") REFERENCES "learner_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_credential_visibilities" ADD CONSTRAINT "learner_credential_visibilities_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "issued_credentials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_external_credentials" ADD CONSTRAINT "learner_external_credentials_learner_profile_id_fkey" FOREIGN KEY ("learner_profile_id") REFERENCES "learner_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "obv3_oauth_authorization_codes" ADD CONSTRAINT "obv3_oauth_authorization_codes_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "obv3_oauth_clients"("client_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "obv3_oauth_authorization_codes" ADD CONSTRAINT "obv3_oauth_authorization_codes_learner_profile_id_fkey" FOREIGN KEY ("learner_profile_id") REFERENCES "learner_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "obv3_oauth_tokens" ADD CONSTRAINT "obv3_oauth_tokens_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "obv3_oauth_clients"("client_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "obv3_oauth_tokens" ADD CONSTRAINT "obv3_oauth_tokens_learner_profile_id_fkey" FOREIGN KEY ("learner_profile_id") REFERENCES "learner_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_oauth_authorization_codes" ADD CONSTRAINT "mcp_oauth_authorization_codes_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "mcp_oauth_clients"("client_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_oauth_authorization_codes" ADD CONSTRAINT "mcp_oauth_authorization_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_oauth_authorization_codes" ADD CONSTRAINT "mcp_oauth_authorization_codes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_oauth_authorization_codes" ADD CONSTRAINT "mcp_oauth_authorization_codes_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_oauth_tokens" ADD CONSTRAINT "mcp_oauth_tokens_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "mcp_oauth_clients"("client_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_oauth_tokens" ADD CONSTRAINT "mcp_oauth_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_oauth_tokens" ADD CONSTRAINT "mcp_oauth_tokens_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_oauth_tokens" ADD CONSTRAINT "mcp_oauth_tokens_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_registrations" ADD CONSTRAINT "lms_registrations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_registrations" ADD CONSTRAINT "lms_registrations_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_course_rules" ADD CONSTRAINT "lms_course_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_course_rules" ADD CONSTRAINT "lms_course_rules_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_course_rules" ADD CONSTRAINT "lms_course_rules_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "lms_registrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_course_rules" ADD CONSTRAINT "lms_course_rules_achievement_id_fkey" FOREIGN KEY ("achievement_id") REFERENCES "achievements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_issuance_events" ADD CONSTRAINT "lms_issuance_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_issuance_events" ADD CONSTRAINT "lms_issuance_events_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_issuance_events" ADD CONSTRAINT "lms_issuance_events_registration_id_fkey" FOREIGN KEY ("registration_id") REFERENCES "lms_registrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_issuance_events" ADD CONSTRAINT "lms_issuance_events_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "lms_course_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lms_issuance_events" ADD CONSTRAINT "lms_issuance_events_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "issued_credentials"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apple_wallet_device_registrations" ADD CONSTRAINT "apple_wallet_device_registrations_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "issued_credentials"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_meter_deliveries" ADD CONSTRAINT "billing_meter_deliveries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "async_jobs" ADD CONSTRAINT "async_jobs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "async_jobs" ADD CONSTRAINT "async_jobs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "async_jobs" ADD CONSTRAINT "async_jobs_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "async_job_events" ADD CONSTRAINT "async_job_events_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "async_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_subject_requests" ADD CONSTRAINT "data_subject_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_subject_requests" ADD CONSTRAINT "data_subject_requests_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "storage_object_stats" ADD CONSTRAINT "storage_object_stats_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- ============================================================================
-- F031 §3.4 / F039 §3.2 / F043 §3 — Partial Unique Indexes & Scope Invariants
-- ============================================================================

-- 1. Operational active-only User email uniqueness (allows clean soft-delete & re-registration)
CREATE UNIQUE INDEX "users_active_email_uidx"
  ON "users" ("email")
  WHERE "deleted_at" IS NULL;

-- 2. Operational active-only Organization slug uniqueness
CREATE UNIQUE INDEX "organizations_active_slug_uidx"
  ON "organizations" ("slug")
  WHERE "deleted_at" IS NULL;

-- 3. Operational active-only Workspace slug uniqueness per organization
CREATE UNIQUE INDEX "workspaces_active_org_slug_uidx"
  ON "workspaces" ("organization_id", "slug")
  WHERE "deleted_at" IS NULL;

-- 4. Scoped Role key uniqueness & system-role shadowing protection (F043 §3.4)
CREATE UNIQUE INDEX "roles_scope_key_uidx"
  ON "roles" (COALESCE("organization_id", ''), "key");

ALTER TABLE "roles"
  ADD CONSTRAINT "roles_org_scope_chk" CHECK (
    ("organization_id" IS NULL)
    OR ("is_system" = false AND "key" NOT IN ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER'))
  );

-- 5. Single ACTIVE OrganizationKey per (organization_id, algorithm, key_usage) (F039 §3.2)
CREATE UNIQUE INDEX "organization_keys_single_active_per_alg_idx"
  ON "organization_keys" ("organization_id", "algorithm", "key_usage")
  WHERE "status" = 'ACTIVE' AND "deleted_at" IS NULL;

-- 6. Active-only workspace externalId deduplication on IssuedCredential (preserved from F015)
CREATE UNIQUE INDEX "issued_credentials_active_workspace_external_id_uidx"
  ON "issued_credentials" ("workspace_id", "external_id")
  WHERE "external_id" IS NOT NULL AND "deleted_at" IS NULL;

-- 7. Active-only workspace externalId deduplication on IssuedEndorsement (F031 §3.4)
CREATE UNIQUE INDEX "issued_endorsements_active_workspace_external_id_uidx"
  ON "issued_endorsements" ("workspace_id", "external_id")
  WHERE "external_id" IS NOT NULL AND "deleted_at" IS NULL;

-- 8. Active-only CustomDomain hostname uniqueness (preserved from F009)
CREATE UNIQUE INDEX "custom_domains_active_hostname_uidx"
  ON "custom_domains" ("hostname")
  WHERE "deleted_at" IS NULL;

-- 9. Single primary active CustomDomain per (organization_id, workspace_id scope) (F043 §3.2)
CREATE UNIQUE INDEX "custom_domains_scope_primary_uidx"
  ON "custom_domains" ("organization_id", COALESCE("workspace_id", ''))
  WHERE "is_primary" = true AND "deleted_at" IS NULL;

-- 10. Single SmtpConfig per (organization_id, workspace_id scope) (F043 §3.2)
CREATE UNIQUE INDEX "smtp_configs_scope_uidx"
  ON "smtp_configs" ("organization_id", COALESCE("workspace_id", ''));

-- 11. Active-only LearnerProfile email uniqueness (preserved from F012)
CREATE UNIQUE INDEX "learner_profiles_active_email_uidx"
  ON "learner_profiles" ("email")
  WHERE "deleted_at" IS NULL;

-- 12. Active-only LearnerProfile username uniqueness (preserved from F012)
CREATE UNIQUE INDEX "learner_profiles_active_username_uidx"
  ON "learner_profiles" ("username")
  WHERE "username" IS NOT NULL AND "deleted_at" IS NULL;

-- 13. Active-only LearnerExternalCredential deduplication (preserved from F028)
CREATE UNIQUE INDEX "learner_external_credentials_active_uidx"
  ON "learner_external_credentials" ("learner_profile_id", "credential_uri", "issuer_id")
  WHERE "deleted_at" IS NULL;

-- 14. Active-only LmsRegistration deduplication per workspace & deployment (preserved from F016)
CREATE UNIQUE INDEX "lms_registrations_active_workspace_platform_uidx"
  ON "lms_registrations" ("workspace_id", "issuer", "client_id", COALESCE("deployment_id", ''))
  WHERE "deleted_at" IS NULL;

-- ============================================================================
-- F032 §3.2 / F039 §3.1 — Strict status_mode <-> Bitstring Status List Invariants
-- ============================================================================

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
    OR
    ("status_mode" = 'NONE'
      AND "status_list_id" IS NULL AND "status_list_index" IS NULL
      AND "suspension_status_list_id" IS NULL AND "suspension_status_list_index" IS NULL)
  );
