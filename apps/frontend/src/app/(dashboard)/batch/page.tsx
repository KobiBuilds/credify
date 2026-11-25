"use client";

import { FileSpreadsheet } from "lucide-react";
import { EmptyState } from "@credify/react-shared";

export default function BatchStudioPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-fg">Batch Studio</h1>
        <p className="mt-1 text-sm text-muted">
          Upload cohort rosters and orchestrate durable multi-thousand credential graduations.
        </p>
      </div>

      <EmptyState
        icon={<FileSpreadsheet className="h-6 w-6" aria-hidden="true" />}
        milestoneBadge="Milestone 2 · F010"
        title="Fuzzy CSV/XLSX Roster Preflight & Batch Studio"
        description="Automatic Levenshtein column mapping, chrono-node date normalization, recipient overflow previews, and durable Temporal child-workflow batch dispatch arrive in F010."
      />
    </div>
  );
}
