import {
  BadRequestException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  NotFoundException,
  Optional,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import {
  McpServerService,
  McpSessionService,
  RuntimeFlagsService,
  type AuthenticatedMcpPrincipal,
  type McpSessionMetadata,
} from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { McpAuthGuard } from "../../common/guards/mcp-auth.guard.js";
import { McpOriginGuard } from "../../common/guards/mcp-origin.guard.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

const SSE_KEEPALIVE_INTERVAL_MS = 15_000;

@Controller("mcp")
@UseGuards(McpOriginGuard, McpAuthGuard, AuthRateLimitGuard)
export class McpTransportController {
  constructor(
    private readonly mcpServerService: McpServerService,
    private readonly mcpSessionService: McpSessionService,
    @Optional() private readonly runtimeFlagsService?: RuntimeFlagsService,
  ) {}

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
  @AuthRateLimit({ bucket: "mcp:rpc", limit: 180, windowSeconds: 60 })
  async handleStreamableHttpPost(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Headers("mcp-session-id") sessionIdHeader?: string,
  ): Promise<void> {
    await this.runtimeFlagsService?.assertFeatureEnabled("mcp_transport_enabled");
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
  @AuthRateLimit({ bucket: "mcp:sse", limit: 180, windowSeconds: 60 })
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
  @AuthRateLimit({ bucket: "mcp:rpc", limit: 180, windowSeconds: 60 })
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
  @AuthRateLimit({ bucket: "mcp:sse", limit: 180, windowSeconds: 60 })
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
  @AuthRateLimit({ bucket: "mcp:rpc", limit: 180, windowSeconds: 60 })
  async handleLegacySseMessage(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    await this.runtimeFlagsService?.assertFeatureEnabled("mcp_transport_enabled");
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
