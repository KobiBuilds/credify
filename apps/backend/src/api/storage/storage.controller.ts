import {
  Controller,
  Get,
  HttpStatus,
  Optional,
  Param,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { OrganizationsService, StorageService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

const STORAGE_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";

@Controller("storage")
@UseGuards(AuthRateLimitGuard)
@AuthRateLimit({ bucket: "public:storage", limit: 180, windowSeconds: 60 })
export class StorageController {
  constructor(
    private readonly storageService: StorageService,
    @Optional() private readonly organizationsService?: OrganizationsService,
  ) {}

  @Get("*key")
  async readObject(
    @Param("key") keyParam: string | string[],
    @Query("expires") expires: string | undefined,
    @Query("sig") sig: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const rawKey = this.extractRawStorageKey(req, keyParam);
    const normalizedKey = rawKey.replace(/^\/+/, "");
    await this.organizationsService?.assertPublicStorageKeyNotQuarantined(normalizedKey);

    const data = await this.storageService.readForHttpDelivery(rawKey, { expires, sig });

    const isPublic = normalizedKey.startsWith("public/");
    const cacheControl = isPublic
      ? (data.cacheControl ?? "public, max-age=31536000, immutable")
      : "private, no-store";

    res.setHeader("Content-Security-Policy", STORAGE_CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Cache-Control", cacheControl);
    res.setHeader("Content-Type", data.contentType);
    if (data.contentType.toLowerCase().includes("svg") || rawKey.toLowerCase().endsWith(".svg")) {
      res.setHeader("Content-Disposition", "attachment");
    }
    res.status(HttpStatus.OK).send(data.body);
  }

  private extractRawStorageKey(req: Request, keyParam: string | string[]): string {
    const rawPath = (req.originalUrl || req.url || "").split("?")[0] ?? "";
    const marker = "/storage/";
    const markerIndex = rawPath.indexOf(marker);
    if (markerIndex !== -1) {
      return rawPath.slice(markerIndex + marker.length);
    }

    return Array.isArray(keyParam) ? keyParam.join("/") : keyParam;
  }
}
