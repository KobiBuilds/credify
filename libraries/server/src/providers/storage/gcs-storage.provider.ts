import { createHash } from "node:crypto";
import { Storage } from "@google-cloud/storage";
import { GoogleAuth, Impersonated } from "google-auth-library";
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type {
  StorageGetUrlOptions,
  StorageHttpReadAccess,
  StorageObjectData,
  StorageObjectMetadata,
  StorageProvider,
  StorageUploadInput,
} from "./storage-provider.interface.js";
import {
  canonicalizeStorageKey,
  encodeStoragePathSegments,
  isSvgAsset,
} from "./storage-validation.util.js";

const DEFAULT_SIGNED_URL_TTL_SECONDS = 900;
const MAX_SIGNED_URL_TTL_SECONDS = 3_600;
const HEALTH_CACHE_TTL_MS = 30_000;
export const GCS_BUCKET_NAME_REGEX = /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/;

export interface GcsFileLike {
  save(
    data: Buffer,
    options?: {
      resumable?: boolean;
      contentType?: string;
      metadata?: { contentType?: string; cacheControl?: string; contentDisposition?: string };
    },
  ): Promise<void>;
  download(): Promise<[Buffer]>;
  getMetadata(): Promise<[{ contentType?: string; cacheControl?: string; etag?: string }]>;
  exists(): Promise<[boolean]>;
  delete(options?: { ignoreNotFound?: boolean }): Promise<unknown>;
  getSignedUrl(config: {
    version: "v4";
    action: "read";
    expires: number;
    responseDisposition?: string;
  }): Promise<[string]>;
}

export interface GcsBucketLike {
  file(name: string): GcsFileLike;
  exists(): Promise<[boolean]>;
}

export function isValidGcsBucketName(bucket: string): boolean {
  if (!GCS_BUCKET_NAME_REGEX.test(bucket)) {
    return false;
  }
  if (bucket.includes("..") || bucket.startsWith("goog")) {
    return false;
  }
  return true;
}

@Injectable()
export class GcsStorageProvider implements StorageProvider {
  readonly id = "gcs" as const;
  private customBucket: GcsBucketLike | null = null;
  private cachedStorageKey: string | null = null;
  private cachedStoragePromise: Promise<Storage> | null = null;
  private lastHealthyBucket: string | null = null;
  private lastHealthyAtMs = 0;

  setTestingOverrides(bucket: GcsBucketLike | null): void {
    this.customBucket = bucket;
    this.lastHealthyBucket = null;
    this.lastHealthyAtMs = 0;
  }

  async upload(input: StorageUploadInput): Promise<StorageObjectMetadata> {
    const normalizedKey = canonicalizeStorageKey(input.key);
    const bucket = await this.resolveBucket();
    const bodyBuf = Buffer.isBuffer(input.body) ? input.body : Buffer.from(input.body);
    const file = bucket.file(normalizedKey);

    await file.save(bodyBuf, {
      resumable: false,
      contentType: input.contentType,
      metadata: {
        contentType: input.contentType,
        ...(isSvgAsset(normalizedKey, input.contentType)
          ? { contentDisposition: "attachment" }
          : {}),
        ...(input.cacheControl ? { cacheControl: input.cacheControl } : {}),
      },
    });

    const etag = createHash("sha256").update(bodyBuf).digest("hex");
    return {
      key: normalizedKey,
      sizeBytes: bodyBuf.byteLength,
      contentType: input.contentType,
      etag,
    };
  }

  async get(key: string): Promise<StorageObjectData> {
    const normalizedKey = canonicalizeStorageKey(key);
    const bucket = await this.resolveBucket();
    const file = bucket.file(normalizedKey);

    try {
      const [[body], [metadata]] = await Promise.all([file.download(), file.getMetadata()]);
      const bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(body);
      return {
        body: bodyBuf,
        contentType: metadata?.contentType || "application/octet-stream",
        sizeBytes: bodyBuf.byteLength,
        ...(metadata?.cacheControl ? { cacheControl: metadata.cacheControl } : {}),
      };
    } catch (err) {
      if (this.isGcsNotFoundError(err)) {
        throw new NotFoundException("Storage object not found.");
      }
      throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    const normalizedKey = canonicalizeStorageKey(key);
    const bucket = await this.resolveBucket();
    const [exists] = await bucket.file(normalizedKey).exists();
    return Boolean(exists);
  }

  async delete(key: string): Promise<void> {
    const normalizedKey = canonicalizeStorageKey(key);
    const bucket = await this.resolveBucket();
    await bucket.file(normalizedKey).delete({ ignoreNotFound: true });
  }

  async getUrl(key: string, options?: StorageGetUrlOptions): Promise<string> {
    const normalizedKey = canonicalizeStorageKey(key);

    if (options?.expiresInSeconds !== undefined) {
      if (!Number.isInteger(options.expiresInSeconds) || options.expiresInSeconds <= 0) {
        throw new BadRequestException("expiresInSeconds must be a positive integer.");
      }
    }

    const publicUrl = process.env.GCS_PUBLIC_URL?.trim().replace(/\/+$/, "");
    if (options?.signed !== true && normalizedKey.startsWith("public/") && publicUrl) {
      return `${publicUrl}/${encodeStoragePathSegments(normalizedKey)}`;
    }

    const requestedTtl = options?.expiresInSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS;
    const ttlSeconds = Math.min(requestedTtl, MAX_SIGNED_URL_TTL_SECONDS);

    const bucket = await this.resolveBucket();
    const [signedUrl] = await bucket.file(normalizedKey).getSignedUrl({
      version: "v4",
      action: "read",
      expires: Date.now() + ttlSeconds * 1000,
      ...(isSvgAsset(normalizedKey) ? { responseDisposition: "attachment" } : {}),
    });
    return signedUrl;
  }

  async readForHttpDelivery(
    _key: string,
    _access: StorageHttpReadAccess,
  ): Promise<StorageObjectData> {
    throw new NotFoundException(
      "Direct local storage endpoint is disabled when using GCS storage.",
    );
  }

  async verifyHealth(): Promise<void> {
    const bucketName = this.getValidatedBucketName();
    if (
      !this.customBucket &&
      this.lastHealthyBucket === bucketName &&
      Date.now() - this.lastHealthyAtMs < HEALTH_CACHE_TTL_MS
    ) {
      return;
    }

    const bucket = await this.resolveBucket();
    const [exists] = await bucket.exists();
    if (!exists) {
      throw new Error("Configured GCS storage bucket does not exist or is unreachable.");
    }

    if (!this.customBucket) {
      this.lastHealthyBucket = bucketName;
      this.lastHealthyAtMs = Date.now();
    }
  }

  private getValidatedBucketName(): string {
    const bucketName = process.env.GCS_BUCKET?.trim();
    if (!bucketName || !isValidGcsBucketName(bucketName)) {
      throw new Error("GCS_BUCKET must be a valid bucket name when STORAGE_PROVIDER=gcs.");
    }
    return bucketName;
  }

  private async resolveBucket(): Promise<GcsBucketLike> {
    const bucketName = this.getValidatedBucketName();
    if (this.customBucket) {
      return this.customBucket;
    }

    const apiEndpoint = process.env.GCS_API_ENDPOINT?.trim().replace(/\/+$/, "") || undefined;
    const signingSa = process.env.GCS_SIGNING_SERVICE_ACCOUNT_EMAIL?.trim() || undefined;
    const cacheKey = `${apiEndpoint ?? ""}|${signingSa ?? ""}`;

    if (!this.cachedStoragePromise || this.cachedStorageKey !== cacheKey) {
      this.cachedStorageKey = cacheKey;
      this.cachedStoragePromise = this.createStorageClient(apiEndpoint, signingSa).catch((err) => {
        if (this.cachedStorageKey === cacheKey) {
          this.cachedStoragePromise = null;
          this.cachedStorageKey = null;
        }
        throw err;
      });
    }

    const storage = await this.cachedStoragePromise;
    return storage.bucket(bucketName) as unknown as GcsBucketLike;
  }

  private async createStorageClient(
    apiEndpoint: string | undefined,
    signingSa: string | undefined,
  ): Promise<Storage> {
    if (signingSa) {
      const googleAuth = new GoogleAuth({
        scopes: ["https://www.googleapis.com/auth/cloud-platform"],
      });
      const sourceClient = await googleAuth.getClient();
      const impersonated = new Impersonated({
        sourceClient,
        targetPrincipal: signingSa,
        targetScopes: ["https://www.googleapis.com/auth/devstorage.read_write"],
      });
      return new Storage({
        ...(apiEndpoint ? { apiEndpoint } : {}),
        authClient: impersonated,
      });
    }

    return new Storage({
      ...(apiEndpoint ? { apiEndpoint } : {}),
    });
  }

  private isGcsNotFoundError(err: unknown): boolean {
    if (typeof err !== "object" || err === null) {
      return false;
    }
    const record = err as { code?: number | string; status?: number };
    return record.code === 404 || record.code === "404" || record.status === 404;
  }
}
