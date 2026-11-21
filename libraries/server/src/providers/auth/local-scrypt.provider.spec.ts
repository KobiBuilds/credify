import { describe, expect, it } from "vitest";
import { LocalScryptProvider } from "./local-scrypt.provider.js";

describe("LocalScryptProvider", () => {
  const provider = new LocalScryptProvider();

  it("hashes passwords with scrypt:v1:16384:8:1 format and verifies with timing-safe equality", async () => {
    const hash = await provider.hashPassword("CorrectHorseBatteryStaple!");

    expect(hash.startsWith("scrypt:v1:16384:8:1:")).toBe(true);
    expect(hash.split(":").length).toBe(7);

    await expect(provider.verifyPassword("CorrectHorseBatteryStaple!", hash)).resolves.toBe(true);
    await expect(provider.verifyPassword("WrongPassword123!", hash)).resolves.toBe(false);
  });

  it("uses unique random salts per hash", async () => {
    const hashA = await provider.hashPassword("SamePassword123");
    const hashB = await provider.hashPassword("SamePassword123");

    expect(hashA).not.toBe(hashB);
    await expect(provider.verifyPassword("SamePassword123", hashA)).resolves.toBe(true);
    await expect(provider.verifyPassword("SamePassword123", hashB)).resolves.toBe(true);
  });

  it("rejects malformed hashes and enforces password length bounds", async () => {
    await expect(provider.hashPassword("short")).rejects.toThrow(/between 8 and 128/);
    await expect(provider.hashPassword("a".repeat(129))).rejects.toThrow(/between 8 and 128/);
    await expect(provider.verifyPassword("ValidPassword123", "bcrypt:$2b$10$abc")).resolves.toBe(
      false,
    );
    await expect(provider.verifyPassword("ValidPassword123", "scrypt:v1:bad:8:1:a:b")).resolves.toBe(
      false,
    );
  });
});
