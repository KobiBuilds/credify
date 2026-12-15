import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { LocalStorageProvider } from "./local-storage.provider.js";
import { S3StorageProvider } from "./s3-storage.provider.js";
import { StorageProviderManager } from "./storage-provider.manager.js";
import { StorageService } from "./storage.service.js";

describe("StorageService", () => {
  const originalEnv = { ...process.env };
  let tempRoot: string;
  let outsideDir: string;
  let localProvider: LocalStorageProvider;
  let s3Provider: S3StorageProvider;
  let service: StorageService;

  beforeEach(async () => {
    process.env = { ...originalEnv };
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "credify-storage-test-"));
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "credify-storage-outside-"));

    process.env.STORAGE_PROVIDER = "local";
    process.env.UPLOAD_DIRECTORY = tempRoot;
    process.env.API_BASE_URL = "http://localhost:4000/api";
    process.env.JWT_SECRET = "storage-unit-test-jwt-secret-minimum-32-chars";

    localProvider = new LocalStorageProvider();
    s3Provider = new S3StorageProvider();
    service = new StorageService(new StorageProviderManager(localProvider, s3Provider));
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    s3Provider.setTestingOverrides(null, null);
    await fs.rm(tempRoot, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  });

  it("uploads, reads, checks existence, deletes, and preserves valid SVG bytes identically (AC-2)", async () => {
    const validSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="#111827"/><text x="12" y="25" fill="#fff">Credify</text></svg>`,
      "utf8",
    );

    const meta = await service.upload({
      key: "public/orgs/org-1/badge.svg",
      body: validSvg,
      contentType: "image/svg+xml",
      cacheControl: "public, max-age=3600",
    });

    expect(meta.key).toBe("public/orgs/org-1/badge.svg");
    expect(meta.sizeBytes).toBe(validSvg.byteLength);
    expect(await service.exists("public/orgs/org-1/badge.svg")).toBe(true);

    const fetched = await service.get("public/orgs/org-1/badge.svg");
    expect(fetched.body.equals(validSvg)).toBe(true);
    expect(fetched.contentType).toBe("image/svg+xml");
    expect(fetched.cacheControl).toBe("public, max-age=3600");

    await service.delete("public/orgs/org-1/badge.svg");
    expect(await service.exists("public/orgs/org-1/badge.svg")).toBe(false);
  });

  it("rejects traversal keys, encoded traversal, null bytes, backslashes, and symlink escapes (AC-2)", async () => {
    const badKeys = [
      "",
      "../../etc/passwd",
      "public/../secret.txt",
      "public/./file.txt",
      "/leading/slash.png",
      "trailing/slash/",
      "bad\\backslash.png",
      "double//slash.png",
      "null\0byte.png",
      "encoded/%2e%2e/passwd",
      "encoded/%2fetc%2fpasswd",
      "encoded/%5csecret",
      "public/evil.meta.json",
    ];

    for (const badKey of badKeys) {
      await expect(
        service.upload({
          key: badKey,
          body: Buffer.from("hello"),
          contentType: "text/plain",
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    // Symlink escape test
    await fs.writeFile(path.join(outsideDir, "secret.txt"), "top-secret");
    await fs.symlink(outsideDir, path.join(tempRoot, "escape-link"));

    await expect(service.get("escape-link/secret.txt")).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.upload({
        key: "escape-link/pwn.txt",
        body: Buffer.from("x"),
        contentType: "text/plain",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Dangling target file symlink, symlinked .meta.json sidecar, and dangling directory symlink
    await fs.mkdir(path.join(tempRoot, "public"), { recursive: true });
    const danglingFileOutside = path.join(outsideDir, "dangling-out.txt");
    await fs.symlink(danglingFileOutside, path.join(tempRoot, "public", "dangling.txt"));
    await expect(
      service.upload({
        key: "public/dangling.txt",
        body: Buffer.from("escaped"),
        contentType: "text/plain",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.get("public/dangling.txt")).rejects.toBeInstanceOf(BadRequestException);
    await expect(fs.access(danglingFileOutside)).rejects.toThrow();

    const sidecarOutside = path.join(outsideDir, "sidecar-out.json");
    await fs.symlink(sidecarOutside, path.join(tempRoot, "public", "target.txt.meta.json"));
    await expect(
      service.upload({
        key: "public/target.txt",
        body: Buffer.from("hello"),
        contentType: "text/plain",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(fs.access(sidecarOutside)).rejects.toThrow();

    const danglingDirOutside = path.join(outsideDir, "nonexistent-dir");
    await fs.symlink(danglingDirOutside, path.join(tempRoot, "dangling-dir"));
    await expect(
      service.upload({
        key: "dangling-dir/pwn.txt",
        body: Buffer.from("escaped"),
        contentType: "text/plain",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(fs.access(danglingDirOutside)).rejects.toThrow();
  });

  it("rejects unsafe SVG payloads including MIME-spoofed SVGs without mutating valid bytes (AC-2)", async () => {
    const unsafePayloads = [
      { key: "public/a.svg", ct: "image/svg+xml", body: `<svg><script>alert(1)</script></svg>` },
      { key: "public/b.svg", ct: "image/svg+xml", body: `<svg onload="alert(1)"></svg>` },
      {
        key: "public/c.svg",
        ct: "image/svg+xml",
        body: `<svg><foreignObject><div>hi</div></foreignObject></svg>`,
      },
      {
        key: "public/d.svg",
        ct: "image/svg+xml",
        body: `<svg><a href="javascript:alert(1)">x</a></svg>`,
      },
      {
        key: "public/e.svg",
        ct: "image/svg+xml",
        body: `<svg><rect style="fill:url(data:text/html,<script>1</script>)"/></svg>`,
      },
      {
        key: "public/f.svg",
        ct: "image/svg+xml",
        body: `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>`,
      },
      {
        // MIME-spoofing attempt: .png key and image/png content-type, but body is SVG with script
        key: "public/spoofed.png",
        ct: "image/png",
        body: `<!-- comment --><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
      },
      {
        // Out-of-range numeric entity paired with javascript: URI must still reject cleanly with 400 (not RangeError)
        key: "public/overflow-xss.svg",
        ct: "image/svg+xml",
        body: `<svg><a href="&#x9999999999;javascript:alert(1)">x</a></svg>`,
      },
      {
        // Non-raster data: URIs (application/xhtml+xml, text/javascript, bare data:, spoofed image/png+xml) must be rejected
        key: "public/data-xhtml.svg",
        ct: "image/svg+xml",
        body: `<svg><a href="data:application/xhtml+xml,<html xmlns='http://www.w3.org/1999/xhtml'><script>alert(1)</script></html>">x</a></svg>`,
      },
      {
        key: "public/data-text-js.svg",
        ct: "image/svg+xml",
        body: `<svg><a href="data:text/javascript,alert(1)">x</a></svg>`,
      },
      {
        key: "public/data-bare.svg",
        ct: "image/svg+xml",
        body: `<svg><a href="data:;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a></svg>`,
      },
      {
        key: "public/data-spoofed-png.svg",
        ct: "image/svg+xml",
        body: `<svg><image href="data:image/png+xml;base64,AAAA"/></svg>`,
      },
      {
        key: "public/css-quoted-paren.svg",
        ct: "image/svg+xml",
        body: `<svg><rect style='fill:url("javascript:alert(1)")'/></svg>`,
      },
      {
        key: "public/css-nested-url.svg",
        ct: "image/svg+xml",
        body: `<svg><rect style="fill:url(foo url(javascript:alert(1)))"/></svg>`,
      },
      {
        // BOM + XML declaration + multiple comments before spoofed SVG
        key: "public/multi-header-spoof.png",
        ct: "image/png",
        body: `\uFEFF<?xml version="1.0"?><!-- a --><!-- b --><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
      },
    ];

    for (const item of unsafePayloads) {
      await expect(
        service.upload({
          key: item.key,
          body: Buffer.from(item.body, "utf8"),
          contentType: item.ct,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    // Safe raster data:image/png URIs and benign nested data:image/svg+xml remain allowed
    const safeRasterDataSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,iVBORw0KGgo="/></svg>`,
      "utf8",
    );
    await expect(
      service.upload({
        key: "public/orgs/org-1/safe-raster-data.svg",
        body: safeRasterDataSvg,
        contentType: "image/svg+xml",
      }),
    ).resolves.toMatchObject({ key: "public/orgs/org-1/safe-raster-data.svg" });

    // Adversarial ReDoS inputs (repeated spaces in CSS url(), repeated unclosed url((, repeated <?xml headers) complete linearly
    const startMs = performance.now();
    const redosSvg = Buffer.from(
      `${"<?xml ".repeat(600)}<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(${" ".repeat(20_000)});background:${"url((".repeat(10_000)}"/></svg>`,
      "utf8",
    );
    await expect(
      service.upload({
        key: "public/orgs/org-1/redos-check.svg",
        body: redosSvg,
        contentType: "image/svg+xml",
      }),
    ).resolves.toMatchObject({ key: "public/orgs/org-1/redos-check.svg" });
    expect(performance.now() - startMs).toBeLessThan(500);

    // Out-of-range numeric entities in benign SVG URIs should not throw RangeError
    const benignOverflowEntitySvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg"><a href="&#x9999999999;&#9999999999;https://example.com">ok</a></svg>`,
      "utf8",
    );
    await expect(
      service.upload({
        key: "public/orgs/org-1/benign-entity.svg",
        body: benignOverflowEntitySvg,
        contentType: "image/svg+xml",
      }),
    ).resolves.toMatchObject({ key: "public/orgs/org-1/benign-entity.svg" });

    // Directory prefixes must report exists() === false and get() -> NotFoundException (404, never EISDIR 500)
    expect(await service.exists("public/orgs/org-1")).toBe(false);
    await expect(service.get("public/orgs/org-1")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("generates direct public URLs and expiring HMAC-SHA256 URLs for private keys in local mode (AC-3)", async () => {
    await service.upload({
      key: "public/logo.png",
      body: Buffer.from("png-bytes"),
      contentType: "image/png",
    });
    await service.upload({
      key: "private/rosters/batch-1.csv",
      body: Buffer.from("email\nalice@example.com"),
      contentType: "text/csv",
    });

    const publicUrl = await service.getUrl("public/logo.png");
    expect(publicUrl).toBe("http://localhost:4000/api/storage/public/logo.png");

    const signedUrl = await service.getUrl("private/rosters/batch-1.csv", { expiresInSeconds: 60 });
    const parsed = new URL(signedUrl);
    expect(parsed.pathname).toBe("/api/storage/private/rosters/batch-1.csv");
    const expires = parsed.searchParams.get("expires")!;
    const sig = parsed.searchParams.get("sig")!;

    const delivered = await service.readForHttpDelivery("private/rosters/batch-1.csv", {
      expires,
      sig,
    });
    expect(delivered.body.toString("utf8")).toContain("alice@example.com");

    // Missing, tampered, or expired signatures return 403
    await expect(
      service.readForHttpDelivery("private/rosters/batch-1.csv", {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.readForHttpDelivery("private/rosters/batch-1.csv", {
        expires,
        sig: "0".repeat(64),
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.readForHttpDelivery("private/rosters/batch-1.csv", {
        expires: String(Math.floor(Date.now() / 1000) - 10),
        sig,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("supports S3StorageProvider (AWS S3 / R2 / MinIO) and disables direct local HTTP reads (AC-2, AC-3)", async () => {
    process.env.STORAGE_PROVIDER = "s3";
    process.env.S3_BUCKET = "credify-assets";
    process.env.S3_REGION = "auto";
    process.env.S3_ENDPOINT = "https://r2.example.com";
    process.env.S3_FORCE_PATH_STYLE = "true";
    process.env.S3_ACCESS_KEY_ID = "r2-key";
    process.env.S3_SECRET_ACCESS_KEY = "r2-secret";
    process.env.S3_PUBLIC_URL = "https://cdn.example.com";

    const store = new Map<string, { body: Buffer; contentType: string; cacheControl?: string }>();
    s3Provider.setTestingOverrides(
      {
        send: vi.fn(async (cmd) => {
          if (cmd instanceof PutObjectCommand) {
            store.set(cmd.input.Key!, {
              body: Buffer.from(cmd.input.Body as Uint8Array),
              contentType: cmd.input.ContentType!,
              cacheControl: cmd.input.CacheControl,
            });
            return { ETag: '"etag-123"' };
          }
          if (cmd instanceof GetObjectCommand) {
            const item = store.get(cmd.input.Key!);
            if (!item) {
              throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
            }
            return {
              Body: { transformToByteArray: async () => item.body },
              ContentType: item.contentType,
              CacheControl: item.cacheControl,
            };
          }
          if (cmd instanceof HeadObjectCommand) {
            if (!store.has(cmd.input.Key!)) {
              throw Object.assign(new Error("NotFound"), { $metadata: { httpStatusCode: 404 } });
            }
            return {};
          }
          if (cmd instanceof DeleteObjectCommand) {
            store.delete(cmd.input.Key!);
            return {};
          }
          throw new Error("Unexpected S3 command");
        }),
      },
      async (_client, cmd, opts) =>
        `https://r2.example.com/credify-assets/${cmd.input.Key}?X-Amz-Expires=${opts.expiresIn}`,
    );

    const meta = await service.upload({
      key: "public/certs/c1.png",
      body: Buffer.from("png-data"),
      contentType: "image/png",
    });
    expect(meta.etag).toBe("etag-123");
    expect(await service.exists("public/certs/c1.png")).toBe(true);

    const publicUrl = await service.getUrl("public/certs/c1.png");
    expect(publicUrl).toBe("https://cdn.example.com/public/certs/c1.png");

    const signedPublicUrl = await service.getUrl("public/certs/c1.png", {
      signed: true,
      expiresInSeconds: 120,
    });
    expect(signedPublicUrl).toContain("X-Amz-Expires=120");

    await expect(service.readForHttpDelivery("public/certs/c1.png", {})).rejects.toBeInstanceOf(
      NotFoundException,
    );

    await service.delete("public/certs/c1.png");
    expect(await service.exists("public/certs/c1.png")).toBe(false);
  });
});
