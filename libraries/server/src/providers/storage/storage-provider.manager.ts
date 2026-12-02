import { Injectable, Optional } from "@nestjs/common";
import type { StorageProvider, StorageProviderId } from "./storage-provider.interface.js";
import { LocalStorageProvider } from "./local-storage.provider.js";
import { S3StorageProvider } from "./s3-storage.provider.js";
import { GcsStorageProvider } from "./gcs-storage.provider.js";

@Injectable()
export class StorageProviderManager {
  private readonly providers: Map<StorageProviderId, StorageProvider>;

  constructor(
    localProvider: LocalStorageProvider,
    s3Provider: S3StorageProvider,
    @Optional() gcsProvider?: GcsStorageProvider,
  ) {
    this.providers = new Map<StorageProviderId, StorageProvider>([
      [localProvider.id, localProvider],
      [s3Provider.id, s3Provider],
    ]);
    if (gcsProvider) {
      this.providers.set(gcsProvider.id, gcsProvider);
    }
  }

  getActiveProvider(): StorageProvider {
    const configured = (process.env.STORAGE_PROVIDER?.trim() || "local") as StorageProviderId;
    const provider = this.providers.get(configured);
    if (!provider) {
      throw new Error(`Unsupported STORAGE_PROVIDER="${configured}".`);
    }
    return provider;
  }
}
