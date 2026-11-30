import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import type { Response } from "express";
import { McpOAuthProtocolException } from "@credify/server";

@Catch(HttpException)
export class OAuthProtocolExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");

    if (exception instanceof McpOAuthProtocolException) {
      if (exception.wwwAuthenticate) {
        res.setHeader("WWW-Authenticate", exception.wwwAuthenticate);
      }
      res.status(exception.getStatus()).json({
        error: exception.oauthError,
        error_description: exception.errorDescription,
      });
      return;
    }

    const status = exception.getStatus();
    const rawResponse = exception.getResponse();
    let description = exception.message;
    if (rawResponse && typeof rawResponse === "object") {
      const msg = (rawResponse as { message?: unknown }).message;
      if (Array.isArray(msg)) {
        description = msg.map((m) => String(m)).join("; ");
      } else if (typeof msg === "string" && msg.trim().length > 0) {
        description = msg;
      }
    }

    const oauthError =
      status === HttpStatus.UNAUTHORIZED
        ? "invalid_client"
        : exception instanceof BadRequestException
          ? "invalid_request"
          : status === HttpStatus.TOO_MANY_REQUESTS
            ? "temporarily_unavailable"
            : "server_error";

    res.status(status).json({
      error: oauthError,
      error_description: description,
    });
  }
}
