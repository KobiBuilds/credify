import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { OrganizationsService } from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

    if (!orgId || !UUID_REGEX.test(orgId)) {
      throw new BadRequestException("Header x-credify-org must be a valid UUID.");
    }

    req.orgContext = await this.organizationsService.getOrganizationContext(orgId, req.user.id);
    return true;
  }
}
