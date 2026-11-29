-- CreateEnum
CREATE TYPE "billing_meter_delivery_status" AS ENUM ('PENDING', 'REPORTED', 'SKIPPED', 'FAILED');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "annual_credentials_issued" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "annual_period_end" TIMESTAMP(3),
ADD COLUMN     "annual_period_start" TIMESTAMP(3);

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

-- CreateIndex
CREATE UNIQUE INDEX "billing_meter_deliveries_idempotency_identifier_key" ON "billing_meter_deliveries"("idempotency_identifier");

-- CreateIndex
CREATE INDEX "billing_meter_deliveries_organization_id_created_at_idx" ON "billing_meter_deliveries"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "billing_meter_deliveries_status_created_at_idx" ON "billing_meter_deliveries"("status", "created_at");

-- CreateIndex
CREATE INDEX "issued_credentials_organization_id_is_test_status_deleted_a_idx" ON "issued_credentials"("organization_id", "is_test", "status", "deleted_at", "expires_at");

-- AddForeignKey
ALTER TABLE "billing_meter_deliveries" ADD CONSTRAINT "billing_meter_deliveries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
