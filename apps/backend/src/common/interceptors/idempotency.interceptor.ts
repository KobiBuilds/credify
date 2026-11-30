import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Response } from "express";
import { from, of, throwError, type Observable } from "rxjs";
import { catchError, mergeMap } from "rxjs/operators";
import { IdempotencyService } from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";

const NEST_HTTP_CODE_METADATA = "__httpCode__";

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  private resolveStatusCode(
    context: ExecutionContext,
    req: AuthenticatedRequest,
    res: Response,
  ): number {
    const explicitLocalsCode = (res.locals as { credifyStatusCode?: unknown } | undefined)
      ?.credifyStatusCode;
    if (typeof explicitLocalsCode === "number" && explicitLocalsCode >= 100) {
      return explicitLocalsCode;
    }
    const metadataCode = this.reflector.get<number | undefined>(
      NEST_HTTP_CODE_METADATA,
      context.getHandler(),
    );
    if (typeof metadataCode === "number" && metadataCode >= 100) {
      return metadataCode;
    }
    if (res.statusCode && res.statusCode !== 200) {
      return res.statusCode;
    }
    return req.method.toUpperCase() === "POST" ? 201 : 200;
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const res = context.switchToHttp().getResponse<Response>();

    if (req.idempotencyReplay) {
      res.setHeader("Idempotency-Replayed", "true");
      res.status(req.idempotencyReplay.statusCode);
      return of(req.idempotencyReplay.responseJson);
    }

    const ctx = req.idempotencyContext;
    if (!ctx) {
      return next.handle();
    }

    return from(this.idempotencyService.acquireInFlightLock(ctx)).pipe(
      mergeMap(({ recordId }) =>
        next.handle().pipe(
          mergeMap((responseBody) => {
            const statusCode = this.resolveStatusCode(context, req, res);
            return from(
              this.idempotencyService.commitResponse({
                recordId,
                workspaceId: ctx.workspaceId,
                method: ctx.method,
                path: ctx.path,
                idempotencyKey: ctx.idempotencyKey,
                requestHash: ctx.requestHash,
                statusCode,
                responseJson: responseBody,
              }),
            ).pipe(mergeMap(() => of(responseBody)));
          }),
          catchError((err: unknown) =>
            from(this.idempotencyService.rollbackInFlight(recordId)).pipe(
              mergeMap(() => throwError(() => err)),
            ),
          ),
        ),
      ),
    );
  }
}
