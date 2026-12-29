import type { CSSProperties } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Lock } from "lucide-react";
import { BRAND_HEX_COLOR_REGEX, getContrastingTextColor } from "@credify/helpers";
import { RecipientPortalClient } from "../../../../components/recipient-portal-client";
import {
  computeBrandHoverHex,
  fetchPortalCredential,
  resolveTrustedRequestHost,
} from "../../../../lib/portal-ssr";

export const dynamic = "force-dynamic";

interface CredentialPortalPageProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ embed?: string }>;
}

export async function generateMetadata({ params }: CredentialPortalPageProps): Promise<Metadata> {
  const { id } = await params;
  const hdrs = await headers();
  const requestHost = resolveTrustedRequestHost(hdrs);
  const result = await fetchPortalCredential(id, requestHost);

  if (result.status === "quarantined") {
    return {
      title: "Unavailable — Under Review",
      robots: { index: false, follow: false },
    };
  }

  if (result.status === "owner_access_required") {
    return {
      title: "Owner Verification Required",
      robots: { index: false, follow: false },
    };
  }

  if (result.status !== "ok") {
    return {
      title: "Credential Not Found",
      robots: { index: false, follow: false },
    };
  }

  const { credential, issuer, canonicalPortalUrl, ogImageUrl, searchEngineIndexing } = result.data;
  const shouldNoIndex = searchEngineIndexing === false || credential.visibility !== "PUBLIC";
  const effectiveStatus = credential.effectiveStatus ?? credential.status;
  const isContained =
    effectiveStatus === "REVOKED" ||
    effectiveStatus === "SUSPENDED" ||
    effectiveStatus === "NOT_YET_VALID";
  const safeOgImageUrl = isContained ? null : ogImageUrl;
  const title = `${credential.achievementName} — ${credential.recipientName} | ${issuer.name}`;
  const description =
    effectiveStatus === "REVOKED"
      ? `Revoked credential record from ${issuer.name}.`
      : effectiveStatus === "SUSPENDED"
        ? `Temporarily suspended credential record from ${issuer.name}.`
        : effectiveStatus === "NOT_YET_VALID"
          ? `Scheduled credential record from ${issuer.name}.`
          : `Verified digital credential "${credential.achievementName}" awarded to ${credential.recipientName} by ${issuer.name}.`;

  return {
    title,
    description,
    ...(shouldNoIndex ? { robots: { index: false, follow: false } } : {}),
    alternates: {
      canonical: canonicalPortalUrl,
    },
    ...(issuer.faviconUrl ? { icons: { icon: issuer.faviconUrl } } : {}),
    openGraph: {
      title,
      description,
      url: canonicalPortalUrl,
      type: "website",
      siteName: issuer.name,
      images: safeOgImageUrl
        ? [
            {
              url: safeOgImageUrl,
              width: 1200,
              height: 630,
              alt: `${credential.achievementName} — ${issuer.name}`,
            },
          ]
        : [],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      ...(safeOgImageUrl ? { images: [safeOgImageUrl] } : {}),
    },
  };
}

export default async function CredentialPortalPage({
  params,
  searchParams,
}: CredentialPortalPageProps) {
  const { id } = await params;
  const resolvedSearch = searchParams ? await searchParams : {};
  const isEmbed = resolvedSearch.embed === "1";
  const hdrs = await headers();
  const requestHost = resolveTrustedRequestHost(hdrs);
  const result = await fetchPortalCredential(id, requestHost);

  if (result.status === "not_found") {
    notFound();
  }

  if (result.status === "quarantined") {
    return (
      <div
        role="status"
        className="mx-auto max-w-lg rounded-2xl border border-border bg-surface p-8 text-center shadow-sm"
      >
        <h1 className="text-xl font-semibold text-fg">Unavailable — Under Review</h1>
        <p className="mt-3 text-sm text-muted">
          This credential portal page is temporarily unavailable while under trust and safety
          review. Cryptographic verification endpoints remain accessible for independent audits.
        </p>
      </div>
    );
  }

  if (result.status === "owner_access_required") {
    return (
      <div
        role="status"
        data-testid="owner-access-required-shell"
        className="mx-auto max-w-lg rounded-2xl border border-border bg-surface p-8 text-center shadow-sm"
      >
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-border bg-surface-elevated text-fg">
          <Lock className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-semibold text-fg">Owner Verification Required</h1>
        <p className="mt-3 text-sm text-muted">
          This credential has restricted privacy settings enabled by its issuer and is not publicly
          accessible. If you are the credential recipient, sign in to your learner backpack to
          manage your credentials.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/backpack"
            className="inline-flex h-10 items-center justify-center rounded-lg bg-brand px-4 text-sm font-medium text-brand-fg transition-colors hover:bg-brand-hover"
          >
            Sign In to Learner Backpack
          </Link>
          <Link
            href="/verify"
            className="inline-flex h-10 items-center justify-center rounded-lg border border-border bg-surface-elevated px-4 text-sm font-medium text-fg transition-colors hover:border-brand hover:text-brand"
          >
            Verify a Credential File
          </Link>
        </div>
      </div>
    );
  }

  if (result.status === "error") {
    return (
      <div className="mx-auto max-w-lg rounded-xl border border-border bg-surface p-6 text-center shadow-sm">
        <h1 className="text-lg font-semibold text-fg">Unable to Load Credential</h1>
        <p className="mt-2 text-sm text-muted">
          The verification service returned status {result.httpStatus}. Please try again shortly.
        </p>
      </div>
    );
  }

  const rawBrand = result.data.issuer.brandPrimaryColor?.trim();
  const brandColor =
    !result.data.isCustomDomain && rawBrand && BRAND_HEX_COLOR_REGEX.test(rawBrand)
      ? rawBrand
      : null;
  const brandHoverColor = computeBrandHoverHex(brandColor);

  if (brandColor) {
    const brandFgColor = getContrastingTextColor(brandColor);
    const brandStyle = {
      "--credify-brand": brandColor,
      "--credify-brand-fg": brandFgColor,
      ...(brandHoverColor ? { "--credify-brand-hover": brandHoverColor } : {}),
    } as CSSProperties;
    return (
      <div style={brandStyle}>
        <RecipientPortalClient portal={result.data} embed={isEmbed} />
      </div>
    );
  }

  return <RecipientPortalClient portal={result.data} embed={isEmbed} />;
}
