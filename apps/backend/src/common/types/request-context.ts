import type { Request } from "express";
import type { OrganizationContext, PublicUser, WorkspaceContext } from "@credify/server";

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
  orgContext?: OrganizationContext;
  workspaceContext?: WorkspaceContext;
  cookies: Record<string, string | undefined>;
}
