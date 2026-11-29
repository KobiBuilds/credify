import { SetMetadata } from "@nestjs/common";
import type { ApiKeyScope } from "@credify/helpers";

export const REQUIRED_SCOPES_KEY = "credify:required_scopes";

export const RequireScopes = (...scopes: ApiKeyScope[]) => SetMetadata(REQUIRED_SCOPES_KEY, scopes);
