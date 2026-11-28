-- CreateEnum
CREATE TYPE "credential_status" AS ENUM ('PENDING', 'PROCESSING', 'ACTIVE', 'REVOKED', 'EXPIRED', 'FAILED');

-- CreateEnum
CREATE TYPE "status_list_purpose" AS ENUM ('REVOCATION');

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
    "organization_id" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "signing_key_id" TEXT,
    "standard_type" "credential_standard" NOT NULL DEFAULT 'OBV3',
    "status" "credential_status" NOT NULL DEFAULT 'ACTIVE',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "recipient_name" TEXT NOT NULL,
    "recipient_email" TEXT NOT NULL,
    "identity_salt" TEXT NOT NULL,
    "achievement_name" TEXT NOT NULL,
    "achievement_description" TEXT NOT NULL,
    "achievement_criteria_narrative" TEXT,
    "achievement_image_url" TEXT,
    "evidence_json" JSONB,
    "custom_fields_json" JSONB,
    "signed_payload_json" JSONB NOT NULL,
    "proof_summary_json" JSONB NOT NULL,
    "status_list_id" TEXT NOT NULL,
    "status_list_index" INTEGER NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "revocation_reason" TEXT,
    "pdf_key" TEXT,
    "png_key" TEXT,
    "svg_key" TEXT,
    "og_image_key" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "issued_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "status_lists_organization_id_purpose_is_full_idx" ON "status_lists"("organization_id", "purpose", "is_full");

-- CreateIndex
CREATE UNIQUE INDEX "status_lists_organization_id_purpose_shard_number_key" ON "status_lists"("organization_id", "purpose", "shard_number");

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_workspace_id_deleted_at__idx" ON "issued_credentials"("organization_id", "workspace_id", "deleted_at", "created_at");

-- CreateIndex
CREATE INDEX "issued_credentials_workspace_id_status_deleted_at_idx" ON "issued_credentials"("workspace_id", "status", "deleted_at");

-- CreateIndex
CREATE INDEX "issued_credentials_recipient_email_idx" ON "issued_credentials"("recipient_email");

-- CreateIndex
CREATE UNIQUE INDEX "issued_credentials_status_list_id_status_list_index_key" ON "issued_credentials"("status_list_id", "status_list_index");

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
