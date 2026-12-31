import type { Response } from "express";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  LEARNER_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_MS,
} from "@credify/server";

export const ACCESS_TOKEN_COOKIE = "access_token";
export const REFRESH_TOKEN_COOKIE = "refresh_token";
export const SESSION_HINT_COOKIE = "credify_has_session";
export const OAUTH_TX_COOKIE = "oauth_tx";
export const LEARNER_SESSION_COOKIE = "credify_learner_session";

const OAUTH_TX_TTL_MS = 10 * 60 * 1000;

function isSecureCookieEnvironment(): boolean {
  const apiBase = process.env.API_BASE_URL ?? "";
  const frontendUrl = process.env.FRONTEND_URL ?? "";
  return apiBase.startsWith("https://") || frontendUrl.startsWith("https://");
}

export function setAuthCookies(
  res: Response,
  tokens: { accessToken: string; refreshToken: string },
): void {
  const secure = isSecureCookieEnvironment();

  res.cookie(ACCESS_TOKEN_COOKIE, tokens.accessToken, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: ACCESS_TOKEN_TTL_SECONDS * 1000,
  });

  res.cookie(REFRESH_TOKEN_COOKIE, tokens.refreshToken, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/api/auth",
    maxAge: REFRESH_TOKEN_TTL_MS,
  });

  res.cookie(SESSION_HINT_COOKIE, "1", {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: REFRESH_TOKEN_TTL_MS,
  });
}

export function clearAuthCookies(res: Response): void {
  const secure = isSecureCookieEnvironment();

  res.clearCookie(ACCESS_TOKEN_COOKIE, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
  });

  res.clearCookie(REFRESH_TOKEN_COOKIE, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/api/auth",
  });

  res.clearCookie(SESSION_HINT_COOKIE, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
  });
}

export function setOAuthTxCookie(res: Response, encryptedTx: string): void {
  res.cookie(OAUTH_TX_COOKIE, encryptedTx, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureCookieEnvironment(),
    path: "/api/auth",
    maxAge: OAUTH_TX_TTL_MS,
  });
}

export function clearOAuthTxCookie(res: Response): void {
  res.clearCookie(OAUTH_TX_COOKIE, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureCookieEnvironment(),
    path: "/api/auth",
  });
}

export function setLearnerSessionCookie(res: Response, token: string): void {
  res.cookie(LEARNER_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureCookieEnvironment(),
    path: "/",
    maxAge: LEARNER_TOKEN_TTL_SECONDS * 1000,
  });
}

export function clearLearnerSessionCookie(res: Response): void {
  res.clearCookie(LEARNER_SESSION_COOKIE, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureCookieEnvironment(),
    path: "/",
  });
}
