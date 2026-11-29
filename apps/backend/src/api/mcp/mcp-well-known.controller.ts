import { Controller, Get, Header, UseGuards } from "@nestjs/common";
import type {
  McpOAuthAuthorizationServerMetadataDto,
  McpOAuthProtectedResourceMetadataDto,
} from "@credify/helpers";
import { McpOAuthService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller()
@UseGuards(AuthRateLimitGuard)
export class McpWellKnownController {
  constructor(private readonly mcpOAuthService: McpOAuthService) {}

  @Get(".well-known/oauth-protected-resource")
  @Header("Cache-Control", "public, max-age=300")
  @AuthRateLimit({ bucket: "mcp:well-known", limit: 120, windowSeconds: 60 })
  getProtectedResourceMetadata(): McpOAuthProtectedResourceMetadataDto {
    return this.mcpOAuthService.getProtectedResourceMetadata();
  }

  @Get(".well-known/oauth-protected-resource/api/mcp")
  @Header("Cache-Control", "public, max-age=300")
  @AuthRateLimit({ bucket: "mcp:well-known", limit: 120, windowSeconds: 60 })
  getMcpProtectedResourceMetadata(): McpOAuthProtectedResourceMetadataDto {
    return this.mcpOAuthService.getProtectedResourceMetadata();
  }

  @Get(".well-known/oauth-authorization-server")
  @Header("Cache-Control", "public, max-age=300")
  @AuthRateLimit({ bucket: "mcp:well-known", limit: 120, windowSeconds: 60 })
  getAuthorizationServerMetadata(): McpOAuthAuthorizationServerMetadataDto {
    return this.mcpOAuthService.getAuthorizationServerMetadata();
  }
}
