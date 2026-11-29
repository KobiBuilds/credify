import { describe, expect, it } from "vitest";
import {
  DEFAULT_BITSTRING_LENGTH,
  createEmptyEncodedBitstring,
  decodeBitstringToBuffer,
  getBitstringBit,
  setBitstringBit,
} from "./bitstring.util.js";

describe("W3C Bitstring Status List v1.0 Utility (F006)", () => {
  it("initializes 131,072-bit (16 KB) all-zero bitstring encoded with multibase 'u'", () => {
    const encoded = createEmptyEncodedBitstring();
    expect(encoded.startsWith("u")).toBe(true);
    const decoded = decodeBitstringToBuffer(encoded);
    expect(decoded.length).toBe(DEFAULT_BITSTRING_LENGTH / 8);
    expect(getBitstringBit(encoded, 0)).toBe(false);
    expect(getBitstringBit(encoded, DEFAULT_BITSTRING_LENGTH - 1)).toBe(false);
  });

  it("sets and reads MSB-first bit indices accurately without corrupting neighboring bits", () => {
    let list = createEmptyEncodedBitstring();
    list = setBitstringBit(list, 0, true, DEFAULT_BITSTRING_LENGTH);
    list = setBitstringBit(list, 7, true, DEFAULT_BITSTRING_LENGTH);
    list = setBitstringBit(list, 42, true, DEFAULT_BITSTRING_LENGTH);
    list = setBitstringBit(list, 131_071, true, DEFAULT_BITSTRING_LENGTH);

    expect(getBitstringBit(list, 0)).toBe(true);
    expect(getBitstringBit(list, 1)).toBe(false);
    expect(getBitstringBit(list, 6)).toBe(false);
    expect(getBitstringBit(list, 7)).toBe(true);
    expect(getBitstringBit(list, 42)).toBe(true);
    expect(getBitstringBit(list, 43)).toBe(false);
    expect(getBitstringBit(list, 131_071)).toBe(true);

    // Byte 0 should be 0b10000001 = 0x81 (MSB-first bits 0 and 7)
    const raw = decodeBitstringToBuffer(list);
    expect(raw[0]).toBe(0x81);
  });

  it("rejects out-of-bounds indices and invalid multibase prefixes", () => {
    const encoded = createEmptyEncodedBitstring();
    expect(() => getBitstringBit(encoded, -1)).toThrow();
    expect(() => getBitstringBit(encoded, DEFAULT_BITSTRING_LENGTH)).toThrow(/out of bounds/i);
    expect(() => getBitstringBit("z12345", 0)).toThrow(/prefix "u"/i);
  });
});
