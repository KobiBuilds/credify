import { describe, expect, it } from "vitest";
import {
  ALLOWED_AVATAR_MIME_TYPES,
  AVATAR_FILENAME_REGEX,
  MAX_AVATAR_UPLOAD_BYTES,
  summarizeUserAgent,
} from "./account.contracts.js";

describe("account.contracts (F038)", () => {
  it("exports avatar constraints and strict filename regex", () => {
    expect(ALLOWED_AVATAR_MIME_TYPES).toEqual(["image/png", "image/jpeg", "image/webp"]);
    expect(MAX_AVATAR_UPLOAD_BYTES).toBe(2 * 1024 * 1024);
    expect(AVATAR_FILENAME_REGEX.test("11111111-1111-4111-8111-111111111111.png")).toBe(true);
    expect(AVATAR_FILENAME_REGEX.test("11111111-1111-4111-8111-111111111111.jpg")).toBe(true);
    expect(AVATAR_FILENAME_REGEX.test("11111111-1111-4111-8111-111111111111.webp")).toBe(true);
    expect(AVATAR_FILENAME_REGEX.test("11111111-1111-4111-8111-111111111111.svg")).toBe(false);
    expect(AVATAR_FILENAME_REGEX.test("../11111111-1111-4111-8111-111111111111.png")).toBe(false);
  });

  it("summarizes common desktop, mobile, CLI, and unknown User-Agent strings", () => {
    expect(summarizeUserAgent(null)).toBe("Unknown browser");
    expect(summarizeUserAgent("   ")).toBe("Unknown browser");
    expect(
      summarizeUserAgent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      ),
    ).toBe("Chrome on macOS");
    expect(
      summarizeUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0",
      ),
    ).toBe("Firefox on Windows");
    expect(
      summarizeUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
      ),
    ).toBe("Safari on iPhone");
    expect(
      summarizeUserAgent(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 Edg/125.0.0.0",
      ),
    ).toBe("Edge on Linux");
    expect(summarizeUserAgent("curl/8.5.0")).toBe("API / CLI Client");
    expect(summarizeUserAgent("CustomBot/1.0")).toBe("Unknown browser");
  });
});
