-- CreateEnum
CREATE TYPE "credential_standard" AS ENUM ('OBV3');

-- CreateEnum
CREATE TYPE "org_key_status" AS ENUM ('ACTIVE', 'RETIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "org_key_origin" AS ENUM ('GENERATED', 'BYOK');

-- CreateTable
CREATE TABLE "organization_keys" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "key_fragment" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL DEFAULT 'Ed25519',
    "origin" "org_key_origin" NOT NULL DEFAULT 'GENERATED',
    "status" "org_key_status" NOT NULL DEFAULT 'ACTIVE',
    "public_key_multibase" TEXT NOT NULL,
    "public_key_jwk_json" JSONB NOT NULL,
    "encrypted_private_key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "rotated_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "revocation_reason" TEXT,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organization_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "organization_keys_organization_id_status_deleted_at_idx" ON "organization_keys"("organization_id", "status", "deleted_at");

-- CreateIndex
CREATE UNIQUE INDEX "organization_keys_organization_id_key_fragment_key" ON "organization_keys"("organization_id", "key_fragment");

-- AddForeignKey
ALTER TABLE "organization_keys" ADD CONSTRAINT "organization_keys_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Partial Unique Index (F005 §3.1: at most one ACTIVE key per organization)
CREATE UNIQUE INDEX "organization_keys_single_active_idx"
  ON "organization_keys" ("organization_id")
  WHERE "status" = 'ACTIVE' AND "deleted_at" IS NULL;
