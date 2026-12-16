import "reflect-metadata";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import {
  LocalStorageProvider,
  RateLimiterService,
  S3StorageProvider,
  StorageProviderManager,
  StorageService,
} from "@credify/server";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { StorageController } from "./storage.controller.js";

describe("StorageController (Local Delivery, HMAC ACL & CSP Sandbox)", () => {
  const originalEnv = { ...process.env };
  let tempDir: string;
  let app: INestApplication;
  let storageService: StorageService;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "credify-storage-ctrl-"));
    process.env.STORAGE_PROVIDER = "local";
    process.env.UPLOAD_DIRECTORY = tempDir;
    process.env.API_BASE_URL = "http://localhost:4000/api";
    process.env.JWT_SECRET = "storage-controller-test-jwt-secret-min-32-chars";

    const moduleRef = await Test.createTestingModule({
      controllers: [StorageController],
      providers: [
        LocalStorageProvider,
        S3StorageProvider,
        StorageProviderManager,
        StorageService,
        RateLimiterService,
        AuthRateLimitGuard,
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    storageService = moduleRef.get(StorageService);
  });

  beforeEach(() => {
    process.env.STORAGE_PROVIDER = "local";
    process.env.UPLOAD_DIRECTORY = tempDir;
    process.env.API_BASE_URL = "http://localhost:4000/api";
    process.env.JWT_SECRET = "storage-controller-test-jwt-secret-min-32-chars";
  });

  afterEach(async () => {
    const entries = await fs.readdir(tempDir);
    await Promise.all(
      entries.map((entry) => fs.rm(path.join(tempDir, entry), { recursive: true, force: true })),
    );
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
    await app.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("serves public/* with CSP sandbox + nosniff and protects private/* with HMAC (AC-3)", async () => {
    const svgBytes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>`);
    await storageService.upload({
      key: "public/orgs/org-1/badge.svg",
      body: svgBytes,
      contentType: "image/svg+xml",
    });

    const pubRes = await request(app.getHttpServer())
      .get("/api/storage/public/orgs/org-1/badge.svg")
      .expect(200);

    expect(pubRes.headers["content-security-policy"]).toBe(
      "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
    );
    expect(pubRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(pubRes.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    expect(pubRes.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(pubRes.headers["content-disposition"]).toBe("attachment");
    expect(Buffer.from(pubRes.body).equals(svgBytes)).toBe(true);

    // Private object requires valid HMAC
    await storageService.upload({
      key: "private/rosters/roster.csv",
      body: Buffer.from("email\nalice@example.com"),
      contentType: "text/csv",
    });

    await request(app.getHttpServer()).get("/api/storage/private/rosters/roster.csv").expect(403);

    const signedUrl = await storageService.getUrl("private/rosters/roster.csv");
    const parsed = new URL(signedUrl);

    const privRes = await request(app.getHttpServer())
      .get(`${parsed.pathname}${parsed.search}`)
      .expect(200);
    expect(privRes.headers["cache-control"]).toBe("private, no-store");
    expect(privRes.headers["content-disposition"]).toBeUndefined();
    expect(privRes.text).toContain("alice@example.com");
  });

  it("rejects encoded traversal with 400 and returns 404 when missing or STORAGE_PROVIDER=s3", async () => {
    await request(app.getHttpServer()).get("/api/storage/public/%2e%2e/secret.txt").expect(400);

    await request(app.getHttpServer()).get("/api/storage/public/does-not-exist.png").expect(404);

    await storageService.upload({
      key: "public/nested/only-local.txt",
      body: Buffer.from("hello"),
      contentType: "text/plain",
    });

    await request(app.getHttpServer()).get("/api/storage/public/nested").expect(404);

    process.env.STORAGE_PROVIDER = "s3";
    await request(app.getHttpServer()).get("/api/storage/public/nested/only-local.txt").expect(404);
  });
});
