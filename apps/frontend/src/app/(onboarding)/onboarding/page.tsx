"use client";

import { type FormEvent, Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useSWRConfig } from "swr";
import { Award, Building2, Palette } from "lucide-react";
import {
  ApiError,
  BRAND_HEX_COLOR_REGEX,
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
import { markTryDraftOrgApplied, readTryDraft } from "../../../lib/try-draft";

function OnboardingContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { mutate: globalMutate } = useSWRConfig();
  const { apiBaseUrl } = useVariables();
  const { data: me, error, isLoading, mutate: mutateMe } = useAuthMe(true);

  const fromTry = searchParams.get("from") === "try";

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [brandPrimaryColor, setBrandPrimaryColor] = useState<string>("");
  const [draftAppliedToForm, setDraftAppliedToForm] = useState(false);
  const [hasPendingTryDraft, setHasPendingTryDraft] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Hydrate org name & brand color from credify.tryDraft.v1 whenever !draft.orgApplied (F037 §4.4)
  useEffect(() => {
    if (draftAppliedToForm) return;
    const draft = readTryDraft();
    if (draft && !draft.orgApplied) {
      setHasPendingTryDraft(true);
      if (draft.issuerName.trim()) {
        setName(draft.issuerName.trim());
        setSlug(slugifyName(draft.issuerName.trim()));
      }
      if (BRAND_HEX_COLOR_REGEX.test(draft.accentColorHex)) {
        setBrandPrimaryColor(draft.accentColorHex.toUpperCase());
      }
    }
    setDraftAppliedToForm(true);
  }, [draftAppliedToForm]);

  useEffect(() => {
    if (isLoading) return;
    if (error && error.statusCode === 401) {
      const target = fromTry ? "/onboarding?from=try" : "/onboarding";
      router.replace(`/login?returnTo=${encodeURIComponent(target)}`);
      return;
    }
    if (!submitting && me && me.organizations.length > 0) {
      router.replace(fromTry || hasPendingTryDraft ? "/designs?from=try" : "/");
    }
  }, [error, fromTry, hasPendingTryDraft, isLoading, me, router, submitting]);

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

    const trimmedColor = brandPrimaryColor.trim();
    if (trimmedColor && !BRAND_HEX_COLOR_REGEX.test(trimmedColor)) {
      setErrorMessage("Brand primary color must be a valid #RRGGBB hex value.");
      return;
    }

    setSubmitting(true);
    try {
      const created = await createOrganization(
        {
          name: name.trim(),
          slug: normalizedSlug,
          ...(trimmedColor ? { brandPrimaryColor: trimmedColor } : {}),
        },
        apiBaseUrl,
      );
      persistActiveTenantSelection(created.organization.id, created.defaultWorkspace.id);
      if (hasPendingTryDraft || fromTry) {
        markTryDraftOrgApplied();
      }
      await mutateMe();
      router.replace(hasPendingTryDraft || fromTry ? "/designs?from=try" : "/");
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError ? err.message : "Unable to create organization right now.",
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
              Welcome, <strong>{me.user.name}</strong>.{" "}
              {hasPendingTryDraft
                ? "We pre-filled your organization name and brand accent color from the Starter Playground."
                : "Set up your issuing organization and default workspace to get started."}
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

            {brandPrimaryColor ? (
              <div
                data-testid="onboarding-brand-color-row"
                className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface-elevated/60 p-3.5"
              >
                <Palette className="h-4 w-4 text-brand shrink-0" aria-hidden="true" />
                <div className="flex-1 min-w-[160px]">
                  <p className="text-xs font-medium text-fg">Playground Brand Color</p>
                  <p className="text-xs text-muted">
                    Saved automatically to your Organization Brand Kit.
                  </p>
                </div>
                <input
                  type="color"
                  aria-label="Organization brand primary color"
                  value={
                    BRAND_HEX_COLOR_REGEX.test(brandPrimaryColor) ? brandPrimaryColor : "#4F46E5"
                  }
                  onChange={(e) => setBrandPrimaryColor(e.target.value.toUpperCase())}
                  className="h-9 w-12 cursor-pointer rounded-lg border border-border bg-surface p-1"
                />
                <span
                  className="font-mono text-xs text-fg"
                  data-testid="onboarding-brand-color-hex"
                >
                  {brandPrimaryColor}
                </span>
              </div>
            ) : null}

            <Button type="submit" loading={submitting} className="w-full">
              Create organization
            </Button>
          </form>
        </div>
      </main>
    </div>
  );
}

export default function OnboardingPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-bg text-muted">
          <p className="text-sm">Loading onboarding...</p>
        </div>
      }
    >
      <OnboardingContent />
    </Suspense>
  );
}
