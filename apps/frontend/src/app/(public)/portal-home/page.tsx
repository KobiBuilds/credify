import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ExternalLink, Search, ShieldCheck } from "lucide-react";
import { fetchPortalHostContext, resolveTrustedRequestHost } from "../../../lib/portal-ssr";

export const dynamic = "force-dynamic";

async function lookupCredentialAction(formData: FormData) {
  "use server";
  const rawId = String(formData.get("credentialId") ?? "").trim();
  if (!rawId) {
    return;
  }
  redirect(`/c/${encodeURIComponent(rawId)}`);
}

export default async function PortalHomePage() {
  const hdrs = await headers();
  const requestHost = resolveTrustedRequestHost(hdrs);
  const hostResult = await fetchPortalHostContext(requestHost);

  if (hostResult.status !== "ok" || !hostResult.data.isCustomDomain || !hostResult.data.issuer) {
    notFound();
  }

  const issuer = hostResult.data.issuer;

  return (
    <div className="mx-auto max-w-2xl py-8">
      <section className="rounded-2xl border border-border bg-surface p-8 shadow-sm text-center">
        <div className="mx-auto flex justify-center">
          {issuer.logoUrl ? (
            <img
              src={issuer.logoUrl}
              alt={issuer.name}
              className="h-14 max-w-[240px] object-contain"
            />
          ) : (
            <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-brand/10 text-brand">
              <ShieldCheck className="h-8 w-8" aria-hidden="true" />
            </div>
          )}
        </div>

        <h1 className="mt-5 text-2xl font-bold tracking-tight text-fg">
          {issuer.name} Credential Verification
        </h1>
        <p className="mt-2 text-sm text-muted">
          Verify digital credentials issued by {issuer.name} using W3C Verifiable Credentials and
          Open Badges 3.0 cryptographic signatures.
        </p>

        <div className="mt-4 inline-flex items-center gap-2 rounded-full border border-border bg-surface-elevated px-3 py-1 text-xs font-mono text-muted">
          <span>Issuer DID:</span>
          <span className="text-fg">{issuer.activeDidUri}</span>
        </div>

        <form action={lookupCredentialAction} className="mt-8 flex flex-col gap-3 sm:flex-row">
          <label htmlFor="credentialId" className="sr-only">
            Credential ID
          </label>
          <input
            id="credentialId"
            name="credentialId"
            type="text"
            required
            placeholder="Enter a Credential ID (UUID)..."
            className="h-11 flex-1 rounded-lg border border-border bg-bg px-3.5 text-sm text-fg placeholder:text-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25"
          />
          <button
            type="submit"
            className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-brand px-5 text-sm font-medium text-white transition-colors hover:bg-brand-hover"
          >
            <Search className="h-4 w-4" aria-hidden="true" />
            View Credential
          </button>
        </form>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-4 text-sm">
          <Link
            href="/verify"
            className="inline-flex items-center gap-1.5 font-medium text-brand hover:underline"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            Upload a Credential File to Verify
          </Link>

          {issuer.issuerWebsiteUrl ? (
            <a
              href={issuer.issuerWebsiteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-muted hover:text-fg transition-colors"
            >
              Visit {issuer.name}
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : null}
        </div>
      </section>
    </div>
  );
}
