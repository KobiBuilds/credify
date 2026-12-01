import { Injectable } from "@nestjs/common";
import type {
  StorageGetUrlOptions,
  StorageHttpReadAccess,
  StorageObjectData,
  StorageObjectMetadata,
  StorageUploadInput,
} from "./storage-provider.interface.js";
import { StorageProviderManager } from "./storage-provider.manager.js";
import { assertSafeSvgPayload, canonicalizeStorageKey } from "./storage-validation.util.js";

@Injectable()
export class StorageService {
  constructor(private readonly providerManager: StorageProviderManager) {}

  async upload(input: StorageUploadInput): Promise<StorageObjectMetadata> {
    const normalizedKey = canonicalizeStorageKey(input.key);
    const bodyBuf = Buffer.isBuffer(input.body) ? input.body : Buffer.from(input.body);
    assertSafeSvgPayload(normalizedKey, input.contentType, bodyBuf);

    return this.providerManager.getActiveProvider().upload({
      ...input,
      key: normalizedKey,
      body: bodyBuf,
    });
  }

  async get(key: string): Promise<StorageObjectData> {
    const normalizedKey = canonicalizeStorageKey(key);
    return this.providerManager.getActiveProvider().get(normalizedKey);
  }

  async exists(key: string): Promise<boolean> {
    const normalizedKey = canonicalizeStorageKey(key);
    return this.providerManager.getActiveProvider().exists(normalizedKey);
  }

  async delete(key: string): Promise<void> {
    const normalizedKey = canonicalizeStorageKey(key);
    return this.providerManager.getActiveProvider().delete(normalizedKey);
  }

  async getUrl(key: string, options?: StorageGetUrlOptions): Promise<string> {
    const normalizedKey = canonicalizeStorageKey(key);
    return this.providerManager.getActiveProvider().getUrl(normalizedKey, options);
  }

  async readForHttpDelivery(
    key: string,
    access: StorageHttpReadAccess,
  ): Promise<StorageObjectData> {
    const normalizedKey = canonicalizeStorageKey(key);
    return this.providerManager.getActiveProvider().readForHttpDelivery(normalizedKey, access);
  }

  async verifyHealth(): Promise<void> {
    await this.providerManager.getActiveProvider().verifyHealth();
  }
}
