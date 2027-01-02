"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Award,
  Bookmark,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Link2,
  LogOut,
  Mail,
  Shield,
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
  TurnstileWidget,
  clearLearnerSessionHint,
  deleteExternalCredential,
  deleteLearnerProfile,
  deriveSelectiveDisclosureCredential,
  logoutLearner,
  requestLearnerMagicLink,
  revokeObv3OAuthGrant,
  setLearnerCredentialVisibility,
  updateLearnerProfile,
  useLearnerBackpack,
  useObv3OAuthGrants,
  useToast,
  useVariables,
  type DeriveSelectiveDisclosureResponseDto,
  type LearnerBackpackCredentialDto,
  type LearnerExternalCredentialDto,
} from "@credify/react-shared";
import { sanitizeExternalUrl } from "../../../lib/navigation";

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

function shortenScopeLabel(scope: string): string {
  if (scope.endsWith("/credential.readonly")) return "View credentials";
  if (scope.endsWith("/credential.upsert")) return "Import credentials";
  if (scope.endsWith("/profile.readonly")) return "View profile";
  if (scope.endsWith("/profile.update")) return "Update profile";
  return scope;
}

function formatDisclosableFieldLabel(pointer: string): string {
  const knownLabels: Record<string, string> = {
    "/credentialSubject/achievement/description": "Achievement Description",
    "/credentialSubject/achievement/criteria": "Earning Criteria",
    "/credentialSubject/achievement/criteria/narrative": "Earning Criteria Narrative",
    "/credentialSubject/achievement/fieldOfStudy": "Field of Study",
    "/credentialSubject/achievement/specialization": "Specialization",
    "/credentialSubject/achievement/humanCode": "Course / Program Code",
    "/credentialSubject/achievement/creditsAvailable": "Credits Available",
    "/credentialSubject/creditsEarned": "Credits Earned",
    "/credentialSubject/activityStartDate": "Activity Start Date",
    "/credentialSubject/activityEndDate": "Activity End Date",
    "/credentialSubject/result": "Grades & Results",
    "/evidence": "Supporting Evidence",
    "/validUntil": "Expiration Date",
  };
  if (knownLabels[pointer]) {
    return knownLabels[pointer]!;
  }
  const segments = pointer
    .split("/")
    .filter(Boolean)
    .filter((seg) => seg !== "credentialSubject" && !/^\d+$/.test(seg));
  if (segments.length === 0) {
    return "Optional Detail";
  }
  return segments
    .map((seg) =>
      seg
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/[_-]+/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase()),
    )
    .join(" — ");
}

interface DeriveModalTarget {
  kind: "credify" | "external";
  id: string;
  title: string;
  disclosablePointers: string[];
}

function BackpackInner({ hasLearnerSession }: { hasLearnerSession: boolean }) {
  const { apiBaseUrl, turnstileSiteKey } = useVariables();
  const { toast } = useToast();
  const searchParams = useSearchParams();
  const initialCredentialId = searchParams.get("credentialId") || undefined;

  const { data, error, isLoading, mutate } = useLearnerBackpack(hasLearnerSession);
  const grantsQuery = useObv3OAuthGrants(Boolean(data?.profile));

  useEffect(() => {
    if (error?.statusCode === 401) {
      clearLearnerSessionHint();
    }
  }, [error?.statusCode]);

  // Magic-link form state (signed out)
  const [emailInput, setEmailInput] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaResetSignal, setCaptchaResetSignal] = useState(0);
  const [sendingLink, setSendingLink] = useState(false);
  const [magicLinkSentMessage, setMagicLinkSentMessage] = useState<string | null>(null);

  // Profile editor state (signed in)
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [headline, setHeadline] = useState("");
  const [bio, setBio] = useState("");
  const [linkedinUrl, setLinkedinUrl] = useState("");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [learnerDid, setLearnerDid] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [togglingCredId, setTogglingCredId] = useState<string | null>(null);
  const [deletingExternalId, setDeletingExternalId] = useState<string | null>(null);
  const [revokingFamilyId, setRevokingFamilyId] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletingProfile, setDeletingProfile] = useState(false);

  // Selective Disclosure ("Share Redacted Copy") modal state
  const [deriveTarget, setDeriveTarget] = useState<DeriveModalTarget | null>(null);
  const [selectedPointers, setSelectedPointers] = useState<string[]>([]);
  const [deriving, setDeriving] = useState(false);
  const [derivedResult, setDerivedResult] = useState<DeriveSelectiveDisclosureResponseDto | null>(
    null,
  );

  useEffect(() => {
    if (!data?.profile) return;
    setDisplayName(data.profile.displayName ?? "");
    setUsername(data.profile.username ?? "");
    setHeadline(data.profile.headline ?? "");
    setBio(data.profile.bio ?? "");
    setLinkedinUrl(data.profile.linkedinUrl ?? "");
    setWebsiteUrl(data.profile.websiteUrl ?? "");
    setLearnerDid(data.profile.learnerDid ?? "");
    setIsPublic(Boolean(data.profile.isPublic));
  }, [data?.profile]);

  function openDeriveModal(target: DeriveModalTarget) {
    setDeriveTarget(target);
    setSelectedPointers([]);
    setDerivedResult(null);
  }

  function closeDeriveModal() {
    setDeriveTarget(null);
    setSelectedPointers([]);
    setDerivedResult(null);
  }

  function togglePointer(pointer: string) {
    setSelectedPointers((prev) =>
      prev.includes(pointer) ? prev.filter((p) => p !== pointer) : [...prev, pointer],
    );
  }

  async function handleDeriveRedactedCopy() {
    if (!deriveTarget) return;
    setDeriving(true);
    try {
      const res = await deriveSelectiveDisclosureCredential(
        {
          kind: deriveTarget.kind,
          id: deriveTarget.id,
          selectivePointers: selectedPointers,
        },
        apiBaseUrl,
      );
      setDerivedResult(res);
      toast({
        title: "Redacted copy derived",
        description: `Revealed ${res.revealedPointers.length} optional field(s) alongside mandatory claims.`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Derivation failed",
        description: err instanceof Error ? err.message : "Unable to derive redacted copy.",
        variant: "error",
      });
    } finally {
      setDeriving(false);
    }
  }

  async function handleCopyDerivedJson() {
    if (!derivedResult) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(derivedResult.derivedCredential, null, 2));
      toast({ title: "Derived JSON-LD copied to clipboard", variant: "success" });
    } catch {
      toast({ title: "Unable to copy to clipboard", variant: "error" });
    }
  }

  function handleDownloadDerivedJson() {
    if (!derivedResult || !deriveTarget) return;
    const blob = new Blob([JSON.stringify(derivedResult.derivedCredential, null, 2)], {
      type: "application/vc+ld+json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `redacted-credential-${deriveTarget.id}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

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
          ...(captchaToken ? { captchaToken } : {}),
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
      if (turnstileSiteKey) {
        setCaptchaToken(null);
        setCaptchaResetSignal((prev) => prev + 1);
      }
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
          learnerDid: learnerDid.trim() || null,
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

  async function handleDeleteExternal(ext: LearnerExternalCredentialDto) {
    setDeletingExternalId(ext.id);
    try {
      await deleteExternalCredential(ext.id, apiBaseUrl);
      await mutate(
        (prev) =>
          prev
            ? {
                ...prev,
                externalCredentials: (prev.externalCredentials ?? []).filter(
                  (item) => item.id !== ext.id,
                ),
              }
            : prev,
        { revalidate: true },
      );
      toast({
        title: "External credential removed",
        description: ext.achievementName ?? ext.credentialUri,
        variant: "info",
      });
    } catch (err) {
      toast({
        title: "Delete failed",
        description: err instanceof Error ? err.message : "Unable to delete external credential.",
        variant: "error",
      });
    } finally {
      setDeletingExternalId(null);
    }
  }

  async function handleRevokeGrant(familyId: string, clientName: string) {
    setRevokingFamilyId(familyId);
    try {
      await revokeObv3OAuthGrant(familyId, apiBaseUrl);
      await grantsQuery.mutate();
      toast({
        title: "App access revoked",
        description: `${clientName} can no longer access your OB 3.0 Backpack API.`,
        variant: "info",
      });
    } catch (err) {
      toast({
        title: "Revocation failed",
        description: err instanceof Error ? err.message : "Unable to revoke app access.",
        variant: "error",
      });
    } finally {
      setRevokingFamilyId(null);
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
              <TurnstileWidget
                siteKey={turnstileSiteKey}
                onToken={setCaptchaToken}
                resetSignal={captchaResetSignal}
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
  const externalCredentials = data.externalCredentials ?? [];
  const connectedGrants = grantsQuery.data?.items ?? [];
  const publicUrlPath = profile.username ? `/p/${profile.username}` : null;

  return (
    <div className="mx-auto max-w-5xl space-y-8 py-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Learner Backpack</h1>
          <p className="mt-1 text-sm text-muted">
            Signed in as <span className="font-medium text-fg">{profile.email}</span>. Choose which
            verified credentials appear on your optional public portfolio, manage OB 3.0 connected
            apps, or share selectively redacted proofs.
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
        <section className="lg:col-span-5 space-y-6">
          <form
            onSubmit={handleSaveProfile}
            className="rounded-2xl border border-border bg-surface p-6 shadow-sm space-y-4"
          >
            <div className="flex items-center gap-2">
              <User className="h-4 w-4 text-brand" aria-hidden="true" />
              <h2 className="text-base font-semibold text-fg">
                Public Portfolio &amp; OB 3.0 Profile
              </h2>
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
              hint="3–63 lowercase letters, numbers, or hyphens."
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

            <Input
              label="Learner DID (Optional)"
              value={learnerDid}
              onChange={(e) => setLearnerDid(e.target.value)}
              placeholder="did:key:z6Mk... or did:web:example.com"
              hint="Optional Decentralized Identifier (DID) used to link credentials imported from compatible external platforms."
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
                  and DID are never exposed publicly.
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

          {/* Connected OB 3.0 Apps */}
          <div
            data-testid="backpack-connected-apps"
            className="rounded-2xl border border-border bg-surface p-6 shadow-sm space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Link2 className="h-4 w-4 text-brand" aria-hidden="true" />
                <h2 className="text-base font-semibold text-fg">
                  Connected OB 3.0 Apps ({connectedGrants.length})
                </h2>
              </div>
              <Badge variant="neutral">OAuth 2.0</Badge>
            </div>

            {connectedGrants.length === 0 ? (
              <p className="text-xs text-muted">
                No external Open Badges 3.0 wallets or LMS platforms are currently connected to your
                backpack.
              </p>
            ) : (
              <ul className="space-y-3">
                {connectedGrants.map((grant) => (
                  <li
                    key={grant.familyId}
                    className="rounded-xl border border-border bg-surface-elevated/50 p-3.5 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="text-sm font-semibold text-fg">{grant.clientName}</p>
                        <p className="break-all font-mono text-[11px] text-muted">
                          {grant.clientUri}
                        </p>
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {grant.scopes.map((scope) => (
                            <Badge key={scope} variant="neutral">
                              {shortenScopeLabel(scope)}
                            </Badge>
                          ))}
                        </div>
                        <p className="text-[11px] text-muted">
                          Connected {formatUtcDate(grant.createdAt)}
                          {grant.lastUsedAt
                            ? ` · Last used ${formatUtcDate(grant.lastUsedAt)}`
                            : ""}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        loading={revokingFamilyId === grant.familyId}
                        onClick={() => handleRevokeGrant(grant.familyId, grant.clientName)}
                      >
                        Revoke Access
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Earned & Imported Credentials */}
        <section className="lg:col-span-7 space-y-6">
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
                  const isRevoked = cred.effectiveStatus === "REVOKED" || cred.status === "REVOKED";
                  const isSuspended =
                    !isRevoked &&
                    (cred.effectiveStatus === "SUSPENDED" || cred.status === "SUSPENDED");
                  const isNotYetValid =
                    !isRevoked && !isSuspended && cred.effectiveStatus === "NOT_YET_VALID";
                  const isExpired =
                    !isRevoked &&
                    !isSuspended &&
                    !isNotYetValid &&
                    cred.effectiveStatus === "EXPIRED";
                  const isContained = isRevoked || isSuspended || isNotYetValid;
                  const statusLabel = isRevoked
                    ? "REVOKED"
                    : isSuspended
                      ? "SUSPENDED"
                      : isNotYetValid
                        ? "NOT YET VALID"
                        : isExpired
                          ? "EXPIRED"
                          : "VERIFIED";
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
                              variant={
                                isRevoked
                                  ? "danger"
                                  : isSuspended || isNotYetValid || isExpired
                                    ? "warning"
                                    : "success"
                              }
                            >
                              {statusLabel}
                            </Badge>
                            {cred.cryptosuite === "ecdsa-sd-2023" && (
                              <Badge variant="neutral">Privacy-Preserving</Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted">
                            Issued by <span className="font-medium text-fg">{cred.issuerName}</span>{" "}
                            · {formatUtcDate(cred.issuedAt)}
                          </p>
                          <p className="line-clamp-2 text-xs text-muted">
                            {cred.achievementDescription}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {cred.canDeriveSelectiveDisclosure && !isContained && (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              data-testid={`share-redacted-${cred.id}`}
                              onClick={() =>
                                openDeriveModal({
                                  kind: "credify",
                                  id: cred.id,
                                  title: cred.achievementName,
                                  disclosablePointers: cred.disclosablePointers ?? [],
                                })
                              }
                            >
                              <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                              Share Redacted Copy
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant={cred.isVisible && !isContained ? "primary" : "secondary"}
                            loading={togglingCredId === cred.id}
                            disabled={isContained}
                            title={
                              isRevoked
                                ? "Revoked credentials are excluded from public portfolios"
                                : isSuspended
                                  ? "Suspended credentials are excluded from public portfolios"
                                  : isNotYetValid
                                    ? "Scheduled credentials are excluded from public portfolios until they become active"
                                    : cred.isVisible
                                      ? "Hide from public portfolio"
                                      : "Show on public portfolio"
                            }
                            onClick={() => handleToggleVisibility(cred)}
                          >
                            {cred.isVisible && !isContained ? (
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
                          {(() => {
                            const safePortalUrl =
                              sanitizeExternalUrl(cred.portalUrl) ??
                              `/c/${encodeURIComponent(cred.id)}`;
                            return (
                              <a
                                href={safePortalUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-fg hover:border-brand hover:text-brand"
                              >
                                Open
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </a>
                            );
                          })()}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Imported External Credentials */}
          <div
            data-testid="backpack-external-credentials"
            className="rounded-2xl border border-border bg-surface p-6 shadow-sm space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Globe className="h-4 w-4 text-brand" aria-hidden="true" />
                <h2 className="text-base font-semibold text-fg">
                  Imported External Credentials ({externalCredentials.length})
                </h2>
              </div>
              <Badge variant="neutral">Open Badges 3.0</Badge>
            </div>

            {externalCredentials.length === 0 ? (
              <p className="text-xs text-muted">
                Verified Open Badges 3.0 credentials imported from external organizations or
                connected learning platforms will appear here.
              </p>
            ) : (
              <ul className="space-y-3">
                {externalCredentials.map((ext) => (
                  <li
                    key={ext.id}
                    className="rounded-xl border border-border bg-surface-elevated/50 p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-fg">
                            {ext.achievementName ?? "External Open Badge Credential"}
                          </p>
                          <Badge variant="neutral">External issuer</Badge>
                          <Badge variant={ext.recipientVerified ? "success" : "warning"}>
                            {ext.recipientVerified ? "Verified email" : "External email"}
                          </Badge>
                          {ext.cryptosuite === "ecdsa-sd-2023" && (
                            <Badge variant="neutral">Privacy-Preserving</Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted">
                          Issuer:{" "}
                          <span className="font-medium text-fg">
                            {ext.issuerName ?? ext.issuerId}
                          </span>
                          {ext.validFrom ? ` · ${formatUtcDate(ext.validFrom)}` : ""}
                        </p>
                        <p className="break-all font-mono text-[11px] text-muted">
                          {ext.credentialUri}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {ext.canDeriveSelectiveDisclosure && (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              openDeriveModal({
                                kind: "external",
                                id: ext.id,
                                title: ext.achievementName ?? "External Credential",
                                disclosablePointers: ext.disclosablePointers,
                              })
                            }
                          >
                            <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                            Share Redacted Copy
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="danger"
                          loading={deletingExternalId === ext.id}
                          onClick={() => handleDeleteExternal(ext)}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Delete
                        </Button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      {/* Selective Disclosure ("Share Redacted Copy") Modal */}
      <Dialog
        open={Boolean(deriveTarget)}
        onClose={closeDeriveModal}
        title={`Share Redacted Copy — ${deriveTarget?.title ?? ""}`}
        description="Choose which optional details to share in your privacy-preserving copy. Core identity, credential title, and verification status stay included while unselected fields remain hidden."
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4">
          {deriveTarget && deriveTarget.disclosablePointers.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted">
                Optional Details to Include ({selectedPointers.length}/
                {deriveTarget.disclosablePointers.length} selected)
              </p>
              <div className="max-h-48 overflow-y-auto rounded-xl border border-border bg-bg p-3 space-y-2">
                {deriveTarget.disclosablePointers.map((pointer) => (
                  <label
                    key={pointer}
                    className="flex items-center gap-2.5 text-xs text-fg cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={selectedPointers.includes(pointer)}
                      onChange={() => togglePointer(pointer)}
                      className="h-4 w-4 rounded border-border accent-brand"
                    />
                    <span>{formatDisclosableFieldLabel(pointer)}</span>
                  </label>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted">
              Only core details are present on this credential. You can still generate a verifiable
              privacy-preserving copy without exposing your private verification key.
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={closeDeriveModal}>
              Close
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={deriving}
              onClick={handleDeriveRedactedCopy}
            >
              <Shield className="h-4 w-4" aria-hidden="true" />
              Derive Redacted Copy
            </Button>
          </div>

          {derivedResult && (
            <div className="space-y-2 border-t border-border pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-fg">
                  Derived Verifiable Credential ({derivedResult.cryptosuite})
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={handleCopyDerivedJson}
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy JSON-LD
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={handleDownloadDerivedJson}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    Download
                  </Button>
                </div>
              </div>
              <pre
                data-testid="derived-credential-json"
                className="max-h-56 overflow-auto rounded-xl border border-border bg-bg p-3 font-mono text-[11px] text-fg"
              >
                {JSON.stringify(derivedResult.derivedCredential, null, 2)}
              </pre>
            </div>
          )}
        </div>
      </Dialog>

      {/* Delete Profile Confirmation Dialog */}
      <Dialog
        open={deleteDialogOpen}
        onClose={() => setDeleteDialogOpen(false)}
        title="Delete Learner Backpack Profile?"
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">
            This removes your public portfolio handle, clears your profile metadata and DID, removes
            imported external credentials, revokes all connected OB 3.0 apps, and signs you out
            immediately. Your underlying verified credentials issued by organizations are never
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

export function BackpackClient({ hasLearnerSession }: { hasLearnerSession: boolean }) {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-4xl space-y-4 py-8">
          <div className="h-8 w-56 animate-pulse rounded-lg bg-surface-elevated" />
          <div className="h-64 animate-pulse rounded-2xl border border-border bg-surface" />
        </div>
      }
    >
      <BackpackInner hasLearnerSession={hasLearnerSession} />
    </Suspense>
  );
}
