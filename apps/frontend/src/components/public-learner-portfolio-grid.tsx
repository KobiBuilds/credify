"use client";

import { useMemo, useState } from "react";
import { Award, ExternalLink } from "lucide-react";
import type { PublicLearnerCredentialCardDto } from "@credify/react-shared";
import { sanitizeExternalUrl } from "../lib/navigation";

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

type PortfolioFilter = "ALL" | "CERTIFICATES" | "BADGES";

export interface PublicLearnerPortfolioGridProps {
  credentials: PublicLearnerCredentialCardDto[];
}

export function PublicLearnerPortfolioGrid({ credentials }: PublicLearnerPortfolioGridProps) {
  const [filter, setFilter] = useState<PortfolioFilter>("ALL");

  const certCount = useMemo(
    () => credentials.filter((c) => c.hasCertificate).length,
    [credentials],
  );
  const badgeCount = useMemo(() => credentials.filter((c) => c.hasBadge).length, [credentials]);

  const filtered = useMemo(() => {
    if (filter === "CERTIFICATES") return credentials.filter((c) => c.hasCertificate);
    if (filter === "BADGES") return credentials.filter((c) => c.hasBadge);
    return credentials;
  }, [credentials, filter]);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-fg">Verified Credentials ({filtered.length})</h2>

        {credentials.length > 0 && (
          <div
            role="tablist"
            aria-label="Filter verified credentials"
            className="inline-flex rounded-xl border border-border bg-surface p-1"
          >
            {(
              [
                { id: "ALL", label: `All (${credentials.length})` },
                { id: "CERTIFICATES", label: `Certificates (${certCount})` },
                { id: "BADGES", label: `Badges (${badgeCount})` },
              ] as const
            ).map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`portfolio-filter-${tab.id.toLowerCase()}`}
                  onClick={() => setFilter(tab.id)}
                  className={`rounded-lg px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    active ? "bg-brand text-white" : "text-muted hover:text-fg"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-border bg-surface p-10 text-center text-sm text-muted">
          {credentials.length === 0
            ? "No public credentials are listed on this portfolio yet."
            : "No credentials match this filter."}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((cred) => {
            const safePortalHref =
              sanitizeExternalUrl(cred.portalUrl) ?? `/c/${encodeURIComponent(cred.id)}`;
            const isBadgeFocused =
              filter === "BADGES" ||
              cred.primaryAspect === "square" ||
              (cred.hasBadge && !cred.hasCertificate);
            const rawImg = isBadgeFocused
              ? (cred.badgePreviewUrl ?? cred.previewImageUrl)
              : (cred.certificatePreviewUrl ?? cred.previewImageUrl);
            const safePreviewImageUrl = sanitizeExternalUrl(rawImg, {
              allowRelativePaths: ["/api/public/", "/api/storage/public/"],
            });

            return (
              <a
                key={cred.id}
                href={safePortalHref}
                data-testid={`portfolio-card-${cred.id}`}
                className="group flex flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-sm transition-colors hover:border-brand"
              >
                <div
                  className={`flex w-full items-center justify-center overflow-hidden border-b border-border ${
                    isBadgeFocused
                      ? "aspect-[16/10] bg-surface-elevated/60 p-6"
                      : "aspect-[16/10] bg-white"
                  }`}
                >
                  {safePreviewImageUrl ? (
                    <img
                      src={safePreviewImageUrl}
                      alt={cred.achievementName}
                      className={
                        isBadgeFocused
                          ? "h-36 w-36 object-contain drop-shadow-sm transition-transform duration-200 group-hover:scale-105"
                          : "h-full w-full object-contain transition-transform duration-200 group-hover:scale-[1.02]"
                      }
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
                      <div className="flex items-center gap-1.5">
                        {cred.hasCertificate && cred.hasBadge ? (
                          <span className="rounded-full bg-brand/10 px-2 py-0.5 text-[10px] font-semibold text-brand">
                            Cert + Badge
                          </span>
                        ) : cred.hasBadge ? (
                          <span className="rounded-full bg-brand/10 px-2 py-0.5 text-[10px] font-semibold text-brand">
                            Badge
                          </span>
                        ) : null}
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
  );
}
