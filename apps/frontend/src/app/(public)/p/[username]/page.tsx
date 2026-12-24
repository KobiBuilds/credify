import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { ExternalLink, Globe, ShieldCheck } from "lucide-react";
import { PublicLearnerPortfolioGrid } from "../../../../components/public-learner-portfolio-grid";
import { sanitizeExternalUrl } from "../../../../lib/navigation";
import { fetchPublicLearnerProfile, resolveTrustedRequestHost } from "../../../../lib/portal-ssr";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ username: string }>;
}): Promise<Metadata> {
  const { username } = await params;
  const reqHeaders = await headers();
  const rawHost = resolveTrustedRequestHost(reqHeaders);
  const result = await fetchPublicLearnerProfile(username, rawHost);

  if (result.status !== "ok") {
    return { title: "Portfolio Not Found" };
  }

  const { data } = result;
  const issuerSuffix =
    data.isCustomDomain && data.scopedIssuer ? ` — ${data.scopedIssuer.name}` : "";
  const description =
    data.headline ||
    data.bio ||
    `Verified digital credentials earned by ${data.displayName}${issuerSuffix}.`;

  return {
    title: `${data.displayName} — Verified Credentials${issuerSuffix}`,
    description,
    openGraph: {
      title: `${data.displayName} — Verified Credentials${issuerSuffix}`,
      description,
      type: "profile",
    },
  };
}

export default async function PublicLearnerPortfolioPage({
  params,
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  const reqHeaders = await headers();
  const rawHost = resolveTrustedRequestHost(reqHeaders);
  const result = await fetchPublicLearnerProfile(username, rawHost);

  if (result.status === "not_found") {
    notFound();
  }

  if (result.status !== "ok") {
    const statusLabel = result.status === "quarantined" ? 451 : result.httpStatus;
    return (
      <div className="mx-auto max-w-xl py-16 text-center space-y-2">
        <h1 className="text-xl font-semibold text-fg">Portfolio temporarily unavailable</h1>
        <p className="text-sm text-muted">Please refresh in a moment (status {statusLabel}).</p>
      </div>
    );
  }

  const profile = result.data;
  const safeAvatar = sanitizeExternalUrl(profile.avatarUrl, {
    allowRelativePaths: ["/api/public/", "/api/storage/public/"],
  });
  const safeLinkedIn = sanitizeExternalUrl(profile.linkedinUrl);
  const safeWebsite = sanitizeExternalUrl(profile.websiteUrl);

  return (
    <div className="space-y-8">
      {/* Learner Profile Header */}
      <section className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-4">
            {safeAvatar ? (
              <img
                src={safeAvatar}
                alt={profile.displayName}
                className="h-16 w-16 rounded-2xl border border-border object-cover"
              />
            ) : (
              <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-brand/10 text-xl font-bold text-brand">
                {profile.displayName.slice(0, 1).toUpperCase()}
              </div>
            )}

            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-bold tracking-tight text-fg">{profile.displayName}</h1>
                <span className="rounded-md border border-border bg-surface-elevated px-2 py-0.5 font-mono text-xs text-muted">
                  @{profile.username}
                </span>
              </div>

              {profile.headline ? (
                <p className="text-sm font-medium text-fg/90">{profile.headline}</p>
              ) : null}

              {profile.bio ? (
                <p className="max-w-2xl text-sm leading-relaxed text-muted">{profile.bio}</p>
              ) : null}

              {profile.isCustomDomain && profile.scopedIssuer ? (
                <div className="inline-flex items-center gap-1.5 pt-1 text-xs font-medium text-brand">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Showing verified credentials issued by {profile.scopedIssuer.name}
                </div>
              ) : null}
            </div>
          </div>

          {safeLinkedIn || safeWebsite ? (
            <div className="flex flex-wrap items-center gap-2">
              {safeLinkedIn ? (
                <a
                  href={safeLinkedIn}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg hover:border-brand hover:text-brand"
                >
                  LinkedIn
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              ) : null}
              {safeWebsite ? (
                <a
                  href={safeWebsite}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-3 text-xs font-medium text-fg hover:border-brand hover:text-brand"
                >
                  <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                  Website
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      {/* Adaptive Verified Credentials Grid (Client Component preserving SSR HTML) */}
      <PublicLearnerPortfolioGrid credentials={profile.credentials} />
    </div>
  );
}
