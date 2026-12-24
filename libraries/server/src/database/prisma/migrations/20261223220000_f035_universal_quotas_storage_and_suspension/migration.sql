-- F035: Universal Resource Quota & Anti-Abuse Safety Engine
-- Adds User/Organization suspension columns, Organization storage/test-issuance counters,
-- and StorageObjectStat tracking table.

ALTER TABLE "users"
  ADD COLUMN "suspended_at" TIMESTAMP(3),
  ADD COLUMN "suspension_reason" TEXT;

CREATE INDEX "users_suspended_at_idx" ON "users"("suspended_at");

ALTER TABLE "organizations"
  ADD COLUMN "period_test_credentials_issued" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "test_period_start" TIMESTAMP(3),
  ADD COLUMN "storage_used_bytes" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "suspended_at" TIMESTAMP(3),
  ADD COLUMN "suspension_reason" TEXT,
  ADD COLUMN "quarantine_public_portal" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "organizations_suspended_at_idx" ON "organizations"("suspended_at");

CREATE TABLE "storage_object_stats" (
  "storage_key" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "size_bytes" BIGINT NOT NULL,
  "category" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "storage_object_stats_pkey" PRIMARY KEY ("storage_key")
);

CREATE INDEX "storage_object_stats_organization_id_category_idx"
  ON "storage_object_stats"("organization_id", "category");

ALTER TABLE "storage_object_stats"
  ADD CONSTRAINT "storage_object_stats_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
