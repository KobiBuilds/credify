"use client";

import { Globe } from "lucide-react";
import { EmptyState } from "@credify/react-shared";

export default function DomainsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-fg">Custom Domains & Email</h1>
        <p className="mt-1 text-sm text-muted">
          Deliver fully white-labeled credential portals and DKIM-verified issuer emails.
        </p>
      </div>

      <EmptyState
        icon={<Globe className="h-6 w-6" aria-hidden="true" />}
        milestoneBadge="Milestone 2 · F009"
        title="Zero-Tax CNAME White-Labeling & Custom DKIM Email"
        description="Provision custom issuer hostnames via Caddy On-Demand TLS or Cloudflare for SaaS alongside per-organization SMTP and AWS SESv2 DKIM setup wizards in F009."
      />
    </div>
  );
}
