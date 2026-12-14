import { CanActivate, ExecutionContext, HttpStatus, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import type { Obv3OAuthScope } from "@credify/helpers";
import {
  Obv3ApiException,
  Obv3OAuthService,
  type AuthenticatedObv3TokenContext,
} from "@credify/server";

export const OBV3_OAUTH_SCOPE_KEY = "obv3_oauth_scope";

export const RequireObv3OAuthScope = (scope: Obv3OAuthScope) =>
  SetMetadata(OBV3_OAUTH_SCOPE_KEY, scope);

export interface Obv3AuthenticatedRequest extends Request {
  obv3Auth?: AuthenticatedObv3TokenContext;
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const trimmed = authHeader.trim();
  if (trimmed.length <= 7 || trimmed.slice(0, 6).toLowerCase() !== "bearer") {
    return null;
  }
  const sep = trimmed.charCodeAt(6);
  if (sep !== 0x20 && sep !== 0x09) {
    return null;
  }
  const token = trimmed.slice(7).trim();
  return token.length > 0 ? token : null;
}

@Injectable()
export class Obv3OAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly obv3OAuthService: Obv3OAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredScope = this.reflector.getAllAndOverride<Obv3OAuthScope | undefined>(
      OBV3_OAUTH_SCOPE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requiredScope) {
      throw new Obv3ApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "OB 3.0 OAuth scope metadata missing on protected route.",
        { minorCode: "internal_error" },
      );
    }

    const req = context.switchToHttp().getRequest<Obv3AuthenticatedRequest>();
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      throw new Obv3ApiException(HttpStatus.UNAUTHORIZED, "Missing Bearer access token.", {
        minorCode: "unauthorized",
        wwwAuthenticate: 'Bearer realm="credify-obv3"',
      });
    }

    req.obv3Auth = await this.obv3OAuthService.authenticateAccessToken(token, requiredScope);
    return true;
  }
}
