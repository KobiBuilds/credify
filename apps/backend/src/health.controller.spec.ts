import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { HealthController } from "./health.controller.js";

describe("HealthController", () => {
  it("returns ok health payload for credify-backend", async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
    }).compile();

    const controller = moduleRef.get(HealthController);
    const result = controller.getHealth();

    expect(result.status).toBe("ok");
    expect(result.service).toBe("credify-backend");
    expect(result.version).toBe("0.1.0");
    expect(typeof result.timestamp).toBe("string");
  });
});
