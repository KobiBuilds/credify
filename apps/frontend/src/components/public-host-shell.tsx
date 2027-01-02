import type { CSSProperties, ReactNode } from "react";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Award, ShieldCheck } from "lucide-react";
import { BRAND_HEX_COLOR_REGEX, getContrastingTextColor } from "@credify/helpers";
import { sanitizeExternalUrl } from "../lib/navigation";
import {
  computeBrandHoverHex,
  fetchPortalHostContext,
  resolveTrustedRequestHost,
} from "../lib/portal-ssr";
import { ThemeToggle } from "./theme-toggle";

export async function PublicHostShell({
  children,
  showStaticFooter,
}: {
  children: ReactNode;
  showStaticFooter: boolean;
}) {
  const hdrs = await headers();
  const requestHost = resolveTrustedRequestHost(hdrs);
  const hostResult = await fetchPortalHostContext(requestHost);

  // Fail closed for unrecognized custom domains (never fall back to Credify platform chrome)
  if (hostResult.status === "not_found") {
    notFound();
  }

  if (hostResult.status === "quarantined") {
    return (
      <div className="min-h-screen bg-bg text-fg flex items-center justify-center px-4">
        <div
          role="status"
          className="max-w-lg rounded-2xl border border-border bg-surface p-8 text-center shadow-sm"
        >
          <h1 className="text-xl font-semibold text-fg">Unavailable — Under Review</h1>
          <p className="mt-3 text-sm text-muted">
            This portal is temporarily unavailable while under trust and safety review.
          </p>
        </div>
      </div>
    );
  }

  if (hostResult.status === "error") {
    return (
      <div className="min-h-screen bg-bg text-fg flex items-center justify-center px-4">
        <div className="max-w-md rounded-xl border border-border bg-surface p-6 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-fg">Portal Temporarily Unavailable</h1>
          <p className="mt-2 text-sm text-muted">
            We could not reach the verification service right now. Please refresh this page in a
            moment.
          </p>
        </div>
      </div>
    );
  }

  const hostContext = hostResult.data;
  const issuer = hostContext.isCustomDomain ? hostContext.issuer : null;
  const safeIssuerLogoUrl = sanitizeExternalUrl(issuer?.logoUrl, {
    allowRelativePaths: ["/api/public/", "/api/storage/public/"],
  });

  const brandColor =
    issuer?.brandPrimaryColor && BRAND_HEX_COLOR_REGEX.test(issuer.brandPrimaryColor)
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
    <div className="min-h-screen bg-bg text-fg flex flex-col" style={themeOverrideStyle}>
      <header className="border-b border-border bg-surface/80 backdrop-blur print:hidden">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-3 py-3 sm:px-6 sm:py-3.5">
          {issuer ? (
            <Link href="/" className="flex min-w-0 items-center gap-2 font-semibold text-fg">
              {safeIssuerLogoUrl ? (
                <img
                  src={safeIssuerLogoUrl}
                  alt={issuer.name}
                  className="h-8 max-w-[120px] shrink-0 object-contain sm:max-w-[160px]"
                />
              ) : (
                <ShieldCheck className="h-5 w-5 shrink-0 text-brand" aria-hidden="true" />
              )}
              <span className="truncate">{issuer.name}</span>
            </Link>
          ) : (
            <Link href="/verify" className="flex shrink-0 items-center gap-2 font-semibold text-fg">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand text-white">
                <Award className="h-4 w-4" aria-hidden="true" />
              </span>
              <span>Credify</span>
            </Link>
          )}

          <nav className="flex shrink-0 items-center gap-1.5 sm:gap-4">
            <Link
              href="/verify"
              className="inline-flex min-h-[36px] sm:min-h-0 items-center px-1 sm:px-0 whitespace-nowrap text-xs sm:text-sm font-medium text-muted hover:text-fg transition-colors"
            >
              Verify
            </Link>
            {!hostContext.isCustomDomain ? (
              <Link
                href="/login"
                className="inline-flex min-h-[36px] sm:min-h-0 items-center px-1 sm:px-0 whitespace-nowrap text-xs sm:text-sm font-medium text-muted hover:text-fg transition-colors"
              >
                Issuer Sign In
              </Link>
            ) : null}
            <ThemeToggle />
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">{children}</main>

      {showStaticFooter ? (
        <footer className="border-t border-border bg-surface/60 print:hidden">
          <div className="mx-auto flex max-w-5xl flex-col items-center justify-between gap-2 px-4 py-5 text-xs text-muted sm:flex-row sm:px-6">
            <div className="flex flex-wrap items-center gap-3">
              {issuer?.portalFooterText ? <span>{issuer.portalFooterText}</span> : null}
              {issuer?.portalSupportEmail ? (
                <a
                  href={`mailto:${issuer.portalSupportEmail}`}
                  className="underline hover:text-fg transition-colors"
                >
                  Support: {issuer.portalSupportEmail}
                </a>
              ) : null}
            </div>
            {!issuer || !issuer.hideCredifyBranding ? <span>Powered by Credify</span> : null}
          </div>
        </footer>
      ) : null}
    </div>
  );
}
