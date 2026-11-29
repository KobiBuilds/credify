import { hkdfSync } from "node:crypto";
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { SignJWT, jwtVerify } from "jose";

export const LEARNER_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const LEARNER_JWT_AUDIENCE = "credify-learner";
const LEARNER_JWT_ISSUER = "credify";

export interface LearnerTokenPayload {
  sub: string;
  email: string;
  type: "learner";
}

@Injectable()
export class LearnerJwtService {
  /**
   * Derives a dedicated 32-byte HS256 signing key via HKDF-SHA256 so learner tokens
   * are cryptographically isolated from issuer User JWTs (F012 §4.3, AC-5).
   */
  private getDerivedKey(): Uint8Array {
    const rawSecret = process.env.JWT_SECRET?.trim();
    if (!rawSecret || rawSecret.length < 32) {
      throw new Error("JWT_SECRET must be configured with at least 32 characters.");
    }
    const derived = hkdfSync("sha256", rawSecret, "credify-learner-jwt", "hs256", 32);
    return new Uint8Array(derived);
  }

  async signLearnerToken(profile: { id: string; email: string }): Promise<string> {
    return new SignJWT({
      email: profile.email,
      type: "learner",
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject(profile.id)
      .setIssuer(LEARNER_JWT_ISSUER)
      .setAudience(LEARNER_JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${LEARNER_TOKEN_TTL_SECONDS}s`)
      .sign(this.getDerivedKey());
  }

  async verifyLearnerToken(token: string): Promise<LearnerTokenPayload> {
    try {
      const { payload } = await jwtVerify(token, this.getDerivedKey(), {
        issuer: LEARNER_JWT_ISSUER,
        audience: LEARNER_JWT_AUDIENCE,
        algorithms: ["HS256"],
      });

      if (
        typeof payload.sub !== "string" ||
        typeof payload.email !== "string" ||
        payload.type !== "learner"
      ) {
        throw new UnauthorizedException("Invalid learner session token.");
      }

      return {
        sub: payload.sub,
        email: payload.email,
        type: "learner",
      };
    } catch {
      throw new UnauthorizedException("Invalid or expired learner session token.");
    }
  }
}
