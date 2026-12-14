-- AlterTable
ALTER TABLE "credential_templates" ADD COLUMN     "default_cryptosuite" TEXT NOT NULL DEFAULT 'eddsa-rdfc-2022',
ADD COLUMN     "default_mandatory_pointers_json" JSONB;

-- AlterTable
ALTER TABLE "issued_credentials" ADD COLUMN     "cryptosuite" TEXT NOT NULL DEFAULT 'eddsa-rdfc-2022',
ADD COLUMN     "mandatory_pointers_json" JSONB,
ADD COLUMN     "public_signed_payload_json" JSONB;

-- AlterTable
ALTER TABLE "learner_profiles" ADD COLUMN     "learner_did" TEXT;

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
CREATE INDEX "organization_keys_organization_id_algorithm_status_deleted__idx" ON "organization_keys"("organization_id", "algorithm", "status", "deleted_at");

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

-- F028 §3.1: Replace single-active-per-org index with per-algorithm partial unique index
DROP INDEX IF EXISTS "organization_keys_single_active_idx";
CREATE UNIQUE INDEX "organization_keys_single_active_per_alg_idx"
  ON "organization_keys" ("organization_id", "algorithm")
  WHERE "status" = 'ACTIVE' AND "deleted_at" IS NULL;

-- F028 §3.4: Active-only uniqueness on imported external credentials (allows clean soft-delete & re-import)
CREATE UNIQUE INDEX "learner_external_credentials_active_uidx"
  ON "learner_external_credentials" ("learner_profile_id", "credential_uri", "issuer_id")
  WHERE "deleted_at" IS NULL;
