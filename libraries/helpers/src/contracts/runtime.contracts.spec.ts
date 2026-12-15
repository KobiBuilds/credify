import { describe, expect, it } from "vitest";
import { DEFAULT_APP_VERSION, resolveAppVersion } from "./runtime.contracts.js";

describe("resolveAppVersion", () => {
  it("returns DEFAULT_APP_VERSION when CREDIFY_VERSION is unset or blank", () => {
    expect(resolveAppVersion({})).toBe(DEFAULT_APP_VERSION);
    expect(resolveAppVersion({ CREDIFY_VERSION: "" })).toBe(DEFAULT_APP_VERSION);
    expect(resolveAppVersion({ CREDIFY_VERSION: "   " })).toBe(DEFAULT_APP_VERSION);
  });

  it("returns explicit SemVer, prerelease, and sha versions cleanly", () => {
    expect(resolveAppVersion({ CREDIFY_VERSION: "0.5.0" })).toBe("0.5.0");
    expect(resolveAppVersion({ CREDIFY_VERSION: "  0.5.0  " })).toBe("0.5.0");
    expect(resolveAppVersion({ CREDIFY_VERSION: "1.2.3-rc.1+build.42" })).toBe(
      "1.2.3-rc.1+build.42",
    );
    expect(resolveAppVersion({ CREDIFY_VERSION: "0.0.0-sha.69b0843" })).toBe("0.0.0-sha.69b0843");
  });

  it("strips a leading v prefix on SemVer release tags", () => {
    expect(resolveAppVersion({ CREDIFY_VERSION: "v0.5.0" })).toBe("0.5.0");
    expect(resolveAppVersion({ CREDIFY_VERSION: "v2.1.0-beta.3" })).toBe("2.1.0-beta.3");
  });

  it("falls back safely when CREDIFY_VERSION contains unsafe characters or exceeds 64 chars", () => {
    expect(resolveAppVersion({ CREDIFY_VERSION: "0.5.0; rm -rf /" })).toBe(DEFAULT_APP_VERSION);
    expect(resolveAppVersion({ CREDIFY_VERSION: "<script>alert(1)</script>" })).toBe(
      DEFAULT_APP_VERSION,
    );
    expect(resolveAppVersion({ CREDIFY_VERSION: "a".repeat(65) })).toBe(DEFAULT_APP_VERSION);
  });
});
