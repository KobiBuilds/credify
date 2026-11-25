"use client";

import { Layers } from "lucide-react";
import { EmptyState } from "@credify/react-shared";

export default function TemplatesPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-fg">Credential Templates</h1>
        <p className="mt-1 text-sm text-muted">
          Design deterministic vector certificates and badges with zero headless Chromium overhead.
        </p>
      </div>

      <EmptyState
        icon={<Layers className="h-6 w-6" aria-hidden="true" />}
        milestoneBadge="Milestone 1 · F007"
        title="Deterministic Satori & SVG Field Overlay Templates"
        description="Import Figma/SVG designs, position dynamic recipient fields with AutoShrinkText bounding boxes, and render PDF, PNG, and OpenGraph previews deterministically in F007."
      />
    </div>
  );
}
