"use client";

import { type FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSWRConfig } from "swr";
import { Award, Building2 } from "lucide-react";
import {
  ApiError,
  Button,
  Input,
  SLUG_REGEX,
  createOrganization,
  logout,
  useAuthMe,
  useVariables,
} from "@credify/react-shared";
import { ThemeToggle } from "../../../components/theme-toggle";
import { persistActiveTenantSelection } from "../../../context/tenant-context";
import { slugifyName } from "../../../lib/navigation";

export default function OnboardingPage() {
  const router = useRouter();
  const { mutate: globalMutate } = useSWRConfig();
  const { apiBaseUrl } = useVariables();
  const { data: me, error, isLoading, mutate: mutateMe } = useAuthMe(true);

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isLoading) return;
    if (error && error.statusCode === 401) {
      router.replace("/login?returnTo=%2Fonboarding");
      return;
    }
    if (me && me.organizations.length > 0) {
      router.replace("/");
    }
  }, [error, isLoading, me, router]);

  function handleNameChange(value: string) {
    setName(value);
    if (!slugEdited) {
      setSlug(slugifyName(value));
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    const normalizedSlug = slug.trim().toLowerCase();
    if (!SLUG_REGEX.test(normalizedSlug)) {
      setErrorMessage(
        "Slug must be 3 to 63 lowercase alphanumeric characters or hyphens, starting and ending with a letter or number.",
      );
      return;
    }

    setSubmitting(true);
    try {
      const created = await createOrganization(
        { name: name.trim(), slug: normalizedSlug },
        apiBaseUrl,
      );
      persistActiveTenantSelection(created.organization.id, created.defaultWorkspace.id);
      await mutateMe();
      router.replace("/");
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError
          ? err.message
          : "Unable to create organization right now.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSignOut() {
    await logout(apiBaseUrl);
    await globalMutate(() => true, undefined, { revalidate: false });
    router.replace("/login");
  }

  if (isLoading || !me) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg text-muted">
        <p className="text-sm">Loading onboarding...</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-bg text-fg">
      <header className="flex items-center justify-between border-b border-border bg-surface px-6 py-4">
        <div className="inline-flex items-center gap-2.5 font-semibold text-fg">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-white">
            <Award className="h-4 w-4" aria-hidden="true" />
          </span>
          <span>Credify</span>
        </div>
        <div className="flex items-center gap-3">
          <ThemeToggle />
          <Button variant="ghost" size="sm" onClick={handleSignOut}>
            Sign out
          </Button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center px-4 py-12">
        <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8 space-y-6">
          <div className="space-y-2">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand/10 text-brand">
              <Building2 className="h-5 w-5" aria-hidden="true" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-fg">Create your organization</h1>
            <p className="text-sm text-muted">
              Welcome, <strong>{me.user.name}</strong>. Set up your issuing organization and default
              workspace to get started.
            </p>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="rounded-lg border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-sm text-danger"
            >
              {errorMessage}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <Input
              label="Organization name"
              name="name"
              required
              maxLength={120}
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="Acme University"
            />

            <Input
              label="Organization slug"
              name="slug"
              required
              maxLength={63}
              value={slug}
              onChange={(e) => {
                setSlugEdited(true);
                setSlug(e.target.value.toLowerCase());
              }}
              placeholder="acme-university"
              hint="3-63 lowercase letters, numbers, or hyphens. Used for did:web and issuer URLs."
            />

            <Button type="submit" loading={submitting} className="w-full">
              Create organization
            </Button>
          </form>
        </div>
      </main>
    </div>
  );
}
