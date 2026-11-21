import { randomUUID } from "node:crypto";
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { SignJWT, jwtVerify } from "jose";

export interface AccessTokenPayload {
  sub: string;
  email: string;
  jti: string;
  type: "access";
}

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

@Injectable()
export class JwtTokenService {
  private getSecretBytes(): Uint8Array {
    const secret = process.env.JWT_SECRET?.trim();
    if (!secret) {
      throw new Error("JWT_SECRET is required for signing and verifying JWTs.");
    }
    return new TextEncoder().encode(secret);
  }

  async signAccessToken(user: { id: string; email: string }): Promise<string> {
    const secret = this.getSecretBytes();
    const jti = randomUUID();

    return new SignJWT({
      email: user.email,
      type: "access",
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(user.id)
      .setJti(jti)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(secret);
  }

  async verifyAccessToken(token: string): Promise<AccessTokenPayload> {
    const secret = this.getSecretBytes();

    try {
      const { payload } = await jwtVerify(token, secret, {
        algorithms: ["HS256"],
      });

      if (
        payload.type !== "access" ||
        typeof payload.sub !== "string" ||
        typeof payload.email !== "string" ||
        typeof payload.jti !== "string"
      ) {
        throw new UnauthorizedException("Invalid access token claims.");
      }

      return {
        sub: payload.sub,
        email: payload.email,
        jti: payload.jti,
        type: "access",
      };
    } catch (err) {
      if (err instanceof UnauthorizedException) {
        throw err;
      }
      throw new UnauthorizedException("Invalid or expired access token.");
    }
  }
}
