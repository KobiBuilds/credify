"use client";

import type { ReactNode } from "react";
import { Badge } from "./badge.js";

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description: string;
  milestoneBadge?: string;
  action?: ReactNode;
}

export function EmptyState({
  icon,
  title,
  description,
  milestoneBadge,
  action,
}: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-surface px-6 py-12 text-center">
      {icon && (
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-border bg-surface-elevated text-brand">
          {icon}
        </div>
      )}
      {milestoneBadge && (
        <div className="mb-3">
          <Badge variant="milestone">{milestoneBadge}</Badge>
        </div>
      )}
      <h3 className="text-base font-semibold text-fg">{title}</h3>
      <p className="mt-1.5 max-w-md text-sm text-muted">{description}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
