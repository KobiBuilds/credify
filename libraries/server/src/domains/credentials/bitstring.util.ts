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

export const VALID_BITSTRING_STATUS_SIZES = new Set([1, 2, 4, 8]);

export function getBitstringBit(encodedList: string, index: number): boolean {
  return getBitstringStatusValue(encodedList, index, 1) !== 0;
}

/**
 * Reads an unsigned `statusSize`-bit integer directly from a decoded W3C Bitstring Status List v1.0
 * byte buffer using MSB-first bit ordering (bit 7 down to bit 0 per byte) per W3C §3.1.
 */
export function getBitstringStatusValueFromBuffer(
  bytes: Uint8Array,
  statusIndex: number,
  statusSize = 1,
): number {
  if (!Number.isInteger(statusIndex) || statusIndex < 0) {
    throw new Error(`Bitstring index ${statusIndex} must be a non-negative integer.`);
  }
  if (!Number.isInteger(statusSize) || !VALID_BITSTRING_STATUS_SIZES.has(statusSize)) {
    throw new Error(`Bitstring statusSize ${statusSize} must be one of 1, 2, 4, or 8.`);
  }

  const bitLength = bytes.length * 8;
  const startBit = statusIndex * statusSize;
  if (startBit + statusSize > bitLength) {
    throw new Error(
      `Bitstring index ${statusIndex} (statusSize=${statusSize}) out of bounds (bitLength=${bitLength}).`,
    );
  }

  let value = 0;
  for (let i = 0; i < statusSize; i += 1) {
    const bitPos = startBit + i;
    const byteIndex = Math.floor(bitPos / 8);
    const bitInByte = 7 - (bitPos % 8);
    const bit = (bytes[byteIndex] >> bitInByte) & 1;
    value = (value << 1) | bit;
  }

  return value;
}

/**
 * Reads an unsigned `statusSize`-bit integer from a W3C Bitstring Status List v1.0 `encodedList`
 * using MSB-first bit ordering (bit 7 down to bit 0 per byte) per W3C Bitstring Status List v1.0 §3.1.
 */
export function getBitstringStatusValue(
  encodedList: string,
  statusIndex: number,
  statusSize = 1,
): number {
  if (!Number.isInteger(statusIndex) || statusIndex < 0) {
    throw new Error(`Bitstring index ${statusIndex} must be a non-negative integer.`);
  }
  if (!Number.isInteger(statusSize) || !VALID_BITSTRING_STATUS_SIZES.has(statusSize)) {
    throw new Error(`Bitstring statusSize ${statusSize} must be one of 1, 2, 4, or 8.`);
  }

  const bytes = decodeBitstringToBuffer(encodedList);
  return getBitstringStatusValueFromBuffer(bytes, statusIndex, statusSize);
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
