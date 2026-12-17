import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Award, ExternalLink, Globe, ShieldCheck } from "lucide-react";
import { sanitizeExternalUrl } from "../../../../lib/navigation";
import { fetchPublicLearnerProfile, resolveTrustedRequestHost } from "../../../../lib/portal-ssr";

export const dynamic = "force-dynamic";

function formatUtcDate(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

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
    return (
      <div className="mx-auto max-w-xl py-16 text-center space-y-2">
        <h1 className="text-xl font-semibold text-fg">Portfolio temporarily unavailable</h1>
        <p className="text-sm text-muted">
          Please refresh in a moment (status {result.httpStatus}).
        </p>
      </div>
    );
  }

  const profile = result.data;
  const safeAvatar = sanitizeExternalUrl(profile.avatarUrl, {
    allowRelativePaths: ["/api/storage/public/"],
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

      {/* Verified Credentials Grid */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-fg">
            Verified Credentials ({profile.credentials.length})
          </h2>
        </div>

        {profile.credentials.length === 0 ? (
          <div className="rounded-2xl border border-border bg-surface p-10 text-center text-sm text-muted">
            No public credentials are listed on this portfolio yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
            {profile.credentials.map((cred) => {
              const safePortalHref =
                sanitizeExternalUrl(cred.portalUrl) ?? `/c/${encodeURIComponent(cred.id)}`;
              const safePreviewImageUrl = sanitizeExternalUrl(cred.previewImageUrl, {
                allowRelativePaths: ["/api/public/", "/api/storage/public/"],
              });
              return (
                <a
                  key={cred.id}
                  href={safePortalHref}
                  className="group flex flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-sm transition-colors hover:border-brand"
                >
                  <div className="aspect-[16/10] w-full overflow-hidden border-b border-border bg-surface-elevated">
                    {safePreviewImageUrl ? (
                      <img
                        src={safePreviewImageUrl}
                        alt={cred.achievementName}
                        className="h-full w-full bg-white object-contain transition-transform duration-200 group-hover:scale-[1.02]"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center">
                        <Award className="h-10 w-10 text-brand/60" aria-hidden="true" />
                      </div>
                    )}
                  </div>

                  <div className="flex flex-1 flex-col justify-between p-5 space-y-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-muted">
                          {cred.issuerName}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                            cred.effectiveStatus === "EXPIRED"
                              ? "bg-warning/15 text-warning"
                              : "bg-success/15 text-success"
                          }`}
                        >
                          {cred.effectiveStatus === "EXPIRED" ? "EXPIRED" : "VERIFIED"}
                        </span>
                      </div>
                      <h3 className="text-base font-semibold text-fg group-hover:text-brand">
                        {cred.achievementName}
                      </h3>
                      <p className="line-clamp-2 text-xs leading-relaxed text-muted">
                        {cred.achievementDescription}
                      </p>
                    </div>

                    <div className="flex items-center justify-between border-t border-border pt-3 text-xs text-muted">
                      <span>Issued {formatUtcDate(cred.issuedAt)}</span>
                      <span className="inline-flex items-center gap-1 font-medium text-brand">
                        Verify
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </span>
                    </div>
                  </div>
                </a>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
