-- CreateEnum
CREATE TYPE "lms_trigger_source" AS ENUM ('LTI_LAUNCH', 'WEBHOOK');

-- CreateEnum
CREATE TYPE "lms_issuance_status" AS ENUM ('PROCESSING', 'ISSUED', 'SKIPPED_SCORE', 'FAILED');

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
    "template_id" TEXT NOT NULL,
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
ALTER TABLE "lms_course_rules" ADD CONSTRAINT "lms_course_rules_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "credential_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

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

-- Workspace-scoped active platform uniqueness preventing cross-tenant (issuer, clientId) squatting (F016 §3.1)
CREATE UNIQUE INDEX "lms_registrations_active_workspace_platform_uidx" ON "lms_registrations" ("workspace_id", "issuer", "client_id", COALESCE("deployment_id", '')) WHERE "deleted_at" IS NULL;
