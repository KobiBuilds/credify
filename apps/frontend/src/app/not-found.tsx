import type { CSSProperties } from "react";
import { headers } from "next/headers";
import Link from "next/link";
import { Award, Briefcase, Home, LogIn, ShieldCheck } from "lucide-react";
import {
  BRAND_HEX_COLOR_REGEX,
  getContrastingTextColor,
  isPlatformHost,
  type PlatformHostEnv,
} from "@credify/helpers";
import { sanitizeExternalUrl } from "../lib/navigation";
import {
  computeBrandHoverHex,
  fetchPortalHostContext,
  resolveTrustedRequestHost,
} from "../lib/portal-ssr";

export default async function NotFoundPage() {
  const hdrs = await headers();
  const requestHost = resolveTrustedRequestHost(hdrs);
  const platformEnv: PlatformHostEnv = {
    mainUrl: process.env.MAIN_URL,
    frontendUrl: process.env.FRONTEND_URL,
    apiBaseUrl: process.env.API_BASE_URL,
    internalApiUrl: process.env.INTERNAL_API_URL,
    allowHttpDidWeb: process.env.ALLOW_HTTP_DID_WEB,
    nodeEnv: process.env.NODE_ENV,
  };

  const isPlatform = !requestHost || isPlatformHost(requestHost, platformEnv);

  if (!isPlatform) {
    const hostResult = await fetchPortalHostContext(requestHost);
    if (hostResult.status === "ok" && hostResult.data.isCustomDomain && hostResult.data.issuer) {
      const { issuer } = hostResult.data;
      const safeLogoUrl = sanitizeExternalUrl(issuer.logoUrl, {
        allowRelativePaths: ["/api/public/", "/api/storage/public/"],
      });
      const brandColor =
        issuer.brandPrimaryColor && BRAND_HEX_COLOR_REGEX.test(issuer.brandPrimaryColor)
          ? issuer.brandPrimaryColor
          : null;
      const brandHoverColor = computeBrandHoverHex(brandColor);
      const themeOverrideStyle: CSSProperties | undefined = brandColor
        ? ({
            "--credify-brand": brandColor,
            "--credify-brand-fg": getContrastingTextColor(brandColor),
            ...(brandHoverColor ? { "--credify-brand-hover": brandHoverColor } : {}),
          } as CSSProperties)
        : undefined;

      return (
        <main
          className="flex min-h-screen flex-col items-center justify-center bg-bg px-4 py-16 text-fg"
          style={themeOverrideStyle}
        >
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-sm">
            {safeLogoUrl ? (
              <img
                src={safeLogoUrl}
                alt={issuer.name}
                className="mx-auto h-10 max-w-[180px] object-contain"
              />
            ) : (
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-brand/10 text-brand">
                <ShieldCheck className="h-6 w-6" aria-hidden="true" />
              </div>
            )}

            <p className="mt-5 font-mono text-xs font-semibold uppercase tracking-widest text-brand">
              404 · Not Found
            </p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight text-fg">Page not found</h1>
            <p className="mt-2 text-sm text-muted">
              The credential or public profile you requested on {issuer.name} does not exist or is
              no longer available.
            </p>

            <div className="mt-6 flex flex-col gap-2.5">
              <Link
                href="/verify"
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-medium text-brand-fg transition-colors hover:bg-brand-hover"
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Verify a Credential
              </Link>
              <Link
                href="/"
                className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border bg-surface-elevated px-4 text-sm font-medium text-fg transition-colors hover:border-brand hover:text-brand"
              >
                <Home className="h-4 w-4" aria-hidden="true" />
                Portal Home
              </Link>
            </div>
          </div>
        </main>
      );
    }

    // Fail closed for unrecognized or unavailable custom domains (zero platform chrome or links)
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-bg px-4 py-16 text-fg">
        <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-sm">
          <p className="font-mono text-xs font-semibold uppercase tracking-widest text-muted">
            404 · Not Found
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-fg">Page not found</h1>
          <p className="mt-2 text-sm text-muted">The requested resource could not be found.</p>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-bg px-4 py-16 text-fg">
      <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-sm">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-brand text-white">
          <Award className="h-6 w-6" aria-hidden="true" />
        </div>

        <p className="mt-5 font-mono text-xs font-semibold uppercase tracking-widest text-brand">
          404 · Not Found
        </p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-fg">Page not found</h1>
        <p className="mt-2 text-sm text-muted">
          The page, credential, or public profile you requested does not exist or is no longer
          available.
        </p>

        <div className="mt-6 flex flex-col gap-2.5">
          <Link
            href="/verify"
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-brand px-4 text-sm font-medium text-white transition-colors hover:bg-brand-hover"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Verify a Credential
          </Link>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Link
              href="/backpack"
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border bg-surface-elevated px-4 text-sm font-medium text-fg transition-colors hover:border-brand hover:text-brand"
            >
              <Briefcase className="h-4 w-4" aria-hidden="true" />
              Learner Backpack
            </Link>
            <Link
              href="/login"
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border bg-surface-elevated px-4 text-sm font-medium text-fg transition-colors hover:border-brand hover:text-brand"
            >
              <LogIn className="h-4 w-4" aria-hidden="true" />
              Issuer Sign In
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
