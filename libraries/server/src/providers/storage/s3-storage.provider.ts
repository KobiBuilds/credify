import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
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

export interface S3ClientLike {
  send(command: unknown): Promise<unknown>;
}

export type S3PresignerFn = (
  client: S3Client,
  command: GetObjectCommand,
  options: { expiresIn: number },
) => Promise<string>;

@Injectable()
export class S3StorageProvider implements StorageProvider {
  readonly id = "s3" as const;
  private customClient: S3ClientLike | null = null;
  private customPresigner: S3PresignerFn | null = null;
  private cachedClientKey: string | null = null;
  private cachedClient: S3Client | null = null;

  setTestingOverrides(client: S3ClientLike | null, presigner?: S3PresignerFn | null): void {
    this.customClient = client;
    this.customPresigner = presigner ?? null;
  }

  async upload(input: StorageUploadInput): Promise<StorageObjectMetadata> {
    const normalizedKey = canonicalizeStorageKey(input.key);
    const { bucket, client } = this.resolveClientAndBucket();
    const bodyBuf = Buffer.isBuffer(input.body) ? input.body : Buffer.from(input.body);

    const response = (await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: normalizedKey,
        Body: bodyBuf,
        ContentType: input.contentType,
        ...(isSvgAsset(normalizedKey, input.contentType)
          ? { ContentDisposition: "attachment" }
          : {}),
        ...(input.cacheControl ? { CacheControl: input.cacheControl } : {}),
      }),
    )) as { ETag?: string };

    return {
      key: normalizedKey,
      sizeBytes: bodyBuf.byteLength,
      contentType: input.contentType,
      ...(response.ETag ? { etag: response.ETag.replace(/"/g, "") } : {}),
    };
  }

  async get(key: string): Promise<StorageObjectData> {
    const normalizedKey = canonicalizeStorageKey(key);
    const { bucket, client } = this.resolveClientAndBucket();

    let response: {
      Body?: { transformToByteArray(): Promise<Uint8Array> };
      ContentType?: string;
      CacheControl?: string;
    };

    try {
      response = (await client.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: normalizedKey,
        }),
      )) as typeof response;
    } catch (err) {
      if (this.isS3NotFoundError(err)) {
        throw new NotFoundException("Storage object not found.");
      }
      throw err;
    }

    if (!response.Body) {
      throw new NotFoundException("Storage object body is empty.");
    }

    const bytes = await response.Body.transformToByteArray();
    const body = Buffer.from(bytes);

    return {
      body,
      contentType: response.ContentType || "application/octet-stream",
      sizeBytes: body.byteLength,
      ...(response.CacheControl ? { cacheControl: response.CacheControl } : {}),
    };
  }

  async exists(key: string): Promise<boolean> {
    const normalizedKey = canonicalizeStorageKey(key);
    const { bucket, client } = this.resolveClientAndBucket();

    try {
      await client.send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: normalizedKey,
        }),
      );
      return true;
    } catch (err) {
      if (this.isS3NotFoundError(err)) {
        return false;
      }
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    const normalizedKey = canonicalizeStorageKey(key);
    const { bucket, client } = this.resolveClientAndBucket();

    await client.send(
      new DeleteObjectCommand({
        Bucket: bucket,
        Key: normalizedKey,
      }),
    );
  }

  async getUrl(key: string, options?: StorageGetUrlOptions): Promise<string> {
    const normalizedKey = canonicalizeStorageKey(key);
    const publicUrl = process.env.S3_PUBLIC_URL?.trim().replace(/\/+$/, "");

    if (normalizedKey.startsWith("public/") && publicUrl && options?.signed !== true) {
      return `${publicUrl}/${encodeStoragePathSegments(normalizedKey)}`;
    }

    const expiresIn = options?.expiresInSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS;
    if (!Number.isInteger(expiresIn) || expiresIn <= 0) {
      throw new BadRequestException("expiresInSeconds must be a positive integer.");
    }

    const { bucket, client } = this.resolveClientAndBucket();
    const command = new GetObjectCommand({
      Bucket: bucket,
      Key: normalizedKey,
      ...(isSvgAsset(normalizedKey) ? { ResponseContentDisposition: "attachment" } : {}),
    });
    const presigner = this.customPresigner ?? getSignedUrl;
    return presigner(client as S3Client, command, { expiresIn });
  }

  async readForHttpDelivery(
    _key: string,
    _access: StorageHttpReadAccess,
  ): Promise<StorageObjectData> {
    throw new NotFoundException("Direct local storage endpoint is disabled when using S3 storage.");
  }

  async verifyHealth(): Promise<void> {
    if (!this.customClient && !process.env.S3_REGION?.trim()) {
      throw new Error("S3_REGION is required when STORAGE_PROVIDER=s3.");
    }
    const { bucket, client } = this.resolveClientAndBucket();
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  }

  private resolveClientAndBucket(): { bucket: string; client: S3ClientLike } {
    const bucket = process.env.S3_BUCKET?.trim();
    if (!bucket) {
      throw new Error("S3_BUCKET is required when STORAGE_PROVIDER=s3.");
    }

    if (this.customClient) {
      return { bucket, client: this.customClient };
    }

    const region = process.env.S3_REGION?.trim() || "us-east-1";
    const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
    const forcePathStyle = process.env.S3_FORCE_PATH_STYLE?.trim() === "true";
    const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();

    const cacheKey = `${region}|${endpoint ?? ""}|${forcePathStyle}|${accessKeyId ?? ""}|${secretAccessKey ?? ""}`;
    if (!this.cachedClient || this.cachedClientKey !== cacheKey) {
      const config: S3ClientConfig = {
        region,
        ...(endpoint ? { endpoint } : {}),
        ...(forcePathStyle ? { forcePathStyle: true } : {}),
        ...(accessKeyId && secretAccessKey
          ? { credentials: { accessKeyId, secretAccessKey } }
          : {}),
      };
      this.cachedClient = new S3Client(config);
      this.cachedClientKey = cacheKey;
    }

    return { bucket, client: this.cachedClient };
  }

  private isS3NotFoundError(err: unknown): boolean {
    if (typeof err !== "object" || err === null) {
      return false;
    }
    const record = err as {
      name?: string;
      Code?: string;
      $metadata?: { httpStatusCode?: number };
    };
    return (
      record.name === "NoSuchKey" ||
      record.name === "NotFound" ||
      record.Code === "NoSuchKey" ||
      record.$metadata?.httpStatusCode === 404
    );
  }
}
