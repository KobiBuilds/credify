import { RuntimeStatusCard } from "../components/runtime-status-card";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-8 px-6 py-16">
      <div className="space-y-3">
        <p className="font-mono text-xs uppercase tracking-widest text-indigo-400">
          Open Badges 3.0 · W3C Verifiable Credentials
        </p>
        <h1 className="text-4xl font-bold tracking-tight text-white">Credify</h1>
        <p className="text-base leading-relaxed text-slate-300">
          Open-source, self-hostable digital credentials infrastructure. Zero branding taxes,
          self-sovereign <code className="text-indigo-300">did:web</code> signing, and deterministic
          vector rendering.
        </p>
      </div>

      <RuntimeStatusCard />
    </main>
  );
}
