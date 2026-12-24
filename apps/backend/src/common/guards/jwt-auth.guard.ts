import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import {
  JwtTokenService,
  RequestContextStore,
  UserRepository,
  createUserSuspendedException,
} from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";
import { ACCESS_TOKEN_COOKIE } from "../utils/auth-cookies.util.js";

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtTokenService: JwtTokenService,
    private readonly userRepository: UserRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.extractToken(req);

    if (!token) {
      throw new UnauthorizedException("Authentication token is required.");
    }

    const payload = await this.jwtTokenService.verifyAccessToken(token);
    const userRecord =
      typeof this.userRepository.findAuthStateById === "function"
        ? await this.userRepository.findAuthStateById(payload.sub)
        : await this.userRepository.findPublicById(payload.sub);
    if (!userRecord) {
      throw new UnauthorizedException("User account is invalid or deactivated.");
    }
    if (
      "suspendedAt" in userRecord &&
      userRecord.suspendedAt !== null &&
      userRecord.suspendedAt !== undefined
    ) {
      throw createUserSuspendedException();
    }

    const user = {
      id: userRecord.id,
      email: userRecord.email,
      name: userRecord.name,
      avatarUrl: userRecord.avatarUrl,
      emailVerifiedAt: userRecord.emailVerifiedAt,
      createdAt: userRecord.createdAt,
      updatedAt: userRecord.updatedAt,
    };

    req.user = user;
    RequestContextStore.patch({
      actorType: "USER",
      actorId: user.id,
      actorLabel: `user:${user.id}`,
    });
    return true;
  }

  private extractToken(req: AuthenticatedRequest): string | undefined {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
      const bearerToken = authHeader.slice(7).trim();
      if (bearerToken) {
        return bearerToken;
      }
    }

    const cookieToken = req.cookies?.[ACCESS_TOKEN_COOKIE];
    return typeof cookieToken === "string" && cookieToken.trim() ? cookieToken.trim() : undefined;
  }
}
