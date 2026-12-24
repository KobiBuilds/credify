import type { Metadata } from "next";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import {
  resolveAppVersion,
  trimTrailingSlashes,
  validateMarketingUrl,
  validateSupportEmail,
  validateSupportUrl,
} from "@credify/helpers";
import {
  THEME_INIT_SCRIPT,
  ThemeProvider,
  ToastProvider,
  VariableContextComponent,
} from "@credify/react-shared";
import "./globals.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Credify — Open-Source Digital Credentials & Open Badges 3.0",
  description:
    "Self-hostable, zero-tax white-label digital credentials and W3C Verifiable Credentials infrastructure.",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const hdrs = await headers();
  const nonce = hdrs.get("x-nonce") ?? undefined;
  const billingEnabled = process.env.BILLING_ENABLED === "true";
  const selfHosted = !billingEnabled;
  const frontendUrl = process.env.FRONTEND_URL ?? "http://localhost:3000";
  const rawStorage = process.env.STORAGE_PROVIDER?.trim();
  const storageProvider: "local" | "s3" | "gcs" =
    rawStorage === "s3" ? "s3" : rawStorage === "gcs" ? "gcs" : "local";
  const supportUrlCheck = validateSupportUrl(process.env.SUPPORT_URL, {
    allowHttp: process.env.NODE_ENV !== "production",
  });
  const supportEmailCheck = validateSupportEmail(process.env.SUPPORT_EMAIL);
  const supportUrl = supportUrlCheck.valid ? (supportUrlCheck.normalized ?? null) : null;
  const supportEmail = supportEmailCheck.valid ? (supportEmailCheck.normalized ?? null) : null;
  const marketingUrlCheck = validateMarketingUrl(process.env.MARKETING_URL, {
    allowLoopbackHttp: process.env.NODE_ENV !== "production",
  });
  const marketingUrl =
    marketingUrlCheck.valid && marketingUrlCheck.normalized
      ? marketingUrlCheck.normalized
      : `${trimTrailingSlashes(frontendUrl)}/register`;
  const rawShowDiagnostics = process.env.SHOW_RUNTIME_DIAGNOSTICS?.trim();
  const showRuntimeDiagnostics =
    rawShowDiagnostics === "true" ? true : rawShowDiagnostics === "false" ? false : selfHosted;
  const turnstileSiteKey = process.env.TURNSTILE_SITE_KEY?.trim() || null;

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-bg text-fg antialiased">
        <VariableContextComponent
          mainUrl={process.env.MAIN_URL ?? "http://localhost:3000"}
          frontendUrl={frontendUrl}
          apiBaseUrl={process.env.API_BASE_URL ?? "http://localhost:4000/api"}
          billingEnabled={billingEnabled}
          selfHosted={selfHosted}
          genericOauthEnabled={process.env.GENERIC_OIDC_ENABLED === "true"}
          oauthDisplayName={process.env.GENERIC_OIDC_DISPLAY_NAME ?? "SSO"}
          storageProvider={storageProvider}
          disableRegistration={process.env.DISABLE_REGISTRATION === "true"}
          version={resolveAppVersion()}
          supportUrl={supportUrl}
          supportEmail={supportEmail}
          turnstileSiteKey={turnstileSiteKey}
          marketingUrl={marketingUrl}
          showRuntimeDiagnostics={showRuntimeDiagnostics}
        >
          <ThemeProvider>
            <ToastProvider>{children}</ToastProvider>
          </ThemeProvider>
        </VariableContextComponent>
      </body>
    </html>
  );
}
