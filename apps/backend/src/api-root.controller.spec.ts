import { afterEach, describe, expect, it } from "vitest";
import { SERVER_VERSION } from "@credify/server";
import { ApiRootController } from "./api-root.controller.js";

describe("ApiRootController (F025 §4.1)", () => {
  const savedFrontend = process.env.FRONTEND_URL;
  const savedMain = process.env.MAIN_URL;
  const savedAllowHttp = process.env.ALLOW_HTTP_DID_WEB;

  afterEach(() => {
    if (savedFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = savedFrontend;
    if (savedMain === undefined) delete process.env.MAIN_URL;
    else process.env.MAIN_URL = savedMain;
    if (savedAllowHttp === undefined) delete process.env.ALLOW_HTTP_DID_WEB;
    else process.env.ALLOW_HTTP_DID_WEB = savedAllowHttp;
  });

  it("returns 200 JSON service metadata with sanitized https docsUrl", () => {
    process.env.FRONTEND_URL = "https://app.opencredify.com/";
    delete process.env.ALLOW_HTTP_DID_WEB;
    const ctrl = new ApiRootController();

    expect(ctrl.getRoot()).toEqual({
      service: "credify-backend",
      status: "ok",
      version: SERVER_VERSION,
      docsUrl: "https://app.opencredify.com",
    });
    expect(ctrl.headRoot()).toBeUndefined();
  });

  it("omits docsUrl when configured frontend URL fails scheme sanitization", () => {
    process.env.FRONTEND_URL = "http://localhost:3000";
    delete process.env.ALLOW_HTTP_DID_WEB;
    const ctrl = new ApiRootController();

    expect(ctrl.getRoot()).toEqual({
      service: "credify-backend",
      status: "ok",
      version: SERVER_VERSION,
    });
  });
});
