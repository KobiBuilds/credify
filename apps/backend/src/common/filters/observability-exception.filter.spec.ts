import {
  BadRequestException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  type ArgumentsHost,
} from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as serverPkg from "@credify/server";
import { ObservabilityExceptionFilter } from "./observability-exception.filter.js";

describe("ObservabilityExceptionFilter (F021 AC-5)", () => {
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

  it("captures 5xx HttpExceptions and unhandled Errors to Sentry while preserving BaseExceptionFilter serialization", () => {
    const captureSpy = vi.spyOn(serverPkg, "captureSentryException").mockReturnValue("evt-1");
    const superCatchSpy = vi
      .spyOn(BaseExceptionFilter.prototype, "catch")
      .mockImplementation(() => {});

    const filter = new ObservabilityExceptionFilter();
    const host = createMockHost();

    const err500 = new InternalServerErrorException("DB blew up");
    const rawErr = new Error("Unexpected crash");

    filter.catch(err500, host);
    filter.catch(rawErr, host);

    expect(captureSpy).toHaveBeenCalledTimes(2);
    expect(captureSpy).toHaveBeenNthCalledWith(1, err500, {
      httpMethod: "POST",
      httpPath: "/api/credentials",
      httpStatus: 500,
    });
    expect(captureSpy).toHaveBeenNthCalledWith(2, rawErr, {
      httpMethod: "POST",
      httpPath: "/api/credentials",
      httpStatus: 500,
    });
    expect(superCatchSpy).toHaveBeenCalledTimes(2);
  });
});
