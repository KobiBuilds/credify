import { NextResponse, type NextRequest } from "next/server";
import {
  isPlatformHost,
  isTrustProxyEnabled,
  resolveTrustedRequestHost,
  type PlatformHostEnv,
} from "@credify/helpers";

const CUSTOM_DOMAIN_ALLOWED_EXACT = new Set([
  "/verify",
  "/favicon.ico",
  "/icon.svg",
  "/robots.txt",
]);
const CUSTOM_DOMAIN_ALLOWED_PREFIXES = ["/c/", "/p/", "/_next/"];

function isAllowedOnCustomDomain(pathname: string): boolean {
  if (CUSTOM_DOMAIN_ALLOWED_EXACT.has(pathname)) {
    return true;
  }
  return CUSTOM_DOMAIN_ALLOWED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function resolveApiOrigin(allowLocalFallback: boolean): string | null {
  const raw =
    process.env.API_BASE_URL?.trim() || (allowLocalFallback ? "http://localhost:4000/api" : "");
  if (!raw) {
    return null;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
  } catch {
    // Relative API URL (e.g. "/api") is already covered by 'self'.
  }
  return null;
}

export function buildContentSecurityPolicy(pathname: string, nonce: string): string {
  const isDev = process.env.NODE_ENV !== "production";
  const allowHttpDidWeb = process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";
  const allowDevHttpOrigins = isDev || allowHttpDidWeb;
  const apiOrigin = resolveApiOrigin(allowDevHttpOrigins);
  const turnstileSiteKey = process.env.TURNSTILE_SITE_KEY?.trim() ?? "";

  const isEmbeddableRoute =
    pathname === "/c" ||
    pathname.startsWith("/c/") ||
    pathname === "/lti/deep-link" ||
    pathname.startsWith("/lti/deep-link/");
  const isLtiDeepLinkRoute =
    pathname === "/lti/deep-link" || pathname.startsWith("/lti/deep-link/");
  const isTurnstileRoute =
    pathname === "/register" ||
    pathname === "/forgot-password" ||
    pathname === "/backpack" ||
    pathname.startsWith("/backpack/");
  const allowTurnstile = Boolean(turnstileSiteKey) && isTurnstileRoute;

  const scriptSources = [`'self'`, `'nonce-${nonce}'`];
  if (isDev) {
    scriptSources.push("'unsafe-eval'");
  }
  if (allowTurnstile) {
    scriptSources.push("https://challenges.cloudflare.com");
  }

  const imgSources = ["'self'", "data:", "blob:", "https:"];
  if (apiOrigin && apiOrigin.startsWith("http://")) {
    imgSources.push(apiOrigin);
  }

  const connectSources = ["'self'"];
  if (apiOrigin) {
    connectSources.push(apiOrigin);
  }
  if (allowTurnstile) {
    connectSources.push("https://challenges.cloudflare.com");
  }
  if (isDev) {
    connectSources.push("ws:", "wss:");
  }

  const frameSrc = allowTurnstile ? "https://challenges.cloudflare.com" : "'none'";

  const frameAncestors = isEmbeddableRoute
    ? allowDevHttpOrigins
      ? "https: http://localhost:* http://127.0.0.1:*"
      : "https:"
    : "'none'";

  const formAction = isLtiDeepLinkRoute
    ? allowDevHttpOrigins
      ? "'self' https: http://localhost:* http://127.0.0.1:*"
      : "'self' https:"
    : "'self'";

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSources.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imgSources.join(" ")}`,
    "font-src 'self' data:",
    `connect-src ${connectSources.join(" ")}`,
    `frame-src ${frameSrc}`,
    "object-src 'none'",
    "base-uri 'self'",
    `frame-ancestors ${frameAncestors}`,
    `form-action ${formAction}`,
  ];

  const frontendIsHttps =
    process.env.FRONTEND_URL?.trim().toLowerCase().startsWith("https://") ?? false;
  if (frontendIsHttps && !allowHttpDidWeb) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}

function isHttpsRequest(request: NextRequest, trustProxyEnabled: boolean): boolean {
  if (request.nextUrl.protocol === "https:") {
    return true;
  }
  if (!trustProxyEnabled) {
    return false;
  }
  const forwardedProto = request.headers.get("x-forwarded-proto");
  if (!forwardedProto) {
    return false;
  }
  const segments = forwardedProto
    .split(",")
    .map((segment) => segment.trim().toLowerCase())
    .filter(Boolean);
  return segments[segments.length - 1] === "https";
}

function applyResponseSecurityHeaders(
  response: NextResponse,
  csp: string,
  hstsHeader: string | null,
): NextResponse {
  response.headers.set("Content-Security-Policy", csp);
  if (hstsHeader) {
    response.headers.set("Strict-Transport-Security", hstsHeader);
  }
  return response;
}

/**
 * Next.js 16 Host-Aware Security Proxy (F011 §4.4, SEC-H5, SEC-H6, SEC-M10).
 * - Strips any external `x-credify-portal-host` / `x-credify-portal-secret` headers.
 * - Gates `x-forwarded-host` trust strictly on `TRUST_PROXY` and custom-domain `Host` precedence.
 * - Enforces per-request nonce CSP (forwarding `x-nonce` & `content-security-policy` to RSC)
 *   and scoped HTTPS HSTS (`includeSubDomains` on platform hosts only).
 * - On custom CNAME domains, applies a strict allowlist:
 *   `/` -> rewrites to `/portal-home`
 *   `/c/*`, `/verify`, `/p/*`, `/_next/*`, `/favicon.ico`, `/icon.svg`, `/robots.txt` -> allowed
 *   All other paths (`/login`, `/register`, `/onboarding`, dashboard routes) -> HTTP 404.
 */
export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  if (pathname === "/api/health") {
    return NextResponse.next();
  }

  const platformEnv: PlatformHostEnv = {
    mainUrl: process.env.MAIN_URL,
    frontendUrl: process.env.FRONTEND_URL,
    apiBaseUrl: process.env.API_BASE_URL,
    internalApiUrl: process.env.INTERNAL_API_URL,
    allowHttpDidWeb: process.env.ALLOW_HTTP_DID_WEB,
    nodeEnv: process.env.NODE_ENV,
  };

  const trustProxyEnabled = isTrustProxyEnabled(process.env.TRUST_PROXY);
  const rawHostHeader = request.headers.get("host")?.trim() ?? "";
  const normalizedHost = resolveTrustedRequestHost(request.headers, {
    ...platformEnv,
    trustProxy: process.env.TRUST_PROXY,
  });

  const nonce = generateCspNonce();
  const csp = buildContentSecurityPolicy(pathname, nonce);

  if (rawHostHeader && !normalizedHost) {
    return applyResponseSecurityHeaders(new NextResponse(null, { status: 404 }), csp, null);
  }

  const isPlatform = !normalizedHost || isPlatformHost(normalizedHost, platformEnv);

  const cleanedHeaders = new Headers(request.headers);
  cleanedHeaders.delete("x-credify-portal-host");
  cleanedHeaders.delete("x-credify-portal-secret");
  if (trustProxyEnabled && normalizedHost) {
    cleanedHeaders.set("x-forwarded-host", normalizedHost);
  } else {
    cleanedHeaders.delete("x-forwarded-host");
  }
  cleanedHeaders.set("x-nonce", nonce);
  cleanedHeaders.set("content-security-policy", csp);

  const shouldEmitHsts =
    process.env.NODE_ENV === "production" &&
    process.env.ALLOW_HTTP_DID_WEB?.trim() !== "true" &&
    isHttpsRequest(request, trustProxyEnabled);
  const hstsHeader = shouldEmitHsts
    ? isPlatform
      ? "max-age=31536000; includeSubDomains"
      : "max-age=31536000"
    : null;

  if (isPlatform) {
    return applyResponseSecurityHeaders(
      NextResponse.next({
        request: {
          headers: cleanedHeaders,
        },
      }),
      csp,
      hstsHeader,
    );
  }

  if (pathname === "/") {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = "/portal-home";
    return applyResponseSecurityHeaders(
      NextResponse.rewrite(rewriteUrl, {
        request: {
          headers: cleanedHeaders,
        },
      }),
      csp,
      hstsHeader,
    );
  }

  if (isAllowedOnCustomDomain(pathname)) {
    return applyResponseSecurityHeaders(
      NextResponse.next({
        request: {
          headers: cleanedHeaders,
        },
      }),
      csp,
      hstsHeader,
    );
  }

  return applyResponseSecurityHeaders(new NextResponse(null, { status: 404 }), csp, hstsHeader);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
