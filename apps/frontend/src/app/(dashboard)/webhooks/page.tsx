"use client";

import { Webhook } from "lucide-react";
import { EmptyState } from "@credify/react-shared";

export default function WebhooksPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-fg">Webhooks</h1>
        <p className="mt-1 text-sm text-muted">
          Receive signed lifecycle events for credential issuance, claims, and revocations.
        </p>
      </div>

      <EmptyState
        icon={<Webhook className="h-6 w-6" aria-hidden="true" />}
        milestoneBadge="Milestone 1 · F008"
        title="Signed Outbound B2B Webhooks & Replay Logs"
        description="Configure HMAC-signed outbound webhook endpoints, inspect delivery attempts on the Temporal webhooks queue, and replay failed events in F008."
      />
    </div>
  );
}
