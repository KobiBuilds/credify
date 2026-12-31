"use client";

import { type MouseEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";
import { registerActiveModalDialog, unregisterActiveModalDialog } from "./top-layer-registry.js";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  footer?: ReactNode;
  children: ReactNode;
  maxWidthClass?: string;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  footer,
  children,
  maxWidthClass = "max-w-lg",
}: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const openRef = useRef(open);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const descriptionId = useId();

  useIsomorphicLayoutEffect(() => {
    openRef.current = open;
    onCloseRef.current = onClose;
  });

  useIsomorphicLayoutEffect(() => {
    const el = dialogRef.current;
    if (!el) {
      return;
    }

    if (open) {
      if (!el.open) {
        if (typeof el.showModal === "function") {
          el.showModal();
        } else {
          el.setAttribute("open", "");
        }
      }
      registerActiveModalDialog(el);
    } else {
      if (el.open) {
        if (typeof el.close === "function") {
          el.close();
        } else {
          el.removeAttribute("open");
        }
      }
      unregisterActiveModalDialog(el);
    }
  }, [open]);

  useIsomorphicLayoutEffect(() => {
    const el = dialogRef.current;
    return () => {
      if (el) {
        openRef.current = false;
        if (el.open && typeof el.close === "function") {
          el.close();
        }
        unregisterActiveModalDialog(el);
      }
    };
  }, []);

  const handleBackdropClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === dialogRef.current) {
      onClose();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        unregisterActiveModalDialog(dialogRef.current);
        if (openRef.current) {
          onCloseRef.current();
        }
      }}
      onClick={handleBackdropClick}
      className={`m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-hidden ${maxWidthClass} rounded-2xl border border-border bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/50 backdrop:backdrop-blur-xs`}
    >
      <div className="flex max-h-[calc(100dvh-2rem-2px)] flex-col">
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-6 py-4">
          <div className="space-y-1">
            <h2 id={titleId} className="text-base font-semibold text-fg">
              {title}
            </h2>
            {description && (
              <p id={descriptionId} className="text-sm text-muted">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-md p-1 text-muted transition-colors hover:bg-surface-elevated hover:text-fg focus-visible:outline-2 focus-visible:outline-brand cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">{children}</div>

        {footer && (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-surface-elevated/60 px-6 py-3 rounded-b-2xl">
            {footer}
          </div>
        )}
      </div>
    </dialog>
  );
}
