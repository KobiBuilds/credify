import type { ReactNode } from "react";
import Link from "next/link";
import { Award } from "lucide-react";
import { ThemeToggle } from "../../components/theme-toggle";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-bg text-fg">
      <header className="flex items-center justify-between border-b border-border bg-surface px-6 py-4">
        <Link href="/login" className="inline-flex items-center gap-2.5 font-semibold text-fg">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-white">
            <Award className="h-4 w-4" aria-hidden="true" />
          </span>
          <span>Credify</span>
        </Link>
        <ThemeToggle />
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-12">
        <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
          {children}
        </div>
      </main>
    </div>
  );
}
