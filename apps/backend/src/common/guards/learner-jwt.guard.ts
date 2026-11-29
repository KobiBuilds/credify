import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import {
  LearnerBackpackService,
  LearnerJwtService,
  type LearnerProfileSelfRecord,
} from "@credify/server";
import { LEARNER_SESSION_COOKIE } from "../utils/auth-cookies.util.js";

export interface LearnerAuthenticatedRequest extends Request {
  learnerProfile?: LearnerProfileSelfRecord;
}

@Injectable()
export class LearnerJwtGuard implements CanActivate {
  constructor(
    private readonly learnerJwtService: LearnerJwtService,
    private readonly learnerBackpackService: LearnerBackpackService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<LearnerAuthenticatedRequest>();
    const token = this.extractToken(req);
    if (!token) {
      throw new UnauthorizedException("Learner authentication required.");
    }

    const payload = await this.learnerJwtService.verifyLearnerToken(token);
    const activeProfile = await this.learnerBackpackService.getActiveProfileById(payload.sub);
    if (!activeProfile) {
      throw new UnauthorizedException("Learner profile is no longer active.");
    }

    req.learnerProfile = activeProfile;
    return true;
  }

  private extractToken(req: Request): string | null {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const cookieToken = cookies?.[LEARNER_SESSION_COOKIE];
    if (typeof cookieToken === "string" && cookieToken.trim().length > 0) {
      return cookieToken.trim();
    }

    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      const bearer = authHeader.slice(7).trim();
      if (bearer.length > 0) {
        return bearer;
      }
    }

    return null;
  }
}
