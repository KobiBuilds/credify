import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLiveBackendApp, type LiveBackendApp } from "./helpers/e2e-app.js";

describe("Backend Live E2E (AppModule + PostgreSQL 18.7 + Redis 8)", () => {
  let live: LiveBackendApp;

  beforeAll(async () => {
    live = await createLiveBackendApp();
  });

  afterAll(async () => {
    if (live) {
      await live.close();
    }
  });

  it("GET /api/health responds 200 with service metadata over real HTTP", async () => {
    const res = await fetch(`${live.baseUrl}/api/health`);
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      status: string;
      service: string;
      version: string;
      timestamp: string;
    };

    expect(body.status).toBe("ok");
    expect(body.service).toBe("credify-backend");
    expect(typeof body.version).toBe("string");
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });

  it("returns 404 on unknown API routes", async () => {
    const res = await fetch(`${live.baseUrl}/api/non-existent-route`);
    expect(res.status).toBe(404);
  });
});
