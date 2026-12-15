import { describe, expect, it } from "vitest";
import {
  trimTrailingChar,
  trimTrailingChars,
  trimTrailingDots,
  trimTrailingSlashes,
} from "./string-trim.util.js";

describe("string-trim utilities (linear-time ReDoS-safe)", () => {
  it("strips trailing slashes without altering interior slashes", () => {
    expect(trimTrailingSlashes("https://api.example.com/api///")).toBe(
      "https://api.example.com/api",
    );
    expect(trimTrailingSlashes("https://api.example.com")).toBe("https://api.example.com");
    expect(trimTrailingSlashes("///")).toBe("");
    expect(trimTrailingSlashes("")).toBe("");
  });

  it("strips trailing dots without altering interior dots", () => {
    expect(trimTrailingDots("certs.acme.edu...")).toBe("certs.acme.edu");
    expect(trimTrailingDots("certs.acme.edu")).toBe("certs.acme.edu");
    expect(trimTrailingDots("...")).toBe("");
    expect(trimTrailingDots("")).toBe("");
  });

  it("strips trailing punctuation sets with trimTrailingChars", () => {
    expect(trimTrailingChars("May 12, 2026.,.", ".,")).toBe("May 12, 2026");
    expect(trimTrailingChars("May 12, 2026", ".,")).toBe("May 12, 2026");
    expect(trimTrailingChar("abc---", "-")).toBe("abc");
    expect(trimTrailingChar("abc", "--")).toBe("abc");
  });

  it("handles long adversarial repeated-character strings in linear time", () => {
    const start = performance.now();
    const slashes = `${"/".repeat(50_000)}x`;
    const dots = `${".".repeat(50_000)}x`;
    expect(trimTrailingSlashes(slashes)).toBe(slashes);
    expect(trimTrailingDots(dots)).toBe(dots);
    expect(trimTrailingSlashes(`${"a".repeat(1_000)}${"/".repeat(50_000)}`)).toBe(
      "a".repeat(1_000),
    );
    expect(performance.now() - start).toBeLessThan(200);
  });
});
