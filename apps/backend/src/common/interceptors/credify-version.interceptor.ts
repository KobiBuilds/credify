import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import type { Response } from "express";
import type { Observable } from "rxjs";
import { CREDIFY_API_VERSION, SUPPORTED_CREDIFY_API_VERSIONS } from "@credify/helpers";
import type { AuthenticatedRequest } from "../types/request-context.js";

@Injectable()
export class CredifyVersionInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const res = context.switchToHttp().getResponse<Response>();

    const rawHeader = req.headers["credify-version"];
    const headerVersion =
      typeof rawHeader === "string"
        ? rawHeader.trim()
        : Array.isArray(rawHeader)
          ? (rawHeader[0] ?? "").trim()
          : "";

    if (headerVersion && !SUPPORTED_CREDIFY_API_VERSIONS.includes(headerVersion)) {
      throw new BadRequestException({
        code: "UNSUPPORTED_API_VERSION",
        message: `Unsupported Credify-Version "${headerVersion}". Supported versions: ${SUPPORTED_CREDIFY_API_VERSIONS.join(", ")}.`,
      });
    }

    const storedKeyVersion =
      req.apiKey?.apiVersion && SUPPORTED_CREDIFY_API_VERSIONS.includes(req.apiKey.apiVersion)
        ? req.apiKey.apiVersion
        : undefined;
    const resolvedVersion = headerVersion || storedKeyVersion || CREDIFY_API_VERSION;
    req.resolvedCredifyVersion = resolvedVersion;
    res.setHeader("Credify-Version", resolvedVersion);

    return next.handle();
  }
}
