import { SetMetadata } from "@nestjs/common";
import type { ApiKeyScope } from "@credify/helpers";

export const REQUIRED_SCOPES_KEY = "credify:required_scopes";

export type ScopeRequirement = ApiKeyScope | readonly ApiKeyScope[];

export const RequireScopes = (...scopes: ScopeRequirement[]) =>
  SetMetadata(REQUIRED_SCOPES_KEY, scopes);
