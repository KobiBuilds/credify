import type { Metadata } from "next";
import type { ReactNode } from "react";
import { VariableContextComponent } from "@credify/react-shared";
import "./globals.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Credify — Open-Source Digital Credentials & Open Badges 3.0",
  description:
    "Self-hostable, zero-tax white-label digital credentials and W3C Verifiable Credentials infrastructure.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const billingEnabled = process.env.BILLING_ENABLED === "true";
  const storageProvider = process.env.STORAGE_PROVIDER === "s3" ? "s3" : "local";

  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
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
          version="0.1.0"
        >
          {children}
        </VariableContextComponent>
      </body>
    </html>
  );
}
