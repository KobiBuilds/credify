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

-- CreateIndex
CREATE INDEX "apple_wallet_device_registrations_device_library_identifier_idx" ON "apple_wallet_device_registrations"("device_library_identifier", "pass_type_identifier");

-- CreateIndex
CREATE INDEX "apple_wallet_device_registrations_credential_id_idx" ON "apple_wallet_device_registrations"("credential_id");

-- CreateIndex
CREATE UNIQUE INDEX "apple_wallet_device_registrations_device_library_identifier_key" ON "apple_wallet_device_registrations"("device_library_identifier", "pass_type_identifier", "credential_id");

-- AddForeignKey
ALTER TABLE "apple_wallet_device_registrations" ADD CONSTRAINT "apple_wallet_device_registrations_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "issued_credentials"("id") ON DELETE CASCADE ON UPDATE CASCADE;
