import { Catch, HttpException, Logger, type ArgumentsHost } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { captureSentryException } from "@credify/server";

/**
 * Global exception filter (F021 §4.5) extending NestJS BaseExceptionFilter:
 * - Captures ONLY unhandled errors and HTTP 5xx exceptions to Sentry & error logs
 * - Ignores client 4xx responses (ValidationPipe, 401, 403, 404, 409, 429)
 * - Delegates response serialization untouched to super.catch() so NestJS and
 *   controller-scoped filters (e.g. OAuthProtocolExceptionFilter) remain unchanged.
 */
@Catch()
export class ObservabilityExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(ObservabilityExceptionFilter.name);

  override catch(exception: unknown, host: ArgumentsHost): void {
    const isHttp = exception instanceof HttpException;
    const status = isHttp ? exception.getStatus() : 500;

    if (!isHttp || status >= 500) {
      const httpCtx = host.switchToHttp();
      const req = httpCtx.getRequest<{ method?: string; originalUrl?: string; url?: string }>();
      const method = req?.method ?? "UNKNOWN";
      const rawPath = (req?.originalUrl || req?.url || "").split("?")[0] ?? "";

      this.logger.error(
        `Unhandled server exception on ${method} ${rawPath}: ${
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

    super.catch(exception, host);
  }
}
