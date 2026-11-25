"use client";

import { Award } from "lucide-react";
import { EmptyState } from "@credify/react-shared";

export default function CredentialsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-fg">Issued Credentials</h1>
        <p className="mt-1 text-sm text-muted">
          Issue, update, and revoke cryptographically verifiable digital credentials.
        </p>
      </div>

      <EmptyState
        icon={<Award className="h-6 w-6" aria-hidden="true" />}
        milestoneBadge="Milestone 1 · F005–F008"
        title="Open Badges 3.0 did:web Credentials & Bitstring Revocation"
        description="Sign W3C Verifiable Credentials with per-organization Ed25519 did:web keys, publish Bitstring Status List revocation indices, and inspect live issuance runs in F005–F008."
      />
    </div>
  );
}
