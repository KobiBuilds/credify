import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from "@nestjs/common";
import type {
  StorageGetUrlOptions,
  StorageHttpReadAccess,
  StorageObjectData,
  StorageObjectMetadata,
  StorageProvider,
  StorageUploadInput,
} from "./storage-provider.interface.js";
import { canonicalizeStorageKey, encodeStoragePathSegments } from "./storage-validation.util.js";

const DEFAULT_SIGNED_URL_TTL_SECONDS = 900;
const HEX_64_REGEX = /^[0-9a-f]{64}$/i;

interface SidecarMetadata {
  contentType: string;
  cacheControl?: string;
}

@Injectable()
export class LocalStorageProvider implements StorageProvider, OnModuleInit {
  readonly id = "local" as const;

  async onModuleInit(): Promise<void> {
    const activeProvider = process.env.STORAGE_PROVIDER?.trim() || "local";
    if (activeProvider === "local") {
      const root = this.getRootDirectory();
      await fs.mkdir(root, { recursive: true });
    }
  }

  async verifyHealth(): Promise<void> {
    const root = this.getRootDirectory();
    const stat = await fs.lstat(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error("Configured local upload directory must be a non-symlink directory.");
    }
    await fs.access(root, fs.constants.R_OK | fs.constants.W_OK);
  }

  async upload(input: StorageUploadInput): Promise<StorageObjectMetadata> {
    const normalizedKey = canonicalizeStorageKey(input.key);
    const root = this.getRootDirectory();
    await fs.mkdir(root, { recursive: true });

    const { target } = await this.resolveContainedPath(root, normalizedKey, true);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await this.assertNoSymlinkEscape(root, path.dirname(target));
    await this.assertNotSymlink(target);
    await this.assertNotSymlink(`${target}.meta.json`);

    const bodyBuf = Buffer.isBuffer(input.body) ? input.body : Buffer.from(input.body);
    await fs.writeFile(target, bodyBuf);

    const sidecar: SidecarMetadata = {
      contentType: input.contentType,
      ...(input.cacheControl ? { cacheControl: input.cacheControl } : {}),
    };
    await fs.writeFile(`${target}.meta.json`, JSON.stringify(sidecar), "utf8");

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
    const root = this.getRootDirectory();
    const { target } = await this.resolveContainedPath(root, normalizedKey, false);

    let body: Buffer;
    try {
      body = await fs.readFile(target);
    } catch (err) {
      if (this.isNotFoundError(err) || this.isFsDirectoryError(err)) {
        throw new NotFoundException("Storage object not found.");
      }
      throw err;
    }

    const meta = await this.readSidecarMetadata(target);
    return {
      body,
      contentType: meta.contentType,
      sizeBytes: body.byteLength,
      ...(meta.cacheControl ? { cacheControl: meta.cacheControl } : {}),
    };
  }

  async exists(key: string): Promise<boolean> {
    const normalizedKey = canonicalizeStorageKey(key);
    const root = this.getRootDirectory();

    try {
      const { target } = await this.resolveContainedPath(root, normalizedKey, false);
      const stat = await fs.lstat(target);
      return stat.isFile();
    } catch (err) {
      if (this.isNotFoundError(err)) {
        return false;
      }
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    const normalizedKey = canonicalizeStorageKey(key);
    const root = this.getRootDirectory();

    let target: string;
    try {
      ({ target } = await this.resolveContainedPath(root, normalizedKey, false));
    } catch (err) {
      if (this.isNotFoundError(err)) {
        return;
      }
      throw err;
    }

    await fs.rm(target, { force: true });
    await fs.rm(`${target}.meta.json`, { force: true });
  }

  async getUrl(key: string, options?: StorageGetUrlOptions): Promise<string> {
    const normalizedKey = canonicalizeStorageKey(key);
    const apiBaseUrl = (process.env.API_BASE_URL?.trim() || "http://localhost:4000/api").replace(
      /\/+$/,
      "",
    );
    const encodedPath = encodeStoragePathSegments(normalizedKey);

    if (normalizedKey.startsWith("public/") && options?.signed !== true) {
      return `${apiBaseUrl}/storage/${encodedPath}`;
    }

    const ttl = options?.expiresInSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS;
    if (!Number.isInteger(ttl) || ttl <= 0) {
      throw new BadRequestException("expiresInSeconds must be a positive integer.");
    }

    const expiresUnix = Math.floor(Date.now() / 1000) + ttl;
    const sigHex = this.computeSignature(normalizedKey, expiresUnix);
    return `${apiBaseUrl}/storage/${encodedPath}?expires=${expiresUnix}&sig=${sigHex}`;
  }

  async readForHttpDelivery(
    key: string,
    access: StorageHttpReadAccess,
  ): Promise<StorageObjectData> {
    const normalizedKey = canonicalizeStorageKey(key);

    if (!normalizedKey.startsWith("public/")) {
      this.assertValidSignature(normalizedKey, access);
    }

    return this.get(normalizedKey);
  }

  private assertValidSignature(normalizedKey: string, access: StorageHttpReadAccess): void {
    const expiresRaw = access.expires?.trim();
    const sigRaw = access.sig?.trim().toLowerCase();

    if (!expiresRaw || !sigRaw || !/^\d+$/.test(expiresRaw) || !HEX_64_REGEX.test(sigRaw)) {
      throw new ForbiddenException("A valid storage access signature is required.");
    }

    const expiresUnix = Number.parseInt(expiresRaw, 10);
    const nowUnix = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(expiresUnix) || expiresUnix < nowUnix) {
      throw new ForbiddenException("Storage access signature has expired.");
    }

    const expectedHex = this.computeSignature(normalizedKey, expiresUnix);
    const providedBuf = Buffer.from(sigRaw, "hex");
    const expectedBuf = Buffer.from(expectedHex, "hex");

    if (
      providedBuf.byteLength !== expectedBuf.byteLength ||
      !timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw new ForbiddenException("Invalid storage access signature.");
    }
  }

  private computeSignature(normalizedKey: string, expiresUnix: number): string {
    const signingKey = this.deriveSigningKey();
    return createHmac("sha256", signingKey)
      .update(`${normalizedKey}:${expiresUnix}`, "utf8")
      .digest("hex");
  }

  private deriveSigningKey(): Buffer {
    const jwtSecret = process.env.JWT_SECRET?.trim();
    if (!jwtSecret) {
      throw new Error("JWT_SECRET must be configured before generating local storage URLs.");
    }
    const derived = hkdfSync("sha256", jwtSecret, "credify-storage-url", "local-storage-v1", 32);
    return Buffer.from(derived);
  }

  private getRootDirectory(): string {
    return path.resolve(process.env.UPLOAD_DIRECTORY?.trim() || "./uploads");
  }

  private async resolveContainedPath(
    root: string,
    normalizedKey: string,
    forWrite: boolean,
  ): Promise<{ target: string }> {
    const target = path.resolve(root, normalizedKey);
    if (!target.startsWith(root + path.sep)) {
      throw new BadRequestException("Storage path escapes upload root.");
    }

    if (!forWrite) {
      await this.assertNotSymlink(target);
      await this.assertNoSymlinkEscape(root, target);
    } else {
      await this.assertExistingAncestorsContained(root, target);
    }

    return { target };
  }

  private async assertExistingAncestorsContained(root: string, target: string): Promise<void> {
    let realRoot: string;
    try {
      realRoot = await fs.realpath(root);
    } catch (err) {
      if (this.isFsNotFoundError(err)) {
        return;
      }
      throw err;
    }

    let cursor = path.dirname(target);
    while (cursor !== root && cursor.length > root.length) {
      await this.assertNotSymlink(cursor);
      try {
        const realCursor = await fs.realpath(cursor);
        if (realCursor !== realRoot && !realCursor.startsWith(realRoot + path.sep)) {
          throw new BadRequestException("Storage path resolves outside upload root via symlink.");
        }
        break;
      } catch (err) {
        if (!this.isFsNotFoundError(err)) {
          throw err;
        }
        const parent = path.dirname(cursor);
        if (parent === cursor) {
          break;
        }
        cursor = parent;
      }
    }
  }

  private async assertNotSymlink(candidate: string): Promise<void> {
    try {
      const stat = await fs.lstat(candidate);
      if (stat.isSymbolicLink()) {
        throw new BadRequestException("Storage path cannot target a symbolic link.");
      }
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw err;
      }
      if (!this.isFsNotFoundError(err)) {
        throw err;
      }
    }
  }

  private async assertNoSymlinkEscape(root: string, candidate: string): Promise<void> {
    let realRoot: string;
    try {
      realRoot = await fs.realpath(root);
    } catch (err) {
      if (this.isNotFoundError(err)) {
        throw new NotFoundException("Storage object not found.");
      }
      throw err;
    }

    let realCandidate: string;
    try {
      realCandidate = await fs.realpath(candidate);
    } catch (err) {
      if (this.isNotFoundError(err)) {
        throw new NotFoundException("Storage object not found.");
      }
      throw err;
    }

    if (realCandidate !== realRoot && !realCandidate.startsWith(realRoot + path.sep)) {
      throw new BadRequestException("Storage path resolves outside upload root via symlink.");
    }
  }

  private async readSidecarMetadata(target: string): Promise<SidecarMetadata> {
    const sidecarPath = `${target}.meta.json`;
    await this.assertNotSymlink(sidecarPath);
    try {
      const raw = await fs.readFile(sidecarPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<SidecarMetadata>;
      return {
        contentType:
          typeof parsed.contentType === "string" && parsed.contentType.length > 0
            ? parsed.contentType
            : "application/octet-stream",
        ...(typeof parsed.cacheControl === "string" && parsed.cacheControl.length > 0
          ? { cacheControl: parsed.cacheControl }
          : {}),
      };
    } catch {
      return { contentType: this.inferContentType(target) };
    }
  }

  private inferContentType(target: string): string {
    const ext = path.extname(target).toLowerCase();
    switch (ext) {
      case ".svg":
        return "image/svg+xml";
      case ".png":
        return "image/png";
      case ".jpg":
      case ".jpeg":
        return "image/jpeg";
      case ".pdf":
        return "application/pdf";
      case ".json":
        return "application/json";
      case ".csv":
        return "text/csv";
      default:
        return "application/octet-stream";
    }
  }

  private isFsNotFoundError(err: unknown): boolean {
    if (typeof err === "object" && err !== null && "code" in err) {
      const code = (err as { code?: string }).code;
      return code === "ENOENT" || code === "ENOTDIR";
    }
    return false;
  }

  private isFsDirectoryError(err: unknown): boolean {
    if (typeof err === "object" && err !== null && "code" in err) {
      return (err as { code?: string }).code === "EISDIR";
    }
    return false;
  }

  private isNotFoundError(err: unknown): boolean {
    return err instanceof NotFoundException || this.isFsNotFoundError(err);
  }
}
