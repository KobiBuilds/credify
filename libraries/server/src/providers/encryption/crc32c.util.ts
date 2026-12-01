/**
 * Pure TypeScript unsigned 32-bit CRC32C (Castagnoli) implementation for
 * fail-closed Google Cloud KMS integrity verification (F020 §4.1).
 * Zero native addon dependencies.
 */

const CRC32C_POLYNOMIAL = 0x82f63b78;

const CRC32C_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ CRC32C_POLYNOMIAL : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

export function computeCrc32c(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    const idx = (crc ^ data[i]!) & 0xff;
    crc = (crc >>> 8) ^ CRC32C_TABLE[idx]!;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
