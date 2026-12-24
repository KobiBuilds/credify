"use client";

import { createContext, type ReactNode, useContext, useEffect } from "react";
import { DEFAULT_APP_VERSION } from "@credify/helpers";

export interface CredifyRuntimeVars {
  mainUrl: string;
  frontendUrl: string;
  apiBaseUrl: string;
  billingEnabled: boolean;
  selfHosted: boolean;
  genericOauthEnabled: boolean;
  oauthDisplayName: string;
  storageProvider: "local" | "s3" | "gcs";
  disableRegistration: boolean;
  version: string;
  supportUrl?: string | null;
  supportEmail?: string | null;
  turnstileSiteKey?: string | null;
  marketingUrl?: string;
  showRuntimeDiagnostics?: boolean;
}

const DEFAULT_VARS: CredifyRuntimeVars = {
  mainUrl: "http://localhost:3000",
  frontendUrl: "http://localhost:3000",
  apiBaseUrl: "http://localhost:4000/api",
  billingEnabled: false,
  selfHosted: true,
  genericOauthEnabled: false,
  oauthDisplayName: "SSO",
  storageProvider: "local",
  disableRegistration: false,
  version: DEFAULT_APP_VERSION,
  supportUrl: null,
  supportEmail: null,
  turnstileSiteKey: null,
  marketingUrl: "http://localhost:3000/register",
  showRuntimeDiagnostics: true,
};

const VariableContext = createContext<CredifyRuntimeVars>(DEFAULT_VARS);

declare global {
  interface Window {
    __CREDIFY_VARS__?: CredifyRuntimeVars;
  }
}

export function VariableContextComponent({
  children,
  ...vars
}: CredifyRuntimeVars & { children: ReactNode }) {
  // Populate synchronously during client render so child mount effects reading loadVars()
  // immediately receive SSR-injected runtime variables instead of DEFAULT_VARS.
  if (typeof window !== "undefined") {
    window.__CREDIFY_VARS__ = vars;
  }

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.__CREDIFY_VARS__ = vars;
    }
  }, [vars]);

  return <VariableContext.Provider value={vars}>{children}</VariableContext.Provider>;
}

export function useVariables(): CredifyRuntimeVars {
  return useContext(VariableContext);
}

export function loadVars(): CredifyRuntimeVars {
  if (typeof window !== "undefined" && window.__CREDIFY_VARS__) {
    return window.__CREDIFY_VARS__;
  }
  return DEFAULT_VARS;
}
