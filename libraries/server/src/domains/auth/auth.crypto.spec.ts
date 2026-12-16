import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  computePkceChallenge,
  decryptOAuthTx,
  encryptOAuthTx,
  hashOpaqueToken,
  sanitizeReturnTo,
} from "./auth.crypto.js";

describe("auth.crypto", () => {
  const signingKey = randomBytes(32).toString("hex");
  const wrongKey = randomBytes(32).toString("hex");

  it("encrypts and decrypts oauth_tx cookies with AES-256-GCM and rejects tampering", () => {
    const payload = {
      provider: "generic-oidc",
      state: "state-abc",
      codeVerifier: "verifier-123",
      nonce: "nonce-456",
      inviteToken: "invite-789",
      returnTo: "/dashboard",
    };

    const encrypted = encryptOAuthTx(payload, signingKey);
    const decrypted = decryptOAuthTx(encrypted, signingKey);

    expect(decrypted).toMatchObject(payload);
    expect(typeof decrypted.exp).toBe("number");
    expect(decrypted.exp!).toBeGreaterThan(Date.now());

    // Tamper with ciphertext
    const tampered = `${encrypted.slice(0, -4)}AAAA`;
    expect(() => decryptOAuthTx(tampered, signingKey)).toThrow();
    expect(() => decryptOAuthTx(encrypted, wrongKey)).toThrow();

    // Expired payload must be rejected even with valid key and ciphertext
    const expired = encryptOAuthTx({ ...payload, exp: Date.now() - 1_000 }, signingKey);
    expect(() => decryptOAuthTx(expired, signingKey)).toThrow(/expired/i);
  });

  it("sanitizes returnTo paths against open redirects including ASCII control characters (SEC-H4)", () => {
    expect(sanitizeReturnTo("/dashboard?tab=orgs")).toBe("/dashboard?tab=orgs");
    expect(sanitizeReturnTo("https://evil.example.com")).toBe("/");
    expect(sanitizeReturnTo("//evil.example.com/phish")).toBe("/");
    expect(sanitizeReturnTo("/\\evil.example.com")).toBe("/");
    expect(sanitizeReturnTo("/\t/evil.example.com")).toBe("/");
    expect(sanitizeReturnTo("/\n/evil.example.com")).toBe("/");
    expect(sanitizeReturnTo("/\r/evil.example.com")).toBe("/");
    expect(sanitizeReturnTo("\t//evil.example.com")).toBe("/");
    expect(sanitizeReturnTo("/\u0000/evil.example.com")).toBe("/");
    expect(sanitizeReturnTo("java\tscript:alert(1)")).toBe("/");
    expect(sanitizeReturnTo("")).toBe("/");
    expect(sanitizeReturnTo(undefined)).toBe("/");
  });

  it("produces deterministic SHA-256 hashes and S256 PKCE challenges", () => {
    expect(hashOpaqueToken("raw-token")).toHaveLength(64);
    expect(hashOpaqueToken("raw-token")).toBe(hashOpaqueToken("raw-token"));
    expect(computePkceChallenge("verifier-123")).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});
