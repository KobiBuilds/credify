"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { ErrorReferenceBadge } from "./error-reference-badge.js";
import {
  getTopmostActiveModalDialog,
  isRawModalDialog,
  registerActiveModalDialog,
  subscribeActiveModalDialog,
  unregisterActiveModalDialog,
} from "./top-layer-registry.js";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function supportsManualPopover(el: HTMLDivElement): boolean {
  return typeof el.showPopover === "function" && typeof el.hidePopover === "function";
}

function isPopoverOpen(el: HTMLDivElement): boolean {
  try {
    return el.matches(":popover-open");
  } catch {
    return false;
  }
}

export type ToastVariant = "success" | "error" | "info";

export interface ToastAction {
  label: string;
  href: string;
}

export interface ToastInput {
  title: string;
  description?: string;
  variant?: ToastVariant;
  durationMs?: number;
  referenceId?: string;
  action?: ToastAction;
}

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  variant: ToastVariant;
  referenceId?: string;
  action?: ToastAction;
}

function sanitizeToastAction(action?: ToastAction): ToastAction | undefined {
  if (!action) return undefined;
  const label = action.label.trim();
  const href = action.href.trim();
  if (!label || !href) return undefined;
  // Strictly allow same-origin relative paths only (reject protocol-relative `//`, schemes, control chars).
  if (!href.startsWith("/") || href.startsWith("//") || /[\r\n\0\\]/.test(href)) {
    return undefined;
  }
  return { label, href };
}

export interface ToastContextValue {
  toasts: readonly ToastItem[];
  toast: (input: ToastInput) => string;
  dismissToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue>({
  toasts: [],
  toast: () => "",
  dismissToast: () => undefined,
});

const VARIANT_STYLES: Record<ToastVariant, { container: string; icon: typeof Info }> = {
  success: {
    container: "border-success/40 bg-surface text-fg",
    icon: CheckCircle2,
  },
  error: {
    container: "border-danger/40 bg-surface text-fg",
    icon: AlertCircle,
  },
  info: {
    container: "border-brand/40 bg-surface text-fg",
    icon: Info,
  },
};

const ICON_COLORS: Record<ToastVariant, string> = {
  success: "text-success",
  error: "text-danger",
  info: "text-brand",
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [portalTarget, setPortalTarget] = useState<HTMLDialogElement | null>(null);
  const [repromoteTick, setRepromoteTick] = useState(0);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const counterRef = useRef(0);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const lastPromotedRef = useRef<{
    toastId: string | null;
    portalTarget: HTMLDialogElement | null;
    repromoteTick: number;
  }>({
    toastId: null,
    portalTarget: null,
    repromoteTick: 0,
  });

  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (input: ToastInput): string => {
      counterRef.current += 1;
      const id = `toast-${counterRef.current}`;
      const variant: ToastVariant = input.variant ?? "info";
      const normalizedRef = input.referenceId?.trim() || undefined;
      const sanitizedAction = sanitizeToastAction(input.action);
      const durationMs =
        input.durationMs ??
        (sanitizedAction || (variant === "error" && normalizedRef) ? 8_000 : 4_500);

      setToasts((prev) => [
        ...prev,
        {
          id,
          title: input.title,
          description: input.description,
          variant,
          ...(normalizedRef ? { referenceId: normalizedRef } : {}),
          ...(sanitizedAction ? { action: sanitizedAction } : {}),
        },
      ]);

      if (durationMs > 0) {
        const timer = setTimeout(() => {
          dismissToast(id);
        }, durationMs);
        timersRef.current.set(id, timer);
      }

      return id;
    },
    [dismissToast],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  useIsomorphicLayoutEffect(() => {
    const syncPortalTarget = () => {
      const nextTarget = getTopmostActiveModalDialog();
      setPortalTarget((current) => (current === nextTarget ? current : nextTarget));
    };
    syncPortalTarget();
    return subscribeActiveModalDialog(syncPortalTarget);
  }, []);

  useEffect(() => {
    if (toasts.length === 0 || typeof document === "undefined") {
      return;
    }

    const syncPortalTarget = () => {
      const nextTarget = getTopmostActiveModalDialog();
      setPortalTarget((current) => (current === nextTarget ? current : nextTarget));
    };
    syncPortalTarget();

    const handlePopoverToggle = (event: Event) => {
      const target = event.target;
      if (
        !(target instanceof HTMLElement) ||
        target === viewportRef.current ||
        !target.hasAttribute("popover")
      ) {
        return;
      }
      const toggleEvent = event as Event & { newState?: string };
      if (toggleEvent.newState === "open") {
        setRepromoteTick((tick) => tick + 1);
      }
    };

    document.addEventListener("toggle", handlePopoverToggle, true);

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined" && document.body) {
      observer = new MutationObserver((mutations) => {
        let dialogsChanged = false;
        for (const mutation of mutations) {
          if (mutation.type === "attributes" && mutation.target instanceof HTMLDialogElement) {
            if (isRawModalDialog(mutation.target)) {
              registerActiveModalDialog(mutation.target);
            } else if (!mutation.target.open) {
              unregisterActiveModalDialog(mutation.target);
            }
            dialogsChanged = true;
          } else if (mutation.type === "childList") {
            for (const node of mutation.removedNodes) {
              if (
                node instanceof HTMLDialogElement ||
                (node instanceof HTMLElement && node.querySelector("dialog") !== null)
              ) {
                dialogsChanged = true;
              }
            }
            for (const node of mutation.addedNodes) {
              if (node instanceof HTMLDialogElement && isRawModalDialog(node)) {
                registerActiveModalDialog(node);
                dialogsChanged = true;
              }
            }
          }
        }
        if (dialogsChanged) {
          const nextTarget = getTopmostActiveModalDialog();
          setPortalTarget((current) => (current === nextTarget ? current : nextTarget));
        }
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["open"],
      });
    }

    return () => {
      document.removeEventListener("toggle", handlePopoverToggle, true);
      observer?.disconnect();
    };
  }, [toasts.length]);

  const latestToastId = toasts.length > 0 ? (toasts[toasts.length - 1]?.id ?? null) : null;
  const activePortalTarget = portalTarget && portalTarget.isConnected ? portalTarget : null;

  useIsomorphicLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el || !supportsManualPopover(el)) {
      return;
    }

    const openNow = isPopoverOpen(el);
    if (toasts.length === 0) {
      if (openNow) {
        try {
          el.hidePopover();
        } catch {
          // Ignore detached element state during transition
        }
      }
      lastPromotedRef.current = {
        toastId: null,
        portalTarget: activePortalTarget,
        repromoteTick,
      };
      return;
    }

    const needsPromotion =
      !openNow ||
      lastPromotedRef.current.toastId !== latestToastId ||
      lastPromotedRef.current.portalTarget !== activePortalTarget ||
      lastPromotedRef.current.repromoteTick !== repromoteTick;

    if (!needsPromotion) {
      return;
    }

    try {
      if (openNow) {
        el.hidePopover();
      }
      el.showPopover();
    } catch {
      // Fallback to z-[9999] fixed positioning if Top Layer promotion is unavailable
    }

    lastPromotedRef.current = {
      toastId: latestToastId,
      portalTarget: activePortalTarget,
      repromoteTick,
    };
  }, [toasts.length, latestToastId, activePortalTarget, repromoteTick]);

  const toastViewport = (
    <div
      ref={viewportRef}
      popover="manual"
      role="status"
      aria-live="polite"
      aria-atomic="false"
      className="pointer-events-none fixed inset-auto right-4 bottom-4 z-[9999] m-0 flex w-[calc(100vw-2rem)] max-w-sm flex-col gap-2 overflow-visible border-0 bg-transparent p-0 text-fg backdrop:bg-transparent"
    >
      {toasts.map((item) => {
        const style = VARIANT_STYLES[item.variant];
        const Icon = style.icon;
        return (
          <div
            key={item.id}
            className={`pointer-events-auto flex items-start gap-3 rounded-xl border p-4 shadow-lg ${style.container}`}
          >
            <Icon
              className={`mt-0.5 h-4 w-4 shrink-0 ${ICON_COLORS[item.variant]}`}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="break-words [overflow-wrap:anywhere] text-sm font-medium text-fg">
                {item.title}
              </p>
              {item.description && (
                <p className="mt-0.5 break-words [overflow-wrap:anywhere] text-xs text-muted">
                  {item.description}
                </p>
              )}
              {item.action && (
                <div className="mt-2">
                  <a
                    href={item.action.href}
                    onClick={() => dismissToast(item.id)}
                    className="inline-flex items-center rounded-md border border-brand/30 bg-brand/10 px-2.5 py-1 text-xs font-semibold text-brand hover:bg-brand/20 transition-colors"
                  >
                    {item.action.label}
                  </a>
                </div>
              )}
              {item.referenceId && (
                <div className="mt-1.5">
                  <ErrorReferenceBadge referenceId={item.referenceId} />
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(item.id)}
              aria-label="Dismiss notification"
              className="shrink-0 rounded-md p-0.5 text-muted hover:bg-surface-elevated hover:text-fg cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );

  return (
    <ToastContext.Provider value={{ toasts, toast, dismissToast }}>
      {children}
      {activePortalTarget ? createPortal(toastViewport, activePortalTarget) : toastViewport}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}
