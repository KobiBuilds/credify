import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_APP_VERSION } from "@credify/helpers";
import { ApiRootController } from "./api-root.controller.js";

describe("ApiRootController (F025 §4.1)", () => {
  const savedFrontend = process.env.FRONTEND_URL;
  const savedMain = process.env.MAIN_URL;
  const savedAllowHttp = process.env.ALLOW_HTTP_DID_WEB;
  const savedVersion = process.env.CREDIFY_VERSION;

  afterEach(() => {
    if (savedFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = savedFrontend;
    if (savedMain === undefined) delete process.env.MAIN_URL;
    else process.env.MAIN_URL = savedMain;
    if (savedAllowHttp === undefined) delete process.env.ALLOW_HTTP_DID_WEB;
    else process.env.ALLOW_HTTP_DID_WEB = savedAllowHttp;
    if (savedVersion === undefined) delete process.env.CREDIFY_VERSION;
    else process.env.CREDIFY_VERSION = savedVersion;
  });

  it("returns 200 JSON service metadata with sanitized https docsUrl", () => {
    delete process.env.CREDIFY_VERSION;
    process.env.FRONTEND_URL = "https://app.opencredify.com/";
    delete process.env.ALLOW_HTTP_DID_WEB;
    const ctrl = new ApiRootController();

    expect(ctrl.getRoot()).toEqual({
      service: "credify-backend",
      status: "ok",
      version: DEFAULT_APP_VERSION,
      docsUrl: "https://app.opencredify.com",
    });
    expect(ctrl.headRoot()).toBeUndefined();

    process.env.CREDIFY_VERSION = "0.5.0";
    expect(ctrl.getRoot().version).toBe("0.5.0");
  });

  it("omits docsUrl when configured frontend URL fails scheme sanitization", () => {
    delete process.env.CREDIFY_VERSION;
    process.env.FRONTEND_URL = "http://localhost:3000";
    delete process.env.ALLOW_HTTP_DID_WEB;
    const ctrl = new ApiRootController();

    expect(ctrl.getRoot()).toEqual({
      service: "credify-backend",
      status: "ok",
      version: DEFAULT_APP_VERSION,
    });
  });
});
