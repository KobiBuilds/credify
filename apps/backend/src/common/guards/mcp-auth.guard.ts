import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import type { Response } from "express";
import {
  ApiKeysService,
  BillingService,
  McpOAuthService,
  RequestContextStore,
  isCredifyApiKeyToken,
  isMcpOAuthAccessToken,
  type AuthenticatedMcpPrincipal,
} from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || authHeader.length < 7) return null;
  if (authHeader.slice(0, 6).toLowerCase() !== "bearer") return null;
  const rest = authHeader.slice(6);
  if (!/^\s/.test(rest)) return null;
  const token = rest.trim();
  return token.length > 0 ? token : null;
}

@Injectable()
export class McpAuthGuard implements CanActivate {
  constructor(
    private readonly apiKeysService: ApiKeysService,
    private readonly mcpOAuthService: McpOAuthService,
    @Optional() private readonly billingService?: BillingService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const res = context.switchToHttp().getResponse<Response>();

    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      this.failWithWwwAuthenticate(res, "Missing Bearer authorization token.");
    }

    let principal: AuthenticatedMcpPrincipal;
    try {
      if (isCredifyApiKeyToken(token)) {
        const ctx = await this.apiKeysService.authenticateBearerToken(token);
        principal = {
          authType: "api-key",
          principalKey: `apikey:${ctx.apiKey.id}`,
          mode: ctx.mode,
          scopes: ctx.apiKey.scopes,
          orgContext: ctx.orgContext,
          workspaceContext: ctx.workspaceContext,
          userId: null,
          apiKeyId: ctx.apiKey.id,
          oauthFamilyId: null,
          oauthClientId: null,
        };
      } else if (isMcpOAuthAccessToken(token)) {
        principal = await this.mcpOAuthService.authenticateAccessToken(token);
      } else {
        this.failWithWwwAuthenticate(res, "Unsupported Bearer token format for MCP.");
      }
    } catch (err) {
      if (err instanceof ForbiddenException) {
        throw err;
      }
      if (err instanceof UnauthorizedException) {
        res.setHeader("WWW-Authenticate", this.mcpOAuthService.buildWwwAuthenticateHeader());
        throw err;
      }
      this.failWithWwwAuthenticate(res, "Invalid or expired MCP authorization token.");
    }

    // F034 §4.3: Enforce MCP entitlement strictly outside the auth try/catch so
    // 402 PLAN_ENTITLEMENT_REQUIRED is never swallowed into 401.
    if (this.billingService) {
      await this.billingService.assertEntitlement(principal.orgContext.organization.id, "mcp");
    }

    req.mcpPrincipal = principal;
    req.orgContext = principal.orgContext;
    req.workspaceContext = principal.workspaceContext;
    req.apiKeyMode = principal.mode;
    RequestContextStore.patch({
      actorType: principal.authType === "api-key" ? "API_KEY" : "MCP_OAUTH",
      actorId: principal.apiKeyId ?? principal.oauthClientId ?? principal.userId ?? undefined,
      actorLabel: principal.principalKey,
      orgId: principal.orgContext.organization.id,
      workspaceId: principal.workspaceContext.workspace.id,
    });
    return true;
  }

  private failWithWwwAuthenticate(res: Response, message: string): never {
    res.setHeader("WWW-Authenticate", this.mcpOAuthService.buildWwwAuthenticateHeader());
    throw new UnauthorizedException(message);
  }
}
