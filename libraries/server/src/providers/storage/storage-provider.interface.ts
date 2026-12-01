export type StorageProviderId = "local" | "s3" | "gcs";

export interface StorageUploadInput {
  key: string;
  body: Buffer | Uint8Array;
  contentType: string;
  cacheControl?: string;
}

export interface StorageObjectMetadata {
  key: string;
  sizeBytes: number;
  contentType: string;
  etag?: string;
}

export interface StorageObjectData {
  body: Buffer;
  contentType: string;
  sizeBytes: number;
  cacheControl?: string;
}

export interface StorageGetUrlOptions {
  expiresInSeconds?: number;
  signed?: boolean;
}

export interface StorageHttpReadAccess {
  expires?: string;
  sig?: string;
}

export interface StorageProvider {
  readonly id: StorageProviderId;
  upload(input: StorageUploadInput): Promise<StorageObjectMetadata>;
  get(key: string): Promise<StorageObjectData>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  getUrl(key: string, options?: StorageGetUrlOptions): Promise<string>;
  readForHttpDelivery(key: string, access: StorageHttpReadAccess): Promise<StorageObjectData>;
  verifyHealth(): Promise<void>;
}
