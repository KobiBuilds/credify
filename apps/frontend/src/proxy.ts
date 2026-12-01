import { NextResponse, type NextRequest } from "next/server";
import { isPlatformHost, normalizePortalHost } from "@credify/helpers";

const CUSTOM_DOMAIN_ALLOWED_EXACT = new Set(["/verify", "/favicon.ico", "/robots.txt"]);
const CUSTOM_DOMAIN_ALLOWED_PREFIXES = ["/c/", "/p/", "/_next/"];

function isAllowedOnCustomDomain(pathname: string): boolean {
  if (CUSTOM_DOMAIN_ALLOWED_EXACT.has(pathname)) {
    return true;
  }
  return CUSTOM_DOMAIN_ALLOWED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Next.js 16 Host-Aware Proxy (F011 §4.4, AC-3).
 * - Strips any external `x-credify-portal-host` header to preserve the backend trust boundary.
 * - On platform hosts, passes through normally.
 * - On custom CNAME domains, applies a strict allowlist:
 *   `/` -> rewrites to `/portal-home`
 *   `/c/*`, `/verify`, `/p/*`, `/_next/*`, `/favicon.ico`, `/robots.txt` -> allowed
 *   All other paths (`/login`, `/register`, `/onboarding`, dashboard routes) -> HTTP 404.
 */
export function proxy(request: NextRequest): NextResponse {
  if (request.nextUrl.pathname === "/api/health") {
    return NextResponse.next();
  }

  const cleanedHeaders = new Headers(request.headers);
  cleanedHeaders.delete("x-credify-portal-host");

  const rawHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const normalizedHost = normalizePortalHost(rawHost);

  const isPlatform =
    !normalizedHost ||
    isPlatformHost(normalizedHost, {
      mainUrl: process.env.MAIN_URL,
      frontendUrl: process.env.FRONTEND_URL,
      apiBaseUrl: process.env.API_BASE_URL,
      internalApiUrl: process.env.INTERNAL_API_URL,
      allowHttpDidWeb: process.env.ALLOW_HTTP_DID_WEB,
      nodeEnv: process.env.NODE_ENV,
    });

  if (isPlatform) {
    return NextResponse.next({
      request: {
        headers: cleanedHeaders,
      },
    });
  }

  const { pathname } = request.nextUrl;

  if (pathname === "/") {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = "/portal-home";
    return NextResponse.rewrite(rewriteUrl, {
      request: {
        headers: cleanedHeaders,
      },
    });
  }

  if (isAllowedOnCustomDomain(pathname)) {
    return NextResponse.next({
      request: {
        headers: cleanedHeaders,
      },
    });
  }

  return new NextResponse(null, { status: 404 });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
