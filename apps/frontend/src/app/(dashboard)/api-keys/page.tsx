"use client";

import { KeyRound } from "lucide-react";
import { EmptyState } from "@credify/react-shared";

export default function ApiKeysPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-fg">API Keys</h1>
        <p className="mt-1 text-sm text-muted">
          Automate issuance from LMS platforms, CI pipelines, and internal backends.
        </p>
      </div>

      <EmptyState
        icon={<KeyRound className="h-6 w-6" aria-hidden="true" />}
        milestoneBadge="Milestone 1 · F008"
        title="Scoped cred_live_ & cred_test_ B2B API Keys"
        description="Mint least-privilege workspace API keys with Idempotency-Key support, dry-run validation, and versioned Credify-Version REST contracts in F008."
      />
    </div>
  );
}
