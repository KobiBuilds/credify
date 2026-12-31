import { describe, expect, it } from "vitest";
import { matchesIfNoneMatch } from "./http-cache.util.js";

describe("matchesIfNoneMatch (RFC 9110 §13.1.2)", () => {
  it("matches identical weak ETags, weak-vs-strong normalized tags, comma lists, and wildcards", () => {
    const etag = 'W/"pv-w-1234567890abcdef"';
    expect(matchesIfNoneMatch(etag, etag)).toBe(true);
    expect(matchesIfNoneMatch('"pv-w-1234567890abcdef"', etag)).toBe(true);
    expect(matchesIfNoneMatch('"other", W/"pv-w-1234567890abcdef"', etag)).toBe(true);
    expect(matchesIfNoneMatch("*", etag)).toBe(true);
  });

  it("returns false for mismatched or missing headers/tags", () => {
    const etag = 'W/"pv-w-1234567890abcdef"';
    expect(matchesIfNoneMatch(undefined, etag)).toBe(false);
    expect(matchesIfNoneMatch(etag, undefined)).toBe(false);
    expect(matchesIfNoneMatch('W/"pv-w-different"', etag)).toBe(false);
  });
});
