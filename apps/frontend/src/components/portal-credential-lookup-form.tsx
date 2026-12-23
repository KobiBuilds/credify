"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";

const CREDENTIAL_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;

export function PortalCredentialLookupForm() {
  const router = useRouter();
  const [credentialId, setCredentialId] = useState("");
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = credentialId.trim();
    if (!trimmed) {
      setError("Enter a Credential ID to continue.");
      return;
    }
    if (!CREDENTIAL_ID_REGEX.test(trimmed)) {
      setError(
        "Credential IDs may only contain letters, numbers, hyphens, and underscores (up to 128 characters).",
      );
      return;
    }
    setError(null);
    router.push(`/c/${encodeURIComponent(trimmed)}`);
  }

  return (
    <form onSubmit={handleSubmit} className="mt-8 space-y-2 text-left" noValidate>
      <div className="flex flex-col gap-3 sm:flex-row">
        <label htmlFor="credentialId" className="sr-only">
          Credential ID
        </label>
        <input
          id="credentialId"
          name="credentialId"
          type="text"
          required
          value={credentialId}
          onChange={(e) => {
            setCredentialId(e.target.value);
            if (error) setError(null);
          }}
          placeholder="Enter a public code or Credential ID (crd_...)..."
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? "credentialId-error" : undefined}
          className="h-11 flex-1 rounded-lg border border-border bg-bg px-3.5 text-sm text-fg placeholder:text-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25"
        />
        <button
          type="submit"
          className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-brand px-5 text-sm font-medium text-white transition-colors hover:bg-brand-hover"
        >
          <Search className="h-4 w-4" aria-hidden="true" />
          View Credential
        </button>
      </div>
      {error ? (
        <p id="credentialId-error" role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </form>
  );
}
