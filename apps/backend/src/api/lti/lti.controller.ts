import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { CompleteLtiDeepLinkResponseDto, LtiDeepLinkSessionDto } from "@credify/helpers";
import {
  CompleteLtiDeepLinkDto,
  LmsConnectorService,
  type LtiLaunchOutcome,
} from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderStatusHtmlCard(outcome: Extract<LtiLaunchOutcome, { kind: "html" }>): string {
  const safeTitle = escapeHtml(outcome.title);
  const safeHeading = escapeHtml(outcome.heading);
  const safeMessage = escapeHtml(outcome.message);
  const safeDetail = outcome.detail ? `<p class="detail">${escapeHtml(outcome.detail)}</p>` : "";
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${safeTitle} — Credify</title>`,
    "<style>",
    "body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:32px;display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box}",
    ".card{max-width:480px;width:100%;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;box-shadow:0 1px 3px rgba(15,23,42,.08)}",
    "h1{margin:0 0 12px;font-size:20px;line-height:1.3}",
    "p{margin:0 0 8px;font-size:14px;line-height:1.6;color:#334155}",
    ".detail{font-size:12px;color:#64748b;margin-top:12px;padding-top:12px;border-top:1px solid #e2e8f0}",
    "</style>",
    "</head>",
    "<body>",
    '<main class="card" role="main">',
    `<h1>${safeHeading}</h1>`,
    `<p>${safeMessage}</p>`,
    safeDetail,
    "</main>",
    "</body>",
    "</html>",
  ].join("");
}

function extractBearerToken(authHeader: string | undefined): string {
  if (!authHeader) {
    throw new UnauthorizedException("Missing Authorization Bearer token.");
  }
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match?.[1]) {
    throw new UnauthorizedException("Invalid Authorization Bearer token.");
  }
  return match[1];
}

function extractParamsFromRequest(req: Request): Record<string, unknown> {
  const queryObj =
    req.query && typeof req.query === "object" ? (req.query as Record<string, unknown>) : {};
  const bodyObj =
    req.body && typeof req.body === "object" && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
  return { ...queryObj, ...bodyObj };
}

@Controller("lti")
@UseGuards(AuthRateLimitGuard)
export class LtiController {
  constructor(private readonly lmsConnectorService: LmsConnectorService) {}

  @Get("registrations/:registrationId/jwks.json")
  @Header("Content-Type", "application/json; charset=utf-8")
  @Header("Cache-Control", "public, max-age=300")
  async getRegistrationJwks(
    @Param("registrationId") registrationId: string,
  ): Promise<{ keys: Array<Record<string, unknown>> }> {
    return this.lmsConnectorService.getPublicRegistrationJwks(registrationId);
  }

  /**
   * Canonical per-registration LTI 1.3 OIDC Third-Party Initiated Login.
   * Reads @Req() directly so vendor query/form fields (lti_storage_target, canvas_region, utf8)
   * never trigger global ValidationPipe(forbidNonWhitelisted) 400s (F016 §4.3).
   */
  @Get("registrations/:registrationId/login")
  @AuthRateLimit({ bucket: "lti:login", limit: 300, windowSeconds: 60 })
  async initiateScopedLoginGet(
    @Param("registrationId") registrationId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { redirectUrl } = await this.lmsConnectorService.initiateOidcLogin(
      extractParamsFromRequest(req),
      registrationId,
    );
    res.redirect(HttpStatus.FOUND, redirectUrl);
  }

  @Post("registrations/:registrationId/login")
  @AuthRateLimit({ bucket: "lti:login", limit: 300, windowSeconds: 60 })
  async initiateScopedLoginPost(
    @Param("registrationId") registrationId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { redirectUrl } = await this.lmsConnectorService.initiateOidcLogin(
      extractParamsFromRequest(req),
      registrationId,
    );
    res.redirect(HttpStatus.FOUND, redirectUrl);
  }

  @Get("login")
  @AuthRateLimit({ bucket: "lti:login", limit: 300, windowSeconds: 60 })
  async initiateFallbackLoginGet(@Req() req: Request, @Res() res: Response): Promise<void> {
    const { redirectUrl } = await this.lmsConnectorService.initiateOidcLogin(
      extractParamsFromRequest(req),
    );
    res.redirect(HttpStatus.FOUND, redirectUrl);
  }

  @Post("login")
  @AuthRateLimit({ bucket: "lti:login", limit: 300, windowSeconds: 60 })
  async initiateFallbackLoginPost(@Req() req: Request, @Res() res: Response): Promise<void> {
    const { redirectUrl } = await this.lmsConnectorService.initiateOidcLogin(
      extractParamsFromRequest(req),
    );
    res.redirect(HttpStatus.FOUND, redirectUrl);
  }

  @Post("launch")
  @AuthRateLimit({ bucket: "lti:launch", limit: 300, windowSeconds: 60 })
  async handleLaunch(@Req() req: Request, @Res() res: Response): Promise<void> {
    const body =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const outcome = await this.lmsConnectorService.handleLtiLaunch(body, "launch");
    this.sendLaunchOutcome(res, outcome);
  }

  @Post("deep-link")
  @AuthRateLimit({ bucket: "lti:launch", limit: 300, windowSeconds: 60 })
  async handleDeepLinkLaunch(@Req() req: Request, @Res() res: Response): Promise<void> {
    const body =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const outcome = await this.lmsConnectorService.handleLtiLaunch(body, "deep-link");
    this.sendLaunchOutcome(res, outcome);
  }

  @Get("deep-link/session")
  @AuthRateLimit({ bucket: "lti:deep-link", limit: 120, windowSeconds: 60 })
  async getDeepLinkSession(
    @Headers("authorization") authHeader?: string,
  ): Promise<LtiDeepLinkSessionDto> {
    return this.lmsConnectorService.getDeepLinkSession(extractBearerToken(authHeader));
  }

  @Post("deep-link/complete")
  @HttpCode(HttpStatus.OK)
  @AuthRateLimit({ bucket: "lti:deep-link", limit: 120, windowSeconds: 60 })
  async completeDeepLink(
    @Headers("authorization") authHeader: string | undefined,
    @Body() dto: CompleteLtiDeepLinkDto,
  ): Promise<CompleteLtiDeepLinkResponseDto> {
    return this.lmsConnectorService.completeDeepLink(extractBearerToken(authHeader), dto);
  }

  private sendLaunchOutcome(res: Response, outcome: LtiLaunchOutcome): void {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (outcome.kind === "redirect") {
      res.redirect(outcome.status, outcome.location);
      return;
    }
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.status(outcome.status).send(renderStatusHtmlCard(outcome));
  }
}
