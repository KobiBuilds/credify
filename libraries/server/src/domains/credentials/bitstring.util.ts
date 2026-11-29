import { gunzipSync, gzipSync } from "node:zlib";

export const DEFAULT_BITSTRING_LENGTH = 131_072; // 16,384 bytes uncompressed per W3C Bitstring Status List v1.0
export const MAX_DECOMPRESSED_BITSTRING_BYTES = 1_048_576; // 1 MB gzip-bomb protection

export function createEmptyEncodedBitstring(bitLength = DEFAULT_BITSTRING_LENGTH): string {
  if (!Number.isInteger(bitLength) || bitLength <= 0 || bitLength % 8 !== 0) {
    throw new Error("Bitstring length must be a positive multiple of 8.");
  }
  const bytes = Buffer.alloc(bitLength / 8);
  return encodeBitstringBuffer(bytes);
}

export function encodeBitstringBuffer(bytes: Buffer): string {
  const compressed = gzipSync(bytes);
  return `u${compressed.toString("base64url")}`;
}

export function decodeBitstringToBuffer(encodedList: string): Buffer {
  if (typeof encodedList !== "string" || !encodedList.startsWith("u") || encodedList.length < 2) {
    throw new Error('Bitstring encodedList must use multibase base64url prefix "u".');
  }

  const compressed = Buffer.from(encodedList.slice(1), "base64url");
  const decompressed = gunzipSync(compressed, {
    maxOutputLength: MAX_DECOMPRESSED_BITSTRING_BYTES,
  });

  if (decompressed.length === 0) {
    throw new Error("Decoded bitstring buffer is empty.");
  }

  return decompressed;
}

export function getBitstringBit(encodedList: string, index: number): boolean {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Bitstring index ${index} must be a non-negative integer.`);
  }

  const bytes = decodeBitstringToBuffer(encodedList);
  const bitLength = bytes.length * 8;
  if (index >= bitLength) {
    throw new Error(`Bitstring index ${index} out of bounds (bitLength=${bitLength}).`);
  }

  const byteIndex = Math.floor(index / 8);
  const bitMask = 1 << (7 - (index % 8));
  return (bytes[byteIndex] & bitMask) !== 0;
}

export function setBitstringBit(
  encodedList: string,
  index: number,
  value: boolean,
  expectedBitLength?: number,
): string {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Bitstring index ${index} must be a non-negative integer.`);
  }

  const bytes = decodeBitstringToBuffer(encodedList);
  const bitLength = bytes.length * 8;
  if (expectedBitLength !== undefined && bitLength !== expectedBitLength) {
    throw new Error(
      `Decoded bitstring length (${bitLength}) does not match expected length (${expectedBitLength}).`,
    );
  }
  if (index >= bitLength) {
    throw new Error(`Bitstring index ${index} out of bounds (bitLength=${bitLength}).`);
  }

  const byteIndex = Math.floor(index / 8);
  const bitMask = 1 << (7 - (index % 8));
  if (value) {
    bytes[byteIndex] |= bitMask;
  } else {
    bytes[byteIndex] &= ~bitMask;
  }

  return encodeBitstringBuffer(bytes);
}
