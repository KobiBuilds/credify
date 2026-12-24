-- CreateEnum
CREATE TYPE "email_suppression_reason" AS ENUM ('HARD_BOUNCE', 'COMPLAINT', 'MANUAL');

-- AlterTable
ALTER TABLE "organizations"
ADD COLUMN "verified_domain" TEXT,
ADD COLUMN "verified_domain_source" TEXT,
ADD COLUMN "domain_verified_at" TIMESTAMP(3),
ADD COLUMN "pending_domain_verification_host" TEXT,
ADD COLUMN "pending_domain_verification_token" TEXT;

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
CREATE INDEX "organizations_verified_domain_idx" ON "organizations"("verified_domain");

-- AddForeignKey
ALTER TABLE "email_verification_tokens" ADD CONSTRAINT "email_verification_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
