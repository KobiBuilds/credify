import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { Obv3OAuthProtocolException, captureSentryException } from "@credify/server";

@Catch()
export class Obv3OAuthExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(Obv3OAuthExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const httpCtx = host.switchToHttp();
    const req = httpCtx.getRequest<Request>();
    const res = httpCtx.getResponse<Response>();

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Pragma", "no-cache");

    if (exception instanceof Obv3OAuthProtocolException) {
      if (exception.requireBasicChallenge) {
        res.setHeader("WWW-Authenticate", 'Basic realm="credify-obv3"');
      }
      res.status(exception.getStatus()).json({
        error: exception.oauthError,
        error_description: exception.oauthDescription,
      });
      return;
    }

    if (exception instanceof HttpException) {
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

      if (status === HttpStatus.UNAUTHORIZED && !res.getHeader("WWW-Authenticate")) {
        res.setHeader("WWW-Authenticate", 'Basic realm="credify-obv3"');
      }

      const oauthError =
        status === HttpStatus.UNAUTHORIZED
          ? "invalid_client"
          : exception instanceof BadRequestException
            ? "invalid_request"
            : status === HttpStatus.TOO_MANY_REQUESTS || status === HttpStatus.SERVICE_UNAVAILABLE
              ? "temporarily_unavailable"
              : "server_error";

      if (status >= 500) {
        this.captureServerError(exception, req, status);
      }

      res.status(status).json({
        error: oauthError,
        error_description: description,
      });
      return;
    }

    this.captureServerError(exception, req, HttpStatus.INTERNAL_SERVER_ERROR);
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      error: "server_error",
      error_description: "Internal server error.",
    });
  }

  private captureServerError(exception: unknown, req: Request, status: number): void {
    const method = req?.method ?? "UNKNOWN";
    const rawPath = (req?.originalUrl || req?.url || "").split("?")[0] ?? "";
    this.logger.error(
      `OB 3.0 OAuth error on ${method} ${rawPath}: ${
        exception instanceof Error ? exception.message : String(exception)
      }`,
      exception instanceof Error ? exception.stack : undefined,
    );
    captureSentryException(exception, {
      httpMethod: method,
      httpPath: rawPath,
      httpStatus: status,
    });
  }
}
