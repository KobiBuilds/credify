import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { Obv3ImsxStatusInfoDto } from "@credify/helpers";
import { Obv3ApiException, captureSentryException } from "@credify/server";

function mapMinorCode(status: number): string {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return "invaliddata";
    case HttpStatus.UNAUTHORIZED:
      return "unauthorized";
    case HttpStatus.FORBIDDEN:
      return "forbidden";
    case HttpStatus.NOT_FOUND:
      return "unknownobject";
    case HttpStatus.METHOD_NOT_ALLOWED:
      return "invalid_method";
    case HttpStatus.CONFLICT:
      return "invaliddata";
    case HttpStatus.UNSUPPORTED_MEDIA_TYPE:
      return "unsupported";
    case HttpStatus.UNPROCESSABLE_ENTITY:
      return "invaliddata";
    case HttpStatus.TOO_MANY_REQUESTS:
    case HttpStatus.SERVICE_UNAVAILABLE:
      return "server_busy";
    default:
      return "internal_error";
  }
}

function buildImsxStatusInfo(
  status: number,
  description: string,
  minorCode: string,
): Obv3ImsxStatusInfoDto {
  const codeMajor: "failure" | "unsupported" =
    status === HttpStatus.METHOD_NOT_ALLOWED || status === HttpStatus.NOT_IMPLEMENTED
      ? "unsupported"
      : "failure";

  return {
    imsx_codeMajor: codeMajor,
    imsx_severity: "error",
    imsx_description: description,
    imsx_codeMinor: {
      imsx_codeMinorField: [
        {
          imsx_codeMinorFieldName: "TargetEndSystem",
          imsx_codeMinorFieldValue: minorCode,
        },
      ],
    },
  };
}

@Catch()
export class Obv3ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(Obv3ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const httpCtx = host.switchToHttp();
    const req = httpCtx.getRequest<Request>();
    const res = httpCtx.getResponse<Response>();

    if (exception instanceof Obv3ApiException) {
      if (exception.wwwAuthenticate) {
        res.setHeader("WWW-Authenticate", exception.wwwAuthenticate);
      }
      res.status(exception.getStatus()).json(exception.statusInfo);
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const rawResponse = exception.getResponse();
      let description = exception.message;
      let retryAfterSeconds: number | null = null;

      if (rawResponse && typeof rawResponse === "object") {
        const record = rawResponse as { message?: unknown; retryAfterSeconds?: unknown };
        if (Array.isArray(record.message)) {
          description = record.message.map((m) => String(m)).join("; ");
        } else if (typeof record.message === "string" && record.message.trim().length > 0) {
          description = record.message;
        }
        if (
          typeof record.retryAfterSeconds === "number" &&
          Number.isFinite(record.retryAfterSeconds) &&
          record.retryAfterSeconds > 0
        ) {
          retryAfterSeconds = Math.ceil(record.retryAfterSeconds);
        }
      }

      if (status === HttpStatus.UNAUTHORIZED && !res.getHeader("WWW-Authenticate")) {
        res.setHeader("WWW-Authenticate", 'Bearer realm="credify-obv3"');
      }
      if (
        status === HttpStatus.SERVICE_UNAVAILABLE &&
        retryAfterSeconds !== null &&
        !res.getHeader("Retry-After")
      ) {
        res.setHeader("Retry-After", String(retryAfterSeconds));
      }

      if (status >= 500) {
        this.captureServerError(exception, req, status);
      }

      res.status(status).json(buildImsxStatusInfo(status, description, mapMinorCode(status)));
      return;
    }

    this.captureServerError(exception, req, HttpStatus.INTERNAL_SERVER_ERROR);
    res
      .status(HttpStatus.INTERNAL_SERVER_ERROR)
      .json(
        buildImsxStatusInfo(
          HttpStatus.INTERNAL_SERVER_ERROR,
          "Internal server error.",
          "internal_error",
        ),
      );
  }

  private captureServerError(exception: unknown, req: Request, status: number): void {
    const method = req?.method ?? "UNKNOWN";
    const rawPath = (req?.originalUrl || req?.url || "").split("?")[0] ?? "";
    this.logger.error(
      `OB 3.0 Host API error on ${method} ${rawPath}: ${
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
