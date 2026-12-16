import type { Metadata } from "next";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import { resolveAppVersion } from "@credify/helpers";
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
  const rawStorage = process.env.STORAGE_PROVIDER?.trim();
  const storageProvider: "local" | "s3" | "gcs" =
    rawStorage === "s3" ? "s3" : rawStorage === "gcs" ? "gcs" : "local";

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-bg text-fg antialiased">
        <VariableContextComponent
          mainUrl={process.env.MAIN_URL ?? "http://localhost:3000"}
          frontendUrl={process.env.FRONTEND_URL ?? "http://localhost:3000"}
          apiBaseUrl={process.env.API_BASE_URL ?? "http://localhost:4000/api"}
          billingEnabled={billingEnabled}
          selfHosted={!billingEnabled}
          genericOauthEnabled={process.env.GENERIC_OIDC_ENABLED === "true"}
          oauthDisplayName={process.env.GENERIC_OIDC_DISPLAY_NAME ?? "SSO"}
          storageProvider={storageProvider}
          disableRegistration={process.env.DISABLE_REGISTRATION === "true"}
          version={resolveAppVersion()}
        >
          <ThemeProvider>
            <ToastProvider>{children}</ToastProvider>
          </ThemeProvider>
        </VariableContextComponent>
      </body>
    </html>
  );
}
