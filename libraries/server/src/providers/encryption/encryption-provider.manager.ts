import { Injectable, Optional } from "@nestjs/common";
import type { EncryptionProvider, EncryptionProviderId } from "./encryption-provider.interface.js";
import { LocalAesGcmProvider } from "./local-aes-gcm.provider.js";
import { AwsKmsProvider } from "./aws-kms.provider.js";
import { GcpKmsProvider } from "./gcp-kms.provider.js";

@Injectable()
export class EncryptionProviderManager {
  private readonly providers: Map<EncryptionProviderId, EncryptionProvider>;

  constructor(
    localProvider: LocalAesGcmProvider,
    awsKmsProvider: AwsKmsProvider,
    @Optional() gcpKmsProvider?: GcpKmsProvider,
  ) {
    this.providers = new Map<EncryptionProviderId, EncryptionProvider>([
      [localProvider.id, localProvider],
      [awsKmsProvider.id, awsKmsProvider],
    ]);
    if (gcpKmsProvider) {
      this.providers.set(gcpKmsProvider.id, gcpKmsProvider);
    }
  }

  getProviderById(id: EncryptionProviderId): EncryptionProvider {
    const provider = this.providers.get(id);
    if (!provider) {
      throw new Error(`Unsupported encryption provider "${id}".`);
    }
    return provider;
  }

  getActiveProvider(): EncryptionProvider {
    const configured = (process.env.ENCRYPTION_PROVIDER?.trim() || "local") as EncryptionProviderId;
    const provider = this.providers.get(configured);
    if (!provider) {
      throw new Error(`Unsupported ENCRYPTION_PROVIDER="${configured}".`);
    }
    return provider;
  }
}
