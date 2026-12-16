import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import {
  GcsStorageProvider,
  type GcsBucketLike,
  type GcsFileLike,
} from "./gcs-storage.provider.js";
import { LocalStorageProvider } from "./local-storage.provider.js";
import { S3StorageProvider } from "./s3-storage.provider.js";
import { StorageProviderManager } from "./storage-provider.manager.js";
import { StorageService } from "./storage.service.js";

describe("GcsStorageProvider (F020 Keyless GCS Storage)", () => {
  const originalEnv = { ...process.env };
  let store: Map<
    string,
    { body: Buffer; contentType: string; cacheControl?: string; contentDisposition?: string }
  >;
  let signedUrlConfigs: Array<{ name: string; responseDisposition?: string }>;
  let gcsProvider: GcsStorageProvider;
  let service: StorageService;
  let bucketExistsResult: boolean;

  function createMockBucket(): GcsBucketLike {
    return {
      exists: vi.fn(async () => [bucketExistsResult] as [boolean]),
      file: (name: string): GcsFileLike => ({
        save: vi.fn(async (data, opts) => {
          store.set(name, {
            body: Buffer.from(data),
            contentType:
              opts?.metadata?.contentType || opts?.contentType || "application/octet-stream",
            ...(opts?.metadata?.cacheControl ? { cacheControl: opts.metadata.cacheControl } : {}),
            ...(opts?.metadata?.contentDisposition
              ? { contentDisposition: opts.metadata.contentDisposition }
              : {}),
          });
        }),
        download: vi.fn(async () => {
          const entry = store.get(name);
          if (!entry) {
            const err = Object.assign(new Error("Not Found"), { code: 404 });
            throw err;
          }
          return [Buffer.from(entry.body)] as [Buffer];
        }),
        getMetadata: vi.fn(async () => {
          const entry = store.get(name);
          if (!entry) {
            const err = Object.assign(new Error("Not Found"), { code: 404 });
            throw err;
          }
          return [
            {
              contentType: entry.contentType,
              ...(entry.cacheControl ? { cacheControl: entry.cacheControl } : {}),
            },
          ] as [{ contentType?: string; cacheControl?: string }];
        }),
        exists: vi.fn(async () => [store.has(name)] as [boolean]),
        delete: vi.fn(async () => {
          store.delete(name);
        }),
        getSignedUrl: vi.fn<GcsFileLike["getSignedUrl"]>(async (config) => {
          expect(config.version).toBe("v4");
          expect(config.action).toBe("read");
          expect(config.expires).toBeGreaterThan(Date.now());
          signedUrlConfigs.push({ name, responseDisposition: config.responseDisposition });
          return [
            `https://storage.googleapis.com/credify-test-bucket/${name}?X-Goog-Signature=mockv4`,
          ];
        }),
      }),
    };
  }

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.STORAGE_PROVIDER = "gcs";
    process.env.GCS_BUCKET = "credify-test-bucket";
    delete process.env.GCS_PUBLIC_URL;
    delete process.env.GCS_API_ENDPOINT;

    store = new Map();
    signedUrlConfigs = [];
    bucketExistsResult = true;
    gcsProvider = new GcsStorageProvider();
    gcsProvider.setTestingOverrides(createMockBucket());

    service = new StorageService(
      new StorageProviderManager(new LocalStorageProvider(), new S3StorageProvider(), gcsProvider),
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    gcsProvider.setTestingOverrides(null);
  });

  it("uploads, fetches with metadata, checks existence, deletes, and maps 404 cleanly (AC-4, AC-5)", async () => {
    const pdfBytes = Buffer.from("%PDF-1.7 mock-credential");
    const meta = await service.upload({
      key: "public/orgs/org-1/cred-1.pdf",
      body: pdfBytes,
      contentType: "application/pdf",
      cacheControl: "public, max-age=3600",
    });

    expect(meta.key).toBe("public/orgs/org-1/cred-1.pdf");
    expect(meta.sizeBytes).toBe(pdfBytes.byteLength);
    expect(store.get("public/orgs/org-1/cred-1.pdf")?.contentDisposition).toBeUndefined();
    expect(await service.exists("public/orgs/org-1/cred-1.pdf")).toBe(true);

    const downloaded = await service.get("public/orgs/org-1/cred-1.pdf");
    expect(downloaded.body.equals(pdfBytes)).toBe(true);
    expect(downloaded.contentType).toBe("application/pdf");
    expect(downloaded.cacheControl).toBe("public, max-age=3600");

    await service.delete("public/orgs/org-1/cred-1.pdf");
    expect(await service.exists("public/orgs/org-1/cred-1.pdf")).toBe(false);
    await expect(service.get("public/orgs/org-1/cred-1.pdf")).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("returns GCS_PUBLIC_URL for unsigned public/*, V4 signed URLs otherwise, rejects invalid TTLs, and disables direct HTTP delivery (AC-4)", async () => {
    process.env.GCS_PUBLIC_URL = "https://cdn.credify.example";

    const pubUrl = await service.getUrl("public/orgs/org-1/badge.png");
    expect(pubUrl).toBe("https://cdn.credify.example/public/orgs/org-1/badge.png");

    const signedPub = await service.getUrl("public/orgs/org-1/badge.png", { signed: true });
    expect(signedPub).toContain("X-Goog-Signature=mockv4");
    expect(signedUrlConfigs.at(-1)?.responseDisposition).toBeUndefined();

    // SEC-H2: SVG upload and signed URL enforce attachment disposition
    await service.upload({
      key: "public/orgs/org-1/badge.svg",
      body: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>`),
      contentType: "image/svg+xml",
    });
    expect(store.get("public/orgs/org-1/badge.svg")?.contentDisposition).toBe("attachment");

    await service.getUrl("public/orgs/org-1/badge.svg", { signed: true });
    expect(signedUrlConfigs.at(-1)?.responseDisposition).toBe("attachment");

    const privUrl = await service.getUrl("private/rosters/r1.csv", { expiresInSeconds: 300 });
    expect(privUrl).toContain("X-Goog-Signature=mockv4");

    await expect(
      service.getUrl("private/rosters/r1.csv", { expiresInSeconds: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.getUrl("private/rosters/r1.csv", { expiresInSeconds: -10 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.getUrl("private/rosters/r1.csv", { expiresInSeconds: 12.5 }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Critical Auth Boundary: readForHttpDelivery must ALWAYS throw NotFoundException
    await expect(service.readForHttpDelivery("private/rosters/r1.csv", {})).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      service.readForHttpDelivery("public/orgs/org-1/badge.png", {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("rejects traversal keys and verifies bucket existence in verifyHealth() (AC-4, AC-5)", async () => {
    for (const badKey of ["../escape.txt", "/leading/slash.png", "public/bad\0null.png"]) {
      await expect(service.get(badKey)).rejects.toBeInstanceOf(BadRequestException);
    }

    await expect(service.verifyHealth()).resolves.toBeUndefined();
    bucketExistsResult = false;
    await expect(service.verifyHealth()).rejects.toThrow(/does not exist/i);
  });
});
