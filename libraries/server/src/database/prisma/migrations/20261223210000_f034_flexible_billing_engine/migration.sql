-- F034: Experiment-Ready Flexible Billing Engine
-- Replaces static plan_tier enum with free-form plan_key, renames active_templates_count -> active_designs_count,
-- and adds billing_interval, has_had_subscription, trial_ends_at, plan_overrides_json, quota_grace_alerted_at.

-- Add new columns first so existing rows preserve data cleanly
ALTER TABLE "organizations"
  ADD COLUMN "plan_key" TEXT NOT NULL DEFAULT 'free',
  ADD COLUMN "billing_interval" TEXT,
  ADD COLUMN "has_had_subscription" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "trial_ends_at" TIMESTAMP(3),
  ADD COLUMN "plan_overrides_json" JSONB,
  ADD COLUMN "quota_grace_alerted_at" TIMESTAMP(3);

-- Migrate any existing plan_tier enum values to lowercase plan_key and mark existing subscribers
UPDATE "organizations"
SET
  "plan_key" = LOWER("plan_tier"::text),
  "has_had_subscription" = ("stripe_subscription_id" IS NOT NULL);

-- Rename active_templates_count -> active_designs_count
ALTER TABLE "organizations"
  RENAME COLUMN "active_templates_count" TO "active_designs_count";

-- Drop legacy plan_tier column and enum
ALTER TABLE "organizations" DROP COLUMN "plan_tier";
DROP TYPE "plan_tier";

-- Add composite index for plan_key lookups
CREATE INDEX "organizations_plan_key_deleted_at_idx" ON "organizations"("plan_key", "deleted_at");
