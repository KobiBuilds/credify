import { createHash } from "node:crypto";
import { Controller, Get, Headers, HttpStatus, Param, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import type { PortalHostContextDto, PublicPortalCredentialDto } from "@credify/helpers";
import { PublicPortalService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

function normalizeWeakEtag(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("W/") || trimmed.startsWith("w/") ? trimmed.slice(2).trim() : trimmed;
}

export function matchesIfNoneMatch(ifNoneMatchHeader: string | undefined, etag: string): boolean {
  if (!ifNoneMatchHeader) {
    return false;
  }
  const normalizedTarget = normalizeWeakEtag(etag);
  const candidates = ifNoneMatchHeader
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  for (const candidate of candidates) {
    if (candidate === "*") {
      return true;
    }
    if (normalizeWeakEtag(candidate) === normalizedTarget) {
      return true;
    }
  }
  return false;
}

@Controller("public/portal")
@UseGuards(AuthRateLimitGuard)
export class PublicPortalController {
  constructor(private readonly publicPortalService: PublicPortalService) {}

  @Get("host-context")
  @AuthRateLimit({ bucket: "portal:host", limit: 300, windowSeconds: 60 })
  async getHostContext(
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PortalHostContextDto> {
    res.vary("Origin").vary("Host").vary("X-Credify-Portal-Host");
    res.setHeader("Cache-Control", "no-store");
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );
    const result = await this.publicPortalService.resolveHostContext(effectiveHost, {
      enforceQuarantine: true,
    });
    res.setHeader("Cache-Control", "private, max-age=15");
    return result;
  }

  @Get("credentials/:id")
  @AuthRateLimit({ bucket: "portal:credential", limit: 300, windowSeconds: 60 })
  async getPortalCredential(
    @Param("id") id: string,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Headers("if-none-match") ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PublicPortalCredentialDto | void> {
    res.vary("Host").vary("X-Credify-Portal-Host");
    res.setHeader("Cache-Control", "no-store");
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );
    const result = await this.publicPortalService.getPortalCredential(id, effectiveHost);

    const visibility = result.credential.visibility ?? "PUBLIC";
    const searchEngineIndexing = result.searchEngineIndexing ?? visibility === "PUBLIC";

    if (visibility !== "PUBLIC" || !searchEngineIndexing) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }

    if (visibility !== "PUBLIC") {
      res.setHeader("Cache-Control", "private, no-store");
      return result;
    }

    const etag = `W/"${createHash("sha256").update(JSON.stringify(result), "utf8").digest("hex").slice(0, 16)}"`;
    const isActiveValidLive =
      result.credential.effectiveStatus === "ACTIVE" &&
      result.verification.valid &&
      !result.credential.isTest;

    res.setHeader(
      "Cache-Control",
      isActiveValidLive
        ? "public, max-age=15, stale-while-revalidate=30"
        : "public, max-age=5, must-revalidate",
    );
    res.setHeader("ETag", etag);

    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      res.status(HttpStatus.NOT_MODIFIED);
      return;
    }

    return result;
  }
}
