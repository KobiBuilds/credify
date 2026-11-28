import { Controller, Get, UseGuards, UseInterceptors } from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { CredentialTemplateDto } from "@credify/helpers";
import { TemplatesService } from "@credify/server";
import { GetOrgId, GetWorkspaceId } from "../../common/decorators/auth.decorators.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";

@ApiTags("Templates")
@ApiBearerAuth()
@ApiHeader({ name: "Credify-Version", required: false })
@Controller("v1/templates")
@UseGuards(CombinedAuthGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1TemplatesController {
  constructor(private readonly templatesService: TemplatesService) {}

  @Get()
  @RequireScopes("templates:read")
  @ApiOperation({ summary: "List active credential templates in the workspace" })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
  ): Promise<{ items: CredentialTemplateDto[] }> {
    return this.templatesService.listTemplates(orgId, workspaceId);
  }
}
