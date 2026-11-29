import type { ReactNode } from "react";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";

export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-bg text-fg">
      <header className="border-b border-border bg-surface/80 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4 sm:px-6">
          <Link href="/verify" className="flex items-center gap-2 font-semibold text-fg">
            <ShieldCheck className="h-5 w-5 text-brand" aria-hidden="true" />
            <span>Credential Verifier</span>
          </Link>
          <Link
            href="/login"
            className="text-sm font-medium text-muted hover:text-fg transition-colors"
          >
            Issuer Sign In
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}
