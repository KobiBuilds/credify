import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { encodeKeysetCursor, encodeRowIndexCursor, generatePrefixedId } from "@credify/helpers";
import {
  buildDescendingKeysetWhere,
  finalizeKeysetPage,
  finalizeKeysetPageAsync,
  normalizeCursorLimit,
  parseKeysetCursorOrThrow,
  parseRowIndexCursorOrThrow,
} from "./cursor-pagination.util.js";

describe("cursor-pagination.util (F033)", () => {
  it("normalizes limits within [1, 100] with configurable defaults", () => {
    expect(normalizeCursorLimit(undefined)).toBe(25);
    expect(normalizeCursorLimit(undefined, 50)).toBe(50);
    expect(normalizeCursorLimit(Number.NaN, 20)).toBe(20);
    expect(normalizeCursorLimit(0)).toBe(1);
    expect(normalizeCursorLimit(-10)).toBe(1);
    expect(normalizeCursorLimit(150)).toBe(100);
    expect(normalizeCursorLimit(12.9)).toBe(12);
  });

  it("parses valid keyset cursors and throws 400 INVALID_CURSOR on malformed, oversized, or wrong-prefix cursors", () => {
    expect(parseKeysetCursorOrThrow(undefined, "crd")).toBeUndefined();

    const id = generatePrefixedId("crd");
    const ts = new Date("2027-01-01T12:00:00.000Z");
    const valid = encodeKeysetCursor(ts, id);
    const decoded = parseKeysetCursorOrThrow(valid, "crd");
    expect(decoded).toEqual({
      createdAt: ts,
      createdAtIso: ts.toISOString(),
      id,
    });

    const assertInvalid = (fn: () => unknown) => {
      try {
        fn();
        expect.unreachable("Expected BadRequestException");
      } catch (err) {
        expect(err).toBeInstanceOf(BadRequestException);
        expect((err as BadRequestException).getResponse()).toMatchObject({
          code: "INVALID_CURSOR",
        });
      }
    };

    assertInvalid(() => parseKeysetCursorOrThrow(valid, "ach"));
    assertInvalid(() => parseKeysetCursorOrThrow("not-valid-json!", "crd"));
    assertInvalid(() => parseKeysetCursorOrThrow("a".repeat(257), "crd"));
  });

  it("parses row index cursors including r === 0 and rejects invalid values with 400 INVALID_CURSOR", () => {
    expect(parseRowIndexCursorOrThrow(undefined)).toBeUndefined();
    expect(parseRowIndexCursorOrThrow(encodeRowIndexCursor(0))).toEqual({ rowIndex: 0 });
    expect(parseRowIndexCursorOrThrow(encodeRowIndexCursor(49))).toEqual({ rowIndex: 49 });

    const negative = Buffer.from(JSON.stringify({ v: 1, r: -1 }), "utf8").toString("base64url");
    try {
      parseRowIndexCursorOrThrow(negative);
      expect.unreachable("Expected BadRequestException");
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: "INVALID_CURSOR",
      });
    }
  });

  it("builds descending (createdAt DESC, id DESC) keyset where clauses", () => {
    const id = generatePrefixedId("crd");
    const createdAt = new Date("2027-01-02T00:00:00.000Z");
    expect(
      buildDescendingKeysetWhere({ createdAt, createdAtIso: createdAt.toISOString(), id }),
    ).toEqual({
      OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }],
    });
  });

  it("finalizes fetch-(limit+1) pages synchronously and asynchronously with nextCursor and hasMore", async () => {
    const rows = [
      {
        id: generatePrefixedId("crd"),
        createdAt: new Date("2027-01-03T00:00:00.000Z"),
        label: "a",
      },
      {
        id: generatePrefixedId("crd"),
        createdAt: new Date("2027-01-02T00:00:00.000Z"),
        label: "b",
      },
      {
        id: generatePrefixedId("crd"),
        createdAt: new Date("2027-01-01T00:00:00.000Z"),
        label: "c",
      },
    ];

    const page1 = finalizeKeysetPage(rows, 2, (row) => row.label);
    expect(page1.data).toEqual(["a", "b"]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBe(encodeKeysetCursor(rows[1]!.createdAt, rows[1]!.id));

    const lastPage = finalizeKeysetPage(rows.slice(0, 2), 2, (row) => row.label);
    expect(lastPage.data).toEqual(["a", "b"]);
    expect(lastPage.hasMore).toBe(false);
    expect(lastPage.nextCursor).toBeNull();

    const asyncPage = await finalizeKeysetPageAsync(rows, 2, async (items) =>
      items.map((row) => row.id),
    );
    expect(asyncPage.data).toEqual([rows[0]!.id, rows[1]!.id]);
    expect(asyncPage.hasMore).toBe(true);
    expect(asyncPage.nextCursor).toBe(encodeKeysetCursor(rows[1]!.createdAt, rows[1]!.id));
  });
});
