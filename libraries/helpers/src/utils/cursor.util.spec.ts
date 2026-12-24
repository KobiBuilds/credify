import { describe, expect, it } from "vitest";
import { CREDIFY_API_VERSION, SUPPORTED_CREDIFY_API_VERSIONS } from "../contracts/b2b.contracts.js";
import { generatePrefixedId } from "./prefixed-id.util.js";
import {
  InvalidCursorError,
  buildNextPageLinkHeader,
  decodeKeysetCursor,
  decodeRowIndexCursor,
  encodeKeysetCursor,
  encodeRowIndexCursor,
} from "./cursor.util.js";

describe("F033 Keyset & Row-Index Cursor Codec and API Version 2027-01-01", () => {
  it("pins CREDIFY_API_VERSION to 2027-01-01 and drops 2026-11-01 (AC-1)", () => {
    expect(CREDIFY_API_VERSION).toBe("2027-01-01");
    expect(SUPPORTED_CREDIFY_API_VERSIONS).toEqual(["2027-01-01"]);
    expect(SUPPORTED_CREDIFY_API_VERSIONS.includes("2026-11-01")).toBe(false);
  });

  it("round-trips descending entity cursors and rejects wrong prefix, oversize, or malformed inputs (AC-2)", () => {
    const id = generatePrefixedId("crd");
    const createdAt = new Date("2026-12-23T18:30:00.123Z");
    const encoded = encodeKeysetCursor(createdAt, id);

    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = decodeKeysetCursor(encoded, "crd");
    expect(decoded.id).toBe(id);
    expect(decoded.createdAt.toISOString()).toBe("2026-12-23T18:30:00.123Z");

    // Wrong prefix rejected
    expect(() => decodeKeysetCursor(encoded, "ach")).toThrow(InvalidCursorError);

    // Oversize & whitespace-padded rejected
    expect(() => decodeKeysetCursor("a".repeat(257), "crd")).toThrow(InvalidCursorError);
    expect(() => decodeKeysetCursor(` ${encoded} `, "crd")).toThrow(InvalidCursorError);
    expect(() => decodeKeysetCursor(`${" ".repeat(300)}${encoded}`, "crd")).toThrow(
      InvalidCursorError,
    );

    // Non-base64url / padding rejected
    expect(() => decodeKeysetCursor(`${encoded}=`, "crd")).toThrow(InvalidCursorError);

    // Wrong version rejected
    const badVersion = Buffer.from(
      JSON.stringify({ v: 2, t: createdAt.toISOString(), id }),
      "utf8",
    ).toString("base64url");
    expect(() => decodeKeysetCursor(badVersion, "crd")).toThrow(InvalidCursorError);

    // Invalid timestamp rejected
    const badTimestamp = Buffer.from(
      JSON.stringify({ v: 1, t: "not-a-date", id }),
      "utf8",
    ).toString("base64url");
    expect(() => decodeKeysetCursor(badTimestamp, "crd")).toThrow(InvalidCursorError);
  });

  it("round-trips ascending roster row-index cursors including r === 0 and rejects negatives/floats (AC-2)", () => {
    const zeroCursor = encodeRowIndexCursor(0);
    expect(decodeRowIndexCursor(zeroCursor)).toEqual({ rowIndex: 0 });

    const c49 = encodeRowIndexCursor(49);
    expect(decodeRowIndexCursor(c49)).toEqual({ rowIndex: 49 });

    expect(() => encodeRowIndexCursor(-1)).toThrow(InvalidCursorError);
    expect(() => encodeRowIndexCursor(1.5)).toThrow(InvalidCursorError);

    const negRaw = Buffer.from(JSON.stringify({ v: 1, r: -1 }), "utf8").toString("base64url");
    expect(() => decodeRowIndexCursor(negRaw)).toThrow(InvalidCursorError);
  });

  it("builds RFC 8288 Link header from API_BASE_URL origin without duplicating /api and preserves validated filters (AC-2)", () => {
    const header = buildNextPageLinkHeader(
      "https://api.example.edu/api",
      "/credentials",
      { status: "ACTIVE", limit: 25, cursor: "old_cursor", q: undefined },
      "next_tok_123",
    );
    expect(header).toBe(
      '<https://api.example.edu/api/v1/credentials?status=ACTIVE&limit=25&cursor=next_tok_123>; rel="next"',
    );
  });
});
