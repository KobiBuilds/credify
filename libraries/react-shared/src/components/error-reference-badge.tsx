"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

export interface ErrorReferenceBadgeProps {
  referenceId: string;
  label?: string;
  className?: string;
}

export function ErrorReferenceBadge({
  referenceId,
  label = "Ref",
  className = "",
}: ErrorReferenceBadgeProps) {
  const [copied, setCopied] = useState(false);
  const mountedRef = useRef(true);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    };
  }, []);

  const copyAriaLabel = label === "Ref" ? "Copy reference ID" : `Copy ${label}`;

  async function handleCopy() {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(referenceId);
        if (!mountedRef.current) {
          return;
        }
        setCopied(true);
        if (resetTimerRef.current) {
          clearTimeout(resetTimerRef.current);
        }
        resetTimerRef.current = setTimeout(() => {
          if (mountedRef.current) {
            setCopied(false);
          }
          resetTimerRef.current = null;
        }, 2_000);
      }
    } catch {
      // Clipboard API may be unavailable or denied; degrade cleanly without throwing
    }
  }

  return (
    <span
      className={`inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-surface-elevated px-2 py-0.5 font-mono text-[11px] text-muted ${className}`.trim()}
    >
      <span className="shrink-0 font-sans font-medium">{label}:</span>
      <code className="truncate text-fg">{referenceId}</code>
      <button
        type="button"
        onClick={() => void handleCopy()}
        aria-label={copyAriaLabel}
        title={copied ? "Copied" : copyAriaLabel}
        className="inline-flex shrink-0 items-center rounded p-0.5 text-muted hover:bg-surface hover:text-fg cursor-pointer"
      >
        {copied ? (
          <Check className="h-3 w-3 text-success" aria-hidden="true" />
        ) : (
          <Copy className="h-3 w-3" aria-hidden="true" />
        )}
      </button>
    </span>
  );
}
