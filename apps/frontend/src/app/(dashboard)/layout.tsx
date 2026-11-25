"use client";

import { Suspense, type ReactNode } from "react";
import { TenantProvider } from "../../context/tenant-context";
import { DashboardShell } from "../../components/dashboard-shell";

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-bg text-muted">
          <p className="text-sm">Loading dashboard...</p>
        </div>
      }
    >
      <TenantProvider>
        <DashboardShell>{children}</DashboardShell>
      </TenantProvider>
    </Suspense>
  );
}
