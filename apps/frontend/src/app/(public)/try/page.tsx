import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { TryPlaygroundClient } from "../../../components/try-playground-client";
import { fetchPortalHostContext, resolveTrustedRequestHost } from "../../../lib/portal-ssr";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Try Credify — Interactive Certificate & Badge Playground",
  description:
    "Customize Open Badges 3.0 certificate and digital badge starters with your brand color and preview them live.",
};

export default async function TryPlaygroundPage() {
  const hdrs = await headers();
  const requestHost = resolveTrustedRequestHost(hdrs);
  const hostResult = await fetchPortalHostContext(requestHost);

  if (hostResult.status === "ok" && hostResult.data.isCustomDomain) {
    notFound();
  }

  return <TryPlaygroundClient />;
}
