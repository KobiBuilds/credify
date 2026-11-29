"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Award,
  Bookmark,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  LogOut,
  Mail,
  ShieldCheck,
  Trash2,
  User,
} from "lucide-react";
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  Input,
  deleteLearnerProfile,
  logoutLearner,
  requestLearnerMagicLink,
  setLearnerCredentialVisibility,
  updateLearnerProfile,
  useLearnerBackpack,
  useToast,
  useVariables,
  type LearnerBackpackCredentialDto,
} from "@credify/react-shared";

function formatUtcDate(iso: string | null): string {
  if (!iso) return "No expiration";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function BackpackInner() {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();
  const searchParams = useSearchParams();
  const initialCredentialId = searchParams.get("credentialId") || undefined;

  const { data, error, isLoading, mutate } = useLearnerBackpack(true);

  // Magic-link form state (signed out)
  const [emailInput, setEmailInput] = useState("");
  const [sendingLink, setSendingLink] = useState(false);
  const [magicLinkSentMessage, setMagicLinkSentMessage] = useState<string | null>(null);

  // Profile editor state (signed in)
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [headline, setHeadline] = useState("");
  const [bio, setBio] = useState("");
  const [linkedinUrl, setLinkedinUrl] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [togglingCredId, setTogglingCredId] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletingProfile, setDeletingProfile] = useState(false);

  useEffect(() => {
    if (!data?.profile) return;
    setDisplayName(data.profile.displayName ?? "");
    setUsername(data.profile.username ?? "");
    setHeadline(data.profile.headline ?? "");
    setBio(data.profile.bio ?? "");
    setLinkedinUrl(data.profile.linkedinUrl ?? "");
    setWebsiteUrl(data.profile.websiteUrl ?? "");
    setIsPublic(Boolean(data.profile.isPublic));
  }, [data?.profile]);

  async function handleRequestMagicLink(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = emailInput.trim();
    if (!trimmed) {
      toast({
        title: "Email required",
        description: "Enter the email address used on your credentials.",
        variant: "error",
      });
      return;
    }
    setSendingLink(true);
    try {
      const res = await requestLearnerMagicLink(
        {
          email: trimmed,
          ...(initialCredentialId ? { credentialId: initialCredentialId } : {}),
        },
        apiBaseUrl,
      );
      setMagicLinkSentMessage(res.message);
      toast({
        title: "Check your email",
        description: res.message,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not send sign-in link",
        description: err instanceof Error ? err.message : "Please try again shortly.",
        variant: "error",
      });
    } finally {
      setSendingLink(false);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    try {
      const res = await updateLearnerProfile(
        {
          displayName: displayName.trim() || undefined,
          username: username.trim() ? username.trim().toLowerCase() : null,
          headline: headline.trim() || null,
          bio: bio.trim() || null,
          linkedinUrl: linkedinUrl.trim() || null,
          websiteUrl: websiteUrl.trim() || null,
          isPublic,
        },
        apiBaseUrl,
      );
      await mutate(
        (prev) =>
          prev
            ? {
                ...prev,
                profile: res.profile,
              }
            : prev,
        { revalidate: true },
      );
      toast({
        title: "Profile saved",
        description:
          res.profile.username && res.profile.isPublic
            ? `Your public portfolio is live at /p/${res.profile.username}.`
            : "Your backpack profile settings have been updated.",
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Save failed",
        description: err instanceof Error ? err.message : "Unable to update profile.",
        variant: "error",
      });
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleToggleVisibility(cred: LearnerBackpackCredentialDto) {
    setTogglingCredId(cred.id);
    try {
      const nextVisible = !cred.isVisible;
      await setLearnerCredentialVisibility(
        cred.id,
        { isVisible: nextVisible, sortOrder: cred.sortOrder },
        apiBaseUrl,
      );
      await mutate(
        (prev) =>
          prev
            ? {
                ...prev,
                credentials: prev.credentials.map((item) =>
                  item.id === cred.id ? { ...item, isVisible: nextVisible } : item,
                ),
              }
            : prev,
        { revalidate: false },
      );
      toast({
        title: nextVisible ? "Visible on public portfolio" : "Hidden from public portfolio",
        description: cred.achievementName,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Visibility update failed",
        description: err instanceof Error ? err.message : "Unable to update visibility.",
        variant: "error",
      });
    } finally {
      setTogglingCredId(null);
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await logoutLearner(apiBaseUrl);
      await mutate(undefined, { revalidate: false });
      toast({
        title: "Signed out",
        description: "Your learner backpack session has been cleared.",
        variant: "info",
      });
    } catch (err) {
      toast({
        title: "Sign out failed",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "error",
      });
    } finally {
      setLoggingOut(false);
    }
  }

  async function handleDeleteProfile() {
    setDeletingProfile(true);
    try {
      await deleteLearnerProfile(apiBaseUrl);
      setDeleteDialogOpen(false);
      await mutate(undefined, { revalidate: false });
      toast({
        title: "Backpack deleted",
        description:
          "Your learner profile was removed. Your individual verified credential links remain active.",
        variant: "info",
      });
    } catch (err) {
      toast({
        title: "Deletion failed",
        description: err instanceof Error ? err.message : "Unable to delete profile.",
        variant: "error",
      });
    } finally {
      setDeletingProfile(false);
    }
  }

  if (isLoading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 py-8">
        <div className="h-8 w-56 animate-pulse rounded-lg bg-surface-elevated" />
        <div className="h-64 animate-pulse rounded-2xl border border-border bg-surface" />
      </div>
    );
  }

  // Signed-out state: Passwordless magic-link request
  if (error || !data) {
    return (
      <div className="mx-auto max-w-lg py-10">
        <div className="rounded-2xl border border-border bg-surface p-8 shadow-sm space-y-6">
          <div className="space-y-2 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-brand/10 text-brand">
              <Bookmark className="h-6 w-6" aria-hidden="true" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-fg">Learner Backpack</h1>
            <p className="text-sm text-muted">
              Collect your verified Open Badges across issuers and optionally share a public
              portfolio at <code className="font-mono text-fg">/p/your-handle</code>.
            </p>
          </div>

          {magicLinkSentMessage ? (
            <div
              role="status"
              className="rounded-xl border border-success/40 bg-success/10 p-4 text-sm text-fg space-y-2"
            >
              <p className="font-semibold text-success">Sign-in link requested</p>
              <p>{magicLinkSentMessage}</p>
              <p className="text-xs text-muted">
                Links expire after 15 minutes and can only be used once.
              </p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setMagicLinkSentMessage(null);
                  setEmailInput("");
                }}
              >
                Use a different email
              </Button>
            </div>
          ) : (
            <form onSubmit={handleRequestMagicLink} className="space-y-4">
              <Input
                label="Recipient email address"
                type="email"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="you@example.com"
                hint="No password required. We will email a one-time magic sign-in link."
              />
              <Button type="submit" variant="primary" loading={sendingLink} className="w-full">
                <Mail className="h-4 w-4" aria-hidden="true" />
                Send magic sign-in link
              </Button>
            </form>
          )}

          <div className="border-t border-border pt-4 text-center text-xs text-muted">
            Individual credential links always work without an account or login.
          </div>
        </div>
      </div>
    );
  }

  const { profile, credentials } = data;
  const publicUrlPath = profile.username ? `/p/${profile.username}` : null;

  return (
    <div className="mx-auto max-w-5xl space-y-8 py-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Learner Backpack</h1>
          <p className="mt-1 text-sm text-muted">
            Signed in as <span className="font-medium text-fg">{profile.email}</span>. Choose which
            verified credentials appear on your optional public portfolio.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {publicUrlPath && profile.isPublic ? (
            <Link
              href={publicUrlPath}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-medium text-fg hover:border-brand hover:text-brand"
            >
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
              View {publicUrlPath}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </Link>
          ) : null}

          <Button variant="secondary" size="sm" loading={loggingOut} onClick={handleLogout}>
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Sign out
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Profile & Handle Settings */}
        <section className="lg:col-span-5 space-y-4">
          <form
            onSubmit={handleSaveProfile}
            className="rounded-2xl border border-border bg-surface p-6 shadow-sm space-y-4"
          >
            <div className="flex items-center gap-2">
              <User className="h-4 w-4 text-brand" aria-hidden="true" />
              <h2 className="text-base font-semibold text-fg">Public Portfolio Settings</h2>
            </div>

            <Input
              label="Display Name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Ada Lovelace"
              required
            />

            <Input
              label="Portfolio Handle (/p/username)"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="ada-lovelace"
              hint="3–40 lowercase letters, numbers, or hyphens."
            />

            <Input
              label="Headline"
              value={headline}
              onChange={(e) => setHeadline(e.target.value)}
              placeholder="Distributed Systems Engineer"
            />

            <div className="space-y-1.5">
              <label htmlFor="learner-bio" className="block text-sm font-medium text-fg">
                Bio
              </label>
              <textarea
                id="learner-bio"
                rows={3}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Short summary shown at the top of your public portfolio."
                className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-fg placeholder:text-muted focus:border-brand focus:outline-none"
              />
            </div>

            <Input
              label="LinkedIn URL"
              type="url"
              value={linkedinUrl}
              onChange={(e) => setLinkedinUrl(e.target.value)}
              placeholder="https://www.linkedin.com/in/..."
            />

            <Input
              label="Website URL"
              type="url"
              value={websiteUrl}
              onChange={(e) => setWebsiteUrl(e.target.value)}
              placeholder="https://example.com"
            />

            <label className="flex items-start gap-2.5 rounded-xl border border-border bg-surface-elevated/60 p-3 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={isPublic}
                onChange={(e) => setIsPublic(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-border accent-brand"
              />
              <span>
                <span className="font-medium text-fg">Enable public portfolio page</span>
                <span className="block text-xs text-muted">
                  Only credentials you explicitly mark as Public below will be displayed. Your email
                  address is never exposed.
                </span>
              </span>
            </label>

            <div className="flex items-center justify-between gap-2 pt-2">
              <Button type="submit" variant="primary" loading={savingProfile}>
                Save profile
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => setDeleteDialogOpen(true)}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete profile
              </Button>
            </div>
          </form>
        </section>

        {/* Earned Credentials List */}
        <section className="lg:col-span-7 space-y-4">
          <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Award className="h-4 w-4 text-brand" aria-hidden="true" />
                <h2 className="text-base font-semibold text-fg">
                  Earned Credentials ({credentials.length})
                </h2>
              </div>
              <Badge variant="neutral">Opt-in visibility</Badge>
            </div>

            {credentials.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck className="h-8 w-8 text-muted" aria-hidden="true" />}
                title="No credentials found yet"
                description={`Credentials issued to ${profile.email} will automatically appear here.`}
              />
            ) : (
              <ul className="space-y-3">
                {credentials.map((cred) => {
                  const isRevoked = cred.status === "REVOKED";
                  const isExpired = !isRevoked && cred.effectiveStatus === "EXPIRED";
                  return (
                    <li
                      key={cred.id}
                      className="rounded-xl border border-border bg-surface-elevated/50 p-4 space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-semibold text-fg">{cred.achievementName}</p>
                            <Badge
                              variant={isRevoked ? "danger" : isExpired ? "warning" : "success"}
                            >
                              {isRevoked ? "REVOKED" : isExpired ? "EXPIRED" : "VERIFIED"}
                            </Badge>
                          </div>
                          <p className="text-xs text-muted">
                            Issued by <span className="font-medium text-fg">{cred.issuerName}</span>{" "}
                            · {formatUtcDate(cred.issuedAt)}
                          </p>
                          <p className="line-clamp-2 text-xs text-muted">
                            {cred.achievementDescription}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant={cred.isVisible ? "primary" : "secondary"}
                            loading={togglingCredId === cred.id}
                            disabled={isRevoked}
                            title={
                              isRevoked
                                ? "Revoked credentials are excluded from public portfolios"
                                : cred.isVisible
                                  ? "Hide from public portfolio"
                                  : "Show on public portfolio"
                            }
                            onClick={() => handleToggleVisibility(cred)}
                          >
                            {cred.isVisible && !isRevoked ? (
                              <>
                                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                Public
                              </>
                            ) : (
                              <>
                                <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                                Private
                              </>
                            )}
                          </Button>
                          <a
                            href={cred.portalUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-fg hover:border-brand hover:text-brand"
                          >
                            Open
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      </div>

      {/* Delete Profile Confirmation Dialog */}
      <Dialog
        open={deleteDialogOpen}
        onClose={() => setDeleteDialogOpen(false)}
        title="Delete Learner Backpack Profile?"
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">
            This removes your public portfolio handle, clears your profile metadata, and signs you
            out immediately. Your underlying verified credentials issued by organizations are never
            deleted and remain accessible via their direct links.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDeleteDialogOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={deletingProfile} onClick={handleDeleteProfile}>
              Yes, delete my backpack
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

export default function LearnerBackpackPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-4xl space-y-4 py-8">
          <div className="h-8 w-56 animate-pulse rounded-lg bg-surface-elevated" />
          <div className="h-64 animate-pulse rounded-2xl border border-border bg-surface" />
        </div>
      }
    >
      <BackpackInner />
    </Suspense>
  );
}
