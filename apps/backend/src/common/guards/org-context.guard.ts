import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { isPrefixedId } from "@credify/helpers";
import { OrganizationsService } from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";

@Injectable()
export class OrgContextGuard implements CanActivate {
  constructor(private readonly organizationsService: OrganizationsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.user) {
      throw new UnauthorizedException("Authentication is required.");
    }

    const rawHeader = req.headers["x-credify-org"];
    const orgId = typeof rawHeader === "string" ? rawHeader.trim() : "";

    if (!orgId || !isPrefixedId(orgId, "org")) {
      throw new BadRequestException("Header x-credify-org must be a valid org_* entity ID.");
    }

    req.orgContext = await this.organizationsService.getOrganizationContext(orgId, req.user.id);
    return true;
  }
}
