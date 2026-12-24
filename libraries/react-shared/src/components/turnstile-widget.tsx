"use client";

import { useEffect, useRef } from "react";

const TURNSTILE_SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const TURNSTILE_SCRIPT_ID = "credify-turnstile-script";

interface TurnstileRenderOptions {
  sitekey: string;
  theme?: "light" | "dark" | "auto";
  callback?: (token: string) => void;
  "expired-callback"?: () => void;
  "error-callback"?: () => void;
}

interface CloudflareTurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: CloudflareTurnstileApi;
  }
}

export interface TurnstileWidgetProps {
  /** Cloudflare Turnstile site key injected via SSR VariableContext. When null/empty, renders nothing and loads zero scripts (Law #3). */
  siteKey: string | null | undefined;
  /** Called whenever a fresh token is issued, expired, or errored. */
  onToken: (token: string | null) => void;
  /** Optional counter incremented by callers to reset a consumed widget token after a failed submission. */
  resetSignal?: number;
  className?: string;
}

/**
 * Env-gated Cloudflare Turnstile widget (F036 §4.4, CONSTITUTION.md Law #3).
 * Self-hosted deployments with `TURNSTILE_SITE_KEY` unset render `null` and make zero requests to Cloudflare.
 */
export function TurnstileWidget({
  siteKey,
  onToken,
  resetSignal = 0,
  className = "",
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  const trimmedSiteKey = siteKey?.trim() ?? "";

  useEffect(() => {
    if (!trimmedSiteKey || typeof window === "undefined") {
      return;
    }

    let cancelled = false;

    const mountWidget = () => {
      if (cancelled || !containerRef.current || !window.turnstile || widgetIdRef.current) {
        return;
      }
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: trimmedSiteKey,
        theme: "auto",
        callback: (token: string) => {
          onTokenRef.current(token);
        },
        "expired-callback": () => {
          onTokenRef.current(null);
        },
        "error-callback": () => {
          onTokenRef.current(null);
        },
      });
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      let script = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
      if (!script) {
        script = document.createElement("script");
        script.id = TURNSTILE_SCRIPT_ID;
        script.src = TURNSTILE_SCRIPT_SRC;
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
      }
      const handleLoad = () => {
        mountWidget();
      };
      script.addEventListener("load", handleLoad);
      return () => {
        cancelled = true;
        script?.removeEventListener("load", handleLoad);
        if (widgetIdRef.current && window.turnstile) {
          try {
            window.turnstile.remove(widgetIdRef.current);
          } catch {
            // Ignore cleanup errors if script unloaded
          }
          widgetIdRef.current = null;
        }
      };
    }

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore cleanup errors
        }
        widgetIdRef.current = null;
      }
    };
  }, [trimmedSiteKey]);

  useEffect(() => {
    if (!trimmedSiteKey || resetSignal === 0) {
      return;
    }
    if (widgetIdRef.current && typeof window !== "undefined" && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // Ignore reset errors
      }
      onTokenRef.current(null);
    }
  }, [trimmedSiteKey, resetSignal]);

  if (!trimmedSiteKey) {
    return null;
  }

  return (
    <div
      ref={containerRef}
      data-testid="turnstile-widget"
      className={className ? `min-h-[65px] ${className}` : "min-h-[65px]"}
    />
  );
}
