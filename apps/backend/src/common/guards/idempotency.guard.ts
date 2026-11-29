import {
  BadRequestException,
  CanActivate,
  ConflictException,
  ExecutionContext,
  Injectable,
} from "@nestjs/common";
import { IdempotencyService, hashCanonicalRequestBody } from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";

const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]{1,128}$/;

@Injectable()
export class IdempotencyGuard implements CanActivate {
  constructor(private readonly idempotencyService: IdempotencyService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const rawHeader = req.headers["idempotency-key"];
    const idempotencyKey =
      typeof rawHeader === "string"
        ? rawHeader.trim()
        : Array.isArray(rawHeader)
          ? (rawHeader[0] ?? "").trim()
          : "";

    if (!idempotencyKey) {
      return true;
    }

    if (req.query?.["dry_run"] === "true") {
      return true;
    }

    if (!IDEMPOTENCY_KEY_REGEX.test(idempotencyKey)) {
      throw new BadRequestException(
        "Idempotency-Key must be 1 to 128 URL-safe characters (letters, digits, '.', '_', ':', '-').",
      );
    }

    const workspaceId = req.workspaceContext?.workspace.id;
    if (!workspaceId) {
      return true;
    }

    const method = req.method.toUpperCase();
    const path = (req.originalUrl ?? req.url ?? "").split("?")[0] || req.path;
    const rawBody =
      req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const effectiveMode = req.apiKeyMode ?? (rawBody["isTest"] === true ? "TEST" : "LIVE");
    const requestHash = hashCanonicalRequestBody({
      __mode: effectiveMode,
      body: req.body ?? {},
    });

    const lookup = await this.idempotencyService.lookupReadOnly({
      workspaceId,
      method,
      path,
      idempotencyKey,
      requestHash,
    });

    if (lookup.kind === "CONFLICT_PAYLOAD") {
      throw new ConflictException({
        code: "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD",
        message: "Idempotency-Key was already used with a different request payload.",
      });
    }

    if (lookup.kind === "IN_PROGRESS") {
      throw new ConflictException({
        code: "IDEMPOTENCY_IN_PROGRESS",
        message: "A request with this Idempotency-Key is currently in progress.",
      });
    }

    if (lookup.kind === "REPLAY") {
      req.idempotencyReplay = {
        statusCode: lookup.statusCode,
        responseJson: lookup.responseJson,
      };
      return true;
    }

    req.idempotencyContext = {
      idempotencyKey,
      requestHash,
      method,
      path,
      workspaceId,
    };
    return true;
  }
}
