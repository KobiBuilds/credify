import type { Request } from "express";
import type { ApiKeyDto, ApiKeyModeValue } from "@credify/helpers";
import type {
  AuthenticatedMcpPrincipal,
  OrganizationContext,
  PublicUser,
  WorkspaceContext,
} from "@credify/server";

export interface IdempotencyRequestContext {
  idempotencyKey: string;
  requestHash: string;
  method: string;
  path: string;
  workspaceId: string;
}

export interface IdempotencyReplayPayload {
  statusCode: number;
  responseJson: unknown;
}

export interface AuthenticatedRequest extends Request {
  authKind?: "jwt" | "api-key";
  user?: PublicUser;
  apiKey?: ApiKeyDto;
  apiKeyMode?: ApiKeyModeValue;
  orgContext?: OrganizationContext;
  workspaceContext?: WorkspaceContext;
  mcpPrincipal?: AuthenticatedMcpPrincipal;
  idempotencyContext?: IdempotencyRequestContext;
  idempotencyReplay?: IdempotencyReplayPayload;
  resolvedCredifyVersion?: string;
  cookies: Record<string, string | undefined>;
}
