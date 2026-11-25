-- CreateEnum
CREATE TYPE "plan_tier" AS ENUM ('FREE', 'STARTER', 'GROWTH', 'SCALE');

-- CreateEnum
CREATE TYPE "billing_webhook_status" AS ENUM ('PROCESSING', 'PROCESSED', 'IGNORED', 'FAILED');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "active_templates_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "billing_period_end" TIMESTAMP(3),
ADD COLUMN     "billing_period_start" TIMESTAMP(3),
ADD COLUMN     "extra_credits" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "period_credentials_issued" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "plan_tier" "plan_tier" NOT NULL DEFAULT 'FREE',
ADD COLUMN     "stripe_customer_id" TEXT,
ADD COLUMN     "stripe_subscription_id" TEXT;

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

-- CreateIndex
CREATE UNIQUE INDEX "billing_webhook_events_stripe_event_id_key" ON "billing_webhook_events"("stripe_event_id");

-- CreateIndex
CREATE INDEX "billing_webhook_events_organization_id_created_at_idx" ON "billing_webhook_events"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "billing_webhook_events_status_created_at_idx" ON "billing_webhook_events"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_stripe_customer_id_key" ON "organizations"("stripe_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_stripe_subscription_id_key" ON "organizations"("stripe_subscription_id");

-- AddForeignKey
ALTER TABLE "billing_webhook_events" ADD CONSTRAINT "billing_webhook_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
