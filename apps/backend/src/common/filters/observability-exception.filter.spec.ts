import {
  BadRequestException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  type ArgumentsHost,
} from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as serverPkg from "@credify/server";
import { ObservabilityExceptionFilter } from "./observability-exception.filter.js";

describe("ObservabilityExceptionFilter (F021 AC-5 & F029 AC-3)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function createMockHost(): ArgumentsHost {
    return {
      switchToHttp: () => ({
        getRequest: () => ({ method: "POST", originalUrl: "/api/credentials?secret=1" }),
        getResponse: () => ({}),
        getNext: () => ({}),
      }),
    } as unknown as ArgumentsHost;
  }

  it("ignores 4xx HttpExceptions without capturing to Sentry and delegates untouched to BaseExceptionFilter", () => {
    const captureSpy = vi.spyOn(serverPkg, "captureSentryException").mockReturnValue(null);
    const superCatchSpy = vi
      .spyOn(BaseExceptionFilter.prototype, "catch")
      .mockImplementation(() => {});

    const filter = new ObservabilityExceptionFilter();
    const host = createMockHost();

    filter.catch(new BadRequestException("Invalid payload"), host);
    filter.catch(new HttpException("Too Many Requests", HttpStatus.TOO_MANY_REQUESTS), host);

    expect(captureSpy).not.toHaveBeenCalled();
    expect(superCatchSpy).toHaveBeenCalledTimes(2);
  });

  it("captures 5xx HttpExceptions and unhandled Errors with errorCode and httpStatus in both logger.error(msg, stack, meta) and Sentry", () => {
    const captureSpy = vi.spyOn(serverPkg, "captureSentryException").mockReturnValue("evt-1");
    const loggerErrorSpy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const superCatchSpy = vi
      .spyOn(BaseExceptionFilter.prototype, "catch")
      .mockImplementation(() => {});

    const filter = new ObservabilityExceptionFilter();
    const host = createMockHost();

    const err500 = new InternalServerErrorException("DB blew up");
    const coded503 = new HttpException(
      { code: "STORAGE_UNAVAILABLE", message: "Upstream bucket timeout" },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
    const rawErr = new TypeError("Unexpected crash");

    filter.catch(err500, host);
    filter.catch(coded503, host);
    filter.catch(rawErr, host);
    filter.catch("non-error string throw", host);

    expect(captureSpy).toHaveBeenCalledTimes(4);
    expect(captureSpy).toHaveBeenNthCalledWith(1, err500, {
      httpMethod: "POST",
      httpPath: "/api/credentials",
      httpStatus: 500,
      errorCode: "InternalServerErrorException",
    });
    expect(captureSpy).toHaveBeenNthCalledWith(2, coded503, {
      httpMethod: "POST",
      httpPath: "/api/credentials",
      httpStatus: 503,
      errorCode: "STORAGE_UNAVAILABLE",
    });
    expect(captureSpy).toHaveBeenNthCalledWith(3, rawErr, {
      httpMethod: "POST",
      httpPath: "/api/credentials",
      httpStatus: 500,
      errorCode: "TypeError",
    });
    expect(captureSpy).toHaveBeenNthCalledWith(4, "non-error string throw", {
      httpMethod: "POST",
      httpPath: "/api/credentials",
      httpStatus: 500,
    });

    // Verify (message, stack, metadata) parameter ordering for CredifyLoggerService
    expect(loggerErrorSpy).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("Unhandled server exception on POST /api/credentials"),
      coded503.stack,
      {
        httpMethod: "POST",
        httpPath: "/api/credentials",
        httpStatus: 503,
        errorCode: "STORAGE_UNAVAILABLE",
      },
    );
    expect(loggerErrorSpy).toHaveBeenNthCalledWith(
      4,
      expect.stringContaining("non-error string throw"),
      undefined,
      {
        httpMethod: "POST",
        httpPath: "/api/credentials",
        httpStatus: 500,
      },
    );
    expect(superCatchSpy).toHaveBeenCalledTimes(4);
  });
});
