import { describe, expect, it } from "vitest";
import { CredifyClient, SDK_VERSION } from "./index.js";

describe("@credify/sdk", () => {
  it("normalizes trailing slashes and formats request headers", () => {
    const client = new CredifyClient({
      apiKey: "cred_test_example",
      baseUrl: "https://certs.example.com/api/v1/",
    });

    expect(SDK_VERSION).toBe("0.1.0");
    expect(client.baseUrl).toBe("https://certs.example.com/api/v1");
    expect(client.getHeaders("idem-123")).toMatchObject({
      Authorization: "Bearer cred_test_example",
      "Credify-Version": "2026-11-01",
      "Idempotency-Key": "idem-123",
    });
  });

  it("throws when apiKey is missing", () => {
    expect(() => new CredifyClient({ apiKey: "" })).toThrow("CredifyClient requires an apiKey.");
  });
});
