import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type { AuthProvider } from "./auth-provider.interface.js";

const SCRYPT_VERSION = "v1";
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_KEY_LEN = 64;

function scryptAsync(
  password: string,
  salt: Buffer,
  keyLen: number,
  options: { N: number; r: number; p: number; maxmem?: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLen, options, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

@Injectable()
export class LocalScryptProvider implements AuthProvider {
  readonly id = "local" as const;
  readonly displayName = "Email & Password";
  readonly kind = "credentials" as const;
  readonly supportsJitProvisioning = false;

  isEnabled(): boolean {
    return true;
  }

  async hashPassword(plainPassword: string): Promise<string> {
    if (plainPassword.length < 8 || plainPassword.length > 128) {
      throw new Error("Password length must be between 8 and 128 characters.");
    }

    const salt = randomBytes(SCRYPT_SALT_BYTES);
    const derived = await scryptAsync(plainPassword, salt, SCRYPT_KEY_LEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
    });

    return `scrypt:${SCRYPT_VERSION}:${SCRYPT_N}:${SCRYPT_R}:${SCRYPT_P}:${salt.toString("base64")}:${derived.toString("base64")}`;
  }

  async verifyPassword(plainPassword: string, storedHash: string): Promise<boolean> {
    if (!plainPassword || plainPassword.length > 128 || !storedHash) {
      return false;
    }

    const parts = storedHash.split(":");
    if (parts.length !== 7 || parts[0] !== "scrypt" || parts[1] !== SCRYPT_VERSION) {
      return false;
    }

    const N = Number(parts[2]);
    const r = Number(parts[3]);
    const p = Number(parts[4]);
    if (
      !Number.isInteger(N) ||
      !Number.isInteger(r) ||
      !Number.isInteger(p) ||
      N <= 0 ||
      r <= 0 ||
      p <= 0
    ) {
      return false;
    }

    const salt = Buffer.from(parts[5], "base64");
    const expected = Buffer.from(parts[6], "base64");
    if (salt.length === 0 || expected.length === 0) {
      return false;
    }

    try {
      const derived = await scryptAsync(plainPassword, salt, expected.length, {
        N,
        r,
        p,
        maxmem: 64 * 1024 * 1024,
      });

      if (derived.length !== expected.length) {
        return false;
      }

      return timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }
}
