import {
  BadRequestException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpException,
  HttpStatus,
  NotFoundException,
  Optional,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { resolveSafetyMcpIpRateLimitPerMin } from "@credify/helpers";
import {
  BillingService,
  MAX_MCP_JSONRPC_BATCH_SIZE,
  McpServerService,
  McpSessionService,
  RateLimiterService,
  RuntimeFlagsService,
  SafetyLimitExceededException,
  markQuotaRejectionRecorded,
  type AuthenticatedMcpPrincipal,
  type McpSessionMetadata,
} from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import {
  AuthRateLimitGuard,
  resolveRateLimitMultiplier,
} from "../../common/guards/auth-rate-limit.guard.js";
import { McpAuthGuard } from "../../common/guards/mcp-auth.guard.js";
import { McpOriginGuard } from "../../common/guards/mcp-origin.guard.js";
import { OrgRateLimit, OrgRateLimitGuard } from "../../common/guards/org-rate-limit.guard.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

const SSE_KEEPALIVE_INTERVAL_MS = 15_000;
const MCP_RPC_WINDOW_SECONDS = 60;

@Controller("mcp")
@UseGuards(McpOriginGuard, AuthRateLimitGuard, McpAuthGuard, OrgRateLimitGuard)
@OrgRateLimit("mcpRateLimitPerMin")
export class McpTransportController {
  constructor(
    private readonly mcpServerService: McpServerService,
    private readonly mcpSessionService: McpSessionService,
    private readonly rateLimiter: RateLimiterService,
    @Optional() private readonly runtimeFlagsService?: RuntimeFlagsService,
    @Optional() private readonly billingService?: BillingService,
  ) {}

  private buildBatchTooLargeError() {
    return {
      jsonrpc: "2.0" as const,
      id: null,
      error: {
        code: -32600,
        message: `Invalid Request: JSON-RPC batch size exceeds maximum of ${MAX_MCP_JSONRPC_BATCH_SIZE} requests.`,
      },
    };
  }

  private async chargeAdditionalBatchTokens(
    req: AuthenticatedRequest,
    res: Response,
    payload: unknown,
  ): Promise<void> {
    if (
      !Array.isArray(payload) ||
      payload.length <= 1 ||
      payload.length > MAX_MCP_JSONRPC_BATCH_SIZE
    ) {
      return;
    }

    const extraCost = payload.length - 1;
    const ipCeiling = resolveSafetyMcpIpRateLimitPerMin();
    const effectiveLimit = Math.max(1, Math.floor(ipCeiling * resolveRateLimitMultiplier()));
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const result = await this.rateLimiter.consume(
      `mcp:rpc:${ip}`,
      effectiveLimit,
      MCP_RPC_WINDOW_SECONDS,
      extraCost,
    );

    res.setHeader("X-RateLimit-Limit", String(effectiveLimit));
    res.setHeader("X-RateLimit-Remaining", String(result.remaining));
    if (typeof result.resetAtUnix === "number") {
      res.setHeader("X-RateLimit-Reset", String(result.resetAtUnix));
    }

    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: "RATE_LIMIT_EXCEEDED",
          metric: "mcp:rpc",
          message: "Too many requests. Please try again later.",
          currentUsage: result.currentCount ?? effectiveLimit,
          effectiveLimit,
          retryAfterSeconds: result.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const organizationId = req.mcpPrincipal?.orgContext.organization.id;
    if (
      organizationId &&
      this.billingService &&
      typeof this.billingService.consumeOrgRateLimit === "function"
    ) {
      const orgResult = await this.billingService.consumeOrgRateLimit(
        organizationId,
        "mcpRateLimitPerMin",
        extraCost,
      );
      if (orgResult.limit !== null) {
        res.setHeader("X-RateLimit-Limit", String(orgResult.limit));
        res.setHeader("X-RateLimit-Remaining", String(orgResult.remaining));
        res.setHeader("X-RateLimit-Reset", String(orgResult.resetAtUnix));
      }
      if (!orgResult.allowed) {
        res.setHeader("Retry-After", String(orgResult.retryAfterSeconds));
        const err = new SafetyLimitExceededException({
          code: "RATE_LIMIT_EXCEEDED",
          metric: "mcpRateLimitPerMin",
          message: `Organization rate limit exceeded for mcpRateLimitPerMin (${orgResult.limit}/min). Please retry after ${orgResult.retryAfterSeconds}s.`,
          currentUsage: orgResult.currentCount,
          effectiveLimit: orgResult.limit ?? 0,
          retryAfterSeconds: orgResult.retryAfterSeconds,
          resetAtUnix: orgResult.resetAtUnix,
        });
        throw markQuotaRejectionRecorded(err);
      }
    }
  }

  private assertSessionOwnership(
    session: McpSessionMetadata | null,
    principal: AuthenticatedMcpPrincipal,
  ): McpSessionMetadata {
    if (!session) {
      throw new NotFoundException("MCP session not found or expired.");
    }
    const ownsSession =
      session.organizationId === principal.orgContext.organization.id &&
      session.workspaceId === principal.workspaceContext.workspace.id &&
      session.mode === principal.mode &&
      session.principalKey === principal.principalKey;

    if (!ownsSession) {
      throw new ForbiddenException("MCP session belongs to a different principal or workspace.");
    }
    return session;
  }

  private setSseHeaders(res: Response): void {
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
  }

  @Post()
  @AuthRateLimit({
    bucket: "mcp:rpc",
    limit: 1_200,
    limitResolver: () => resolveSafetyMcpIpRateLimitPerMin(),
    windowSeconds: MCP_RPC_WINDOW_SECONDS,
  })
  async handleStreamableHttpPost(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Headers("mcp-session-id") sessionIdHeader?: string,
  ): Promise<void> {
    await this.runtimeFlagsService?.assertFeatureEnabled("mcp_transport_enabled");
    if (Array.isArray(req.body) && req.body.length > MAX_MCP_JSONRPC_BATCH_SIZE) {
      res.status(200).json(this.buildBatchTooLargeError());
      return;
    }
    await this.chargeAdditionalBatchTokens(req, res, req.body);
    const principal = req.mcpPrincipal!;
    const explicitSessionId = sessionIdHeader?.trim();
    if (explicitSessionId) {
      const existing = await this.mcpSessionService.getSession(explicitSessionId);
      this.assertSessionOwnership(existing, principal);
    }

    const result = await this.mcpServerService.handleJsonRpcPayload(principal, req.body);

    if (result.isInitialize) {
      const created = await this.mcpSessionService.createSession({
        organizationId: principal.orgContext.organization.id,
        workspaceId: principal.workspaceContext.workspace.id,
        mode: principal.mode,
        principalKey: principal.principalKey,
      });
      res.setHeader("Mcp-Session-Id", created.sessionId);
    }

    if (result.isNotificationOnly) {
      res.status(202).end();
      return;
    }

    res.status(200).json(result.response);
  }

  @Get()
  @AuthRateLimit({
    bucket: "mcp:sse",
    limit: 1_200,
    limitResolver: () => resolveSafetyMcpIpRateLimitPerMin(),
    windowSeconds: MCP_RPC_WINDOW_SECONDS,
  })
  async handleStreamableHttpGet(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Headers("mcp-session-id") sessionIdHeader?: string,
  ): Promise<void> {
    await this.runtimeFlagsService?.assertFeatureEnabled("mcp_transport_enabled");
    const principal = req.mcpPrincipal!;
    const sessionId = sessionIdHeader?.trim();
    if (!sessionId) {
      throw new BadRequestException("Mcp-Session-Id header is required for GET /api/mcp.");
    }

    const existing = await this.mcpSessionService.getSession(sessionId);
    this.assertSessionOwnership(existing, principal);

    res.setHeader("Mcp-Session-Id", sessionId);
    this.setSseHeaders(res);

    const unsubscribe = await this.mcpSessionService.subscribeSession(sessionId, (payload) => {
      if (!res.writableEnded) {
        res.write(`event: message\ndata: ${payload}\n\n`);
      }
    });

    const keepalive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(": keepalive\n\n");
      }
    }, SSE_KEEPALIVE_INTERVAL_MS);

    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      clearInterval(keepalive);
      void unsubscribe();
    };

    req.on("close", cleanup);
    res.on("close", cleanup);
  }

  @Delete()
  @AuthRateLimit({
    bucket: "mcp:rpc",
    limit: 1_200,
    limitResolver: () => resolveSafetyMcpIpRateLimitPerMin(),
    windowSeconds: MCP_RPC_WINDOW_SECONDS,
  })
  async handleStreamableHttpDelete(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Headers("mcp-session-id") sessionIdHeader?: string,
  ): Promise<void> {
    await this.runtimeFlagsService?.assertFeatureEnabled("mcp_transport_enabled");
    const principal = req.mcpPrincipal!;
    const sessionId = sessionIdHeader?.trim();
    if (!sessionId) {
      throw new BadRequestException("Mcp-Session-Id header is required for DELETE /api/mcp.");
    }

    const existing = await this.mcpSessionService.getSession(sessionId, false);
    this.assertSessionOwnership(existing, principal);
    await this.mcpSessionService.deleteSession(sessionId);
    res.status(204).end();
  }

  @Get("sse")
  @AuthRateLimit({
    bucket: "mcp:sse",
    limit: 1_200,
    limitResolver: () => resolveSafetyMcpIpRateLimitPerMin(),
    windowSeconds: MCP_RPC_WINDOW_SECONDS,
  })
  async handleLegacySse(@Req() req: AuthenticatedRequest, @Res() res: Response): Promise<void> {
    await this.runtimeFlagsService?.assertFeatureEnabled("mcp_transport_enabled");
    const principal = req.mcpPrincipal!;
    const session = await this.mcpSessionService.createSession({
      organizationId: principal.orgContext.organization.id,
      workspaceId: principal.workspaceContext.workspace.id,
      mode: principal.mode,
      principalKey: principal.principalKey,
    });

    this.setSseHeaders(res);

    const unsubscribe = await this.mcpSessionService.subscribeSession(
      session.sessionId,
      (payload) => {
        if (!res.writableEnded) {
          res.write(`event: message\ndata: ${payload}\n\n`);
        }
      },
    );

    res.write(
      `event: endpoint\ndata: /api/mcp/messages?sessionId=${encodeURIComponent(session.sessionId)}\n\n`,
    );

    const keepalive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(": keepalive\n\n");
      }
    }, SSE_KEEPALIVE_INTERVAL_MS);

    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      clearInterval(keepalive);
      void unsubscribe();
    };

    req.on("close", cleanup);
    res.on("close", cleanup);
  }

  @Post("messages")
  @AuthRateLimit({
    bucket: "mcp:rpc",
    limit: 1_200,
    limitResolver: () => resolveSafetyMcpIpRateLimitPerMin(),
    windowSeconds: MCP_RPC_WINDOW_SECONDS,
  })
  async handleLegacySseMessage(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    await this.runtimeFlagsService?.assertFeatureEnabled("mcp_transport_enabled");
    if (Array.isArray(req.body) && req.body.length > MAX_MCP_JSONRPC_BATCH_SIZE) {
      res.status(400).json(this.buildBatchTooLargeError());
      return;
    }
    await this.chargeAdditionalBatchTokens(req, res, req.body);
    const principal = req.mcpPrincipal!;
    const rawSessionId = req.query?.["sessionId"];
    const sessionId = typeof rawSessionId === "string" ? rawSessionId.trim() : "";
    if (!sessionId) {
      throw new BadRequestException("sessionId query parameter is required.");
    }

    const session = await this.mcpSessionService.getSession(sessionId);
    this.assertSessionOwnership(session, principal);

    const result = await this.mcpServerService.handleJsonRpcPayload(principal, req.body);
    if (!result.isNotificationOnly && result.response !== null) {
      await this.mcpSessionService.publishSessionMessage(sessionId, result.response);
    }

    res.status(202).json({ accepted: true });
  }
}
