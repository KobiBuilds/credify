"use client";

import { Award, ShieldCheck } from "lucide-react";
import { Button, useVariables } from "@credify/react-shared";

export function RuntimeStatusCard() {
  const vars = useVariables();

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 shadow-xl">
      <div className="flex items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
            <Award className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-white">Runtime Mode</h2>
            <p className="text-xs text-slate-400">Injected dynamically via SSR VariableContext</p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
          <ShieldCheck className="h-3.5 w-3.5" />
          {vars.selfHosted ? "Self-Hosted (Unlimited)" : "Credify Cloud"}
        </span>
      </div>

      <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
        <div className="rounded-lg bg-slate-950/60 p-3">
          <dt className="text-xs text-slate-400">API Endpoint</dt>
          <dd className="mt-1 font-mono text-xs text-slate-200">{vars.apiBaseUrl}</dd>
        </div>
        <div className="rounded-lg bg-slate-950/60 p-3">
          <dt className="text-xs text-slate-400">Storage Driver</dt>
          <dd className="mt-1 font-mono text-xs text-slate-200">{vars.storageProvider}</dd>
        </div>
      </dl>

      <div className="mt-5 flex flex-wrap gap-3">
        <Button variant="primary" size="md">
          Open Badges 3.0 Ready
        </Button>
        <Button variant="secondary" size="md">
          v{vars.version}
        </Button>
      </div>
    </div>
  );
}
