"use client";

import { Award, ShieldCheck } from "lucide-react";
import { Badge, useVariables } from "@credify/react-shared";

export function RuntimeStatusCard() {
  const vars = useVariables();

  return (
    <div className="rounded-2xl border border-border bg-surface p-6 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand/10 text-brand">
            <Award className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-fg">Runtime Diagnostics</h2>
            <p className="text-xs text-muted">Injected dynamically via SSR VariableContext</p>
          </div>
        </div>
        <Badge variant={vars.selfHosted ? "success" : "brand"}>
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          {vars.selfHosted ? "Self-Hosted · Unlimited" : "Metered Billing"}
        </Badge>
      </div>

      <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-border bg-surface-elevated p-3">
          <dt className="text-xs text-muted">API Endpoint</dt>
          <dd className="mt-1 truncate font-mono text-xs text-fg" title={vars.apiBaseUrl}>
            {vars.apiBaseUrl}
          </dd>
        </div>
        <div className="rounded-lg border border-border bg-surface-elevated p-3">
          <dt className="text-xs text-muted">Storage Driver</dt>
          <dd className="mt-1 font-mono text-xs text-fg">{vars.storageProvider}</dd>
        </div>
        <div className="rounded-lg border border-border bg-surface-elevated p-3">
          <dt className="text-xs text-muted">Registration</dt>
          <dd className="mt-1 font-mono text-xs text-fg">
            {vars.disableRegistration ? "Invite-only" : "Open"}
          </dd>
        </div>
        <div className="rounded-lg border border-border bg-surface-elevated p-3">
          <dt className="text-xs text-muted">Platform Version</dt>
          <dd className="mt-1 font-mono text-xs text-fg">v{vars.version}</dd>
        </div>
      </dl>
    </div>
  );
}
