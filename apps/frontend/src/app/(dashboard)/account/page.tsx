"use client";

import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { CheckCircle2, Laptop, Lock, Mail, ShieldCheck, Trash2, Upload, User } from "lucide-react";
import {
  ALLOWED_AVATAR_MIME_TYPES,
  MAX_AVATAR_UPLOAD_BYTES,
  type AllowedAvatarMimeType,
} from "@credify/helpers";
import {
  ApiError,
  Badge,
  Button,
  Dialog,
  ErrorReferenceBadge,
  Input,
  UserAvatar,
  changeMyPassword,
  removeMyAvatar,
  resendVerificationEmail,
  revokeMySession,
  revokeOtherSessions,
  updateMyProfile,
  uploadMyAvatar,
  useAccountSecurity,
  useToast,
  useVariables,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";

type AccountTabKey = "profile" | "security" | "sessions";

function parseAccountTab(raw: string | null): AccountTabKey {
  if (raw === "security" || raw === "sessions") {
    return raw;
  }
  return "profile";
}

function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  return parsed.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatProviderName(provider: string): string {
  const lower = provider.toLowerCase();
  if (lower === "google") return "Google";
  if (lower === "github") return "GitHub";
  if (lower === "oidc" || lower === "generic-oidc") return "Single Sign-On (OIDC)";
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Could not read selected file."));
        return;
      }
      resolve(reader.result);
    };
    reader.onerror = () => reject(new Error("Failed to read selected file."));
    reader.readAsDataURL(file);
  });
}

function AccountPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();
  const { user, refreshSession } = useTenant();

  const activeTab = useMemo(() => parseAccountTab(searchParams.get("tab")), [searchParams]);
  const securityQuery = useAccountSecurity(true);

  // Profile form state
  const [displayName, setDisplayName] = useState(user.name);
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [removingAvatar, setRemovingAvatar] = useState(false);
  const [resendingVerification, setResendingVerification] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  // Password form state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [savingPassword, setSavingPassword] = useState(false);

  // Sessions state
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);
  const [revokeOthersOpen, setRevokeOthersOpen] = useState(false);
  const [revokingOthers, setRevokingOthers] = useState(false);

  useEffect(() => {
    setDisplayName(user.name);
  }, [user.name]);

  const hasPassword = securityQuery.data?.hasPassword ?? user.hasPassword ?? true;
  const isVerified = user.emailVerifiedAt !== null;
  const sessions = securityQuery.data?.sessions ?? [];
  const hasCurrentSession = sessions.some((session) => session.isCurrent);
  const otherSessionCount = sessions.filter((session) => !session.isCurrent).length;
  const oauthIdentities = securityQuery.data?.oauthIdentities ?? [];

  function switchTab(nextTab: AccountTabKey) {
    const target = nextTab === "profile" ? "/account" : `/account?tab=${nextTab}`;
    router.replace(target);
    if (nextTab === "security" || nextTab === "sessions") {
      void securityQuery.mutate();
    }
  }

  function handleTabListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const order: readonly AccountTabKey[] = ["profile", "security", "sessions"];
    const currentIndex = order.indexOf(activeTab);
    let nextTab: AccountTabKey | null = null;
    if (event.key === "ArrowRight") {
      nextTab = order[(currentIndex + 1) % order.length]!;
    } else if (event.key === "ArrowLeft") {
      nextTab = order[(currentIndex - 1 + order.length) % order.length]!;
    } else if (event.key === "Home") {
      nextTab = order[0]!;
    } else if (event.key === "End") {
      nextTab = order[order.length - 1]!;
    }
    if (!nextTab) {
      return;
    }
    event.preventDefault();
    switchTab(nextTab);
    document.getElementById(`account-tab-${nextTab}`)?.focus();
  }

  async function handleSaveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = displayName.trim();
    if (trimmed.length < 1 || trimmed.length > 120) {
      toast({
        title: "Invalid display name",
        description: "Name must be between 1 and 120 characters.",
        variant: "error",
      });
      return;
    }

    setSavingProfile(true);
    try {
      await updateMyProfile({ name: trimmed }, apiBaseUrl);
      await refreshSession();
      toast({
        title: "Profile updated",
        description: `Your display name is now "${trimmed}".`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not update profile",
        description: err instanceof ApiError ? err.message : "Please try again.",
        variant: "error",
        ...(err instanceof ApiError && err.requestId ? { referenceId: err.requestId } : {}),
      });
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleAvatarFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) {
      return;
    }

    if (!(ALLOWED_AVATAR_MIME_TYPES as readonly string[]).includes(file.type)) {
      toast({
        title: "Unsupported image format",
        description: "Please choose a PNG, JPEG, or WebP image.",
        variant: "error",
      });
      return;
    }

    if (file.size > MAX_AVATAR_UPLOAD_BYTES) {
      toast({
        title: "Image too large",
        description: "Profile photos must be 2 MB or smaller.",
        variant: "error",
      });
      return;
    }

    setUploadingAvatar(true);
    try {
      const imageBase64 = await readFileAsBase64(file);
      await uploadMyAvatar(
        { mimeType: file.type as AllowedAvatarMimeType, imageBase64 },
        apiBaseUrl,
      );
      await refreshSession();
      toast({
        title: "Profile photo updated",
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not upload photo",
        description: err instanceof ApiError ? err.message : "Please try a different image.",
        variant: "error",
        ...(err instanceof ApiError && err.requestId ? { referenceId: err.requestId } : {}),
      });
    } finally {
      setUploadingAvatar(false);
    }
  }

  async function handleRemoveAvatar() {
    setRemovingAvatar(true);
    try {
      await removeMyAvatar(apiBaseUrl);
      await refreshSession();
      toast({
        title: "Profile photo removed",
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not remove photo",
        description: err instanceof ApiError ? err.message : "Please try again.",
        variant: "error",
        ...(err instanceof ApiError && err.requestId ? { referenceId: err.requestId } : {}),
      });
    } finally {
      setRemovingAvatar(false);
    }
  }

  async function handleResendVerification() {
    setResendingVerification(true);
    try {
      const res = await resendVerificationEmail(apiBaseUrl);
      if (res.alreadyVerified) {
        await Promise.all([refreshSession(), securityQuery.mutate()]);
      }
      toast({
        title: res.alreadyVerified ? "Email already verified" : "Verification email sent",
        description: res.alreadyVerified
          ? "Your email address is already verified."
          : `Check ${user.email} for your verification link.`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not resend verification email",
        description: err instanceof ApiError ? err.message : "Please try again shortly.",
        variant: "error",
        ...(err instanceof ApiError && err.requestId ? { referenceId: err.requestId } : {}),
      });
    } finally {
      setResendingVerification(false);
    }
  }

  async function handleChangePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordError(null);

    if (hasPassword && currentPassword.length === 0) {
      setPasswordError("Enter your current password.");
      return;
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      setPasswordError("New password must be between 8 and 128 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }
    if (hasPassword && newPassword === currentPassword) {
      setPasswordError("New password must be different from your current password.");
      return;
    }

    setSavingPassword(true);
    try {
      const result = await changeMyPassword(
        {
          ...(hasPassword ? { currentPassword } : {}),
          newPassword,
        },
        apiBaseUrl,
      );
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      await Promise.all([refreshSession(), securityQuery.mutate()]);
      toast({
        title: result.action === "set" ? "Password set" : "Password updated",
        description:
          result.revokedOtherSessions > 0
            ? `Signed out ${result.revokedOtherSessions} other active session${result.revokedOtherSessions === 1 ? "" : "s"}.`
            : "Your current browser remains signed in.",
        variant: "success",
      });
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "Could not update password.";
      setPasswordError(message);
      toast({
        title: "Password update failed",
        description: message,
        variant: "error",
        ...(err instanceof ApiError && err.requestId ? { referenceId: err.requestId } : {}),
      });
    } finally {
      setSavingPassword(false);
    }
  }

  async function handleRevokeSession(sessionId: string) {
    setRevokingSessionId(sessionId);
    try {
      await revokeMySession(sessionId, apiBaseUrl);
      await securityQuery.mutate();
      toast({
        title: "Session revoked",
        description: "That device will need to sign in again.",
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not revoke session",
        description: err instanceof ApiError ? err.message : "Please try again.",
        variant: "error",
        ...(err instanceof ApiError && err.requestId ? { referenceId: err.requestId } : {}),
      });
    } finally {
      setRevokingSessionId(null);
    }
  }

  async function handleRevokeOtherSessions() {
    setRevokingOthers(true);
    try {
      const result = await revokeOtherSessions(apiBaseUrl);
      setRevokeOthersOpen(false);
      await securityQuery.mutate();
      toast({
        title: "Signed out other devices",
        description: `Revoked ${result.revokedCount} other active session${result.revokedCount === 1 ? "" : "s"}.`,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Could not sign out other devices",
        description: err instanceof ApiError ? err.message : "Please try again.",
        variant: "error",
        ...(err instanceof ApiError && err.requestId ? { referenceId: err.requestId } : {}),
      });
    } finally {
      setRevokingOthers(false);
    }
  }

  const tabs: ReadonlyArray<{ id: AccountTabKey; label: string; icon: typeof User }> = [
    { id: "profile", label: "Profile", icon: User },
    { id: "security", label: "Password & Security", icon: Lock },
    { id: "sessions", label: "Active Sessions", icon: Laptop },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted">
            Personal Account
          </p>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Account Settings</h1>
          <p className="text-sm text-muted">
            Manage your personal profile, password, and active web login sessions across all
            organizations.
          </p>
        </div>
        <Link
          href="/settings"
          className="text-xs font-medium text-brand hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          Looking for organization or workspace settings?
        </Link>
      </div>

      {/* Accessible Tablist */}
      <div
        role="tablist"
        aria-label="Account settings sections"
        onKeyDown={handleTabListKeyDown}
        className="flex flex-wrap gap-1 border-b border-border pb-2"
      >
        {tabs.map(({ id, label, icon: Icon }) => {
          const selected = activeTab === id;
          return (
            <button
              key={id}
              id={`account-tab-${id}`}
              type="button"
              role="tab"
              tabIndex={selected ? 0 : -1}
              aria-selected={selected}
              aria-controls={selected ? `account-panel-${id}` : undefined}
              data-testid={`account-tab-${id}`}
              onClick={() => switchTab(id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors cursor-pointer ${
                selected
                  ? "bg-brand/10 text-brand"
                  : "text-muted hover:bg-surface-elevated hover:text-fg"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{label}</span>
              {id === "sessions" && sessions.length > 0 ? (
                <span className="rounded-full bg-surface-elevated px-2 py-0.5 text-xs text-muted">
                  {sessions.length}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Tab 1: Profile & Avatar */}
      {activeTab === "profile" ? (
        <section
          id="account-panel-profile"
          role="tabpanel"
          aria-labelledby="account-tab-profile"
          className="space-y-6"
        >
          {/* Avatar Card */}
          <div className="rounded-2xl border border-border bg-surface p-6 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-fg">Profile Photo</h2>
              <p className="text-xs text-muted">
                PNG, JPEG, or WebP up to 2 MB. Shown in your account menu across all workspaces.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <UserAvatar name={user.name} avatarUrl={user.avatarUrl} size="lg" />
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => void handleAvatarFileChange(e)}
                  data-testid="account-avatar-input"
                  aria-label="Upload profile photo"
                  className="sr-only"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={uploadingAvatar}
                  onClick={() => avatarInputRef.current?.click()}
                  data-testid="account-avatar-upload-btn"
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>{user.avatarUrl ? "Replace photo" : "Upload photo"}</span>
                </Button>
                {user.avatarUrl ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    loading={removingAvatar}
                    onClick={() => void handleRemoveAvatar()}
                    data-testid="account-avatar-remove-btn"
                  >
                    <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                    <span className="text-danger">Remove photo</span>
                  </Button>
                ) : null}
              </div>
            </div>
          </div>

          {/* Personal Details Card */}
          <div className="rounded-2xl border border-border bg-surface p-6 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-fg">Personal Information</h2>
              <p className="text-xs text-muted">
                Update how your name appears in the dashboard and audit logs.
              </p>
            </div>

            <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-4 max-w-xl">
              <Input
                label="Display name"
                required
                maxLength={120}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                data-testid="account-name-input"
              />

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="account-email-readonly" className="text-sm font-medium text-fg">
                    Email address
                  </label>
                  <Badge variant={isVerified ? "success" : "warning"}>
                    {isVerified ? "Verified" : "Unverified"}
                  </Badge>
                </div>
                <input
                  id="account-email-readonly"
                  type="email"
                  value={user.email}
                  readOnly
                  disabled
                  className="w-full rounded-lg border border-border bg-surface-elevated px-3 py-2 text-sm text-muted cursor-not-allowed"
                />
                {!isVerified ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <p className="text-xs text-muted">
                      Verify your email to unlock live external recipient delivery and LIVE API
                      keys.
                    </p>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      loading={resendingVerification}
                      onClick={() => void handleResendVerification()}
                    >
                      <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Resend verification email</span>
                    </Button>
                  </div>
                ) : null}
              </div>

              <div className="pt-2">
                <Button
                  type="submit"
                  loading={savingProfile}
                  data-testid="account-save-profile-btn"
                >
                  Save profile
                </Button>
              </div>
            </form>
          </div>
        </section>
      ) : null}

      {/* Tab 2: Password & Security */}
      {activeTab === "security" ? (
        <section
          id="account-panel-security"
          role="tabpanel"
          aria-labelledby="account-tab-security"
          className="space-y-6"
        >
          <div className="rounded-2xl border border-border bg-surface p-6 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-fg">
                {hasPassword ? "Update Password" : "Set a Password"}
              </h2>
              <p className="text-xs text-muted">
                {hasPassword
                  ? "Use 8–128 characters. Updating your password keeps this browser signed in and signs out all other active web sessions."
                  : "Your account currently signs in via SSO. Set an 8–128 character password to also enable email and password sign-in."}
              </p>
            </div>

            <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-4 max-w-xl">
              {passwordError ? (
                <div
                  role="alert"
                  data-testid="account-password-error"
                  className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
                >
                  {passwordError}
                </div>
              ) : null}

              {hasPassword ? (
                <Input
                  label="Current password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  data-testid="account-current-password-input"
                />
              ) : null}

              <Input
                label="New password"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                maxLength={128}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                hint="8–128 characters."
                data-testid="account-new-password-input"
              />

              <Input
                label="Confirm new password"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                maxLength={128}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                data-testid="account-confirm-password-input"
              />

              <div className="pt-1">
                <Button
                  type="submit"
                  loading={savingPassword}
                  data-testid="account-save-password-btn"
                >
                  {hasPassword ? "Update password" : "Set password"}
                </Button>
              </div>
            </form>
          </div>

          {/* Connected Sign-In Methods */}
          <div className="rounded-2xl border border-border bg-surface p-6 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-fg">Connected Sign-In Methods</h2>
              <p className="text-xs text-muted">
                External OAuth / SSO identities linked to your personal account.
              </p>
            </div>

            {securityQuery.isLoading ? (
              <p className="text-sm text-muted">Loading connected sign-in methods…</p>
            ) : securityQuery.error ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger"
              >
                <div className="space-y-1">
                  <p>Failed to load connected sign-in methods: {securityQuery.error.message}</p>
                  {securityQuery.error.requestId ? (
                    <ErrorReferenceBadge referenceId={securityQuery.error.requestId} />
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void securityQuery.mutate()}
                >
                  Retry
                </Button>
              </div>
            ) : oauthIdentities.length === 0 ? (
              <p className="text-sm text-muted">
                No external OAuth providers are connected yet. Sign in with a configured SSO
                provider matching your verified email to link it automatically.
              </p>
            ) : (
              <div className="space-y-2.5">
                {oauthIdentities.map((identity) => (
                  <div
                    key={identity.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-elevated/40 px-4 py-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <ShieldCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-fg">
                          {formatProviderName(identity.provider)}
                        </p>
                        <p className="truncate text-xs text-muted">
                          {identity.email ?? identity.displayName ?? "Linked account"} · Connected{" "}
                          {formatDateTime(identity.createdAt)}
                        </p>
                      </div>
                    </div>
                    <Badge variant="success">Connected</Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      ) : null}

      {/* Tab 3: Active Sessions */}
      {activeTab === "sessions" ? (
        <section
          id="account-panel-sessions"
          role="tabpanel"
          aria-labelledby="account-tab-sessions"
          className="rounded-2xl border border-border bg-surface p-6 space-y-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-fg">Active Web Login Sessions</h2>
              <p className="text-xs text-muted">
                Devices currently signed in with a refresh session. MCP OAuth client integrations
                are managed separately.
              </p>
            </div>
            {hasCurrentSession && otherSessionCount > 0 ? (
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => setRevokeOthersOpen(true)}
                data-testid="account-revoke-other-sessions-btn"
              >
                Sign out other devices ({otherSessionCount})
              </Button>
            ) : null}
          </div>

          {securityQuery.isLoading ? (
            <p className="text-sm text-muted">Loading active sessions…</p>
          ) : securityQuery.error ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger"
            >
              <div className="space-y-1">
                <p>Failed to load active sessions: {securityQuery.error.message}</p>
                {securityQuery.error.requestId ? (
                  <ErrorReferenceBadge referenceId={securityQuery.error.requestId} />
                ) : null}
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void securityQuery.mutate()}
              >
                Retry
              </Button>
            </div>
          ) : sessions.length === 0 ? (
            <p className="text-sm text-muted">No active refresh sessions found.</p>
          ) : (
            <div className="space-y-3" data-testid="account-sessions-list">
              {sessions.map((session) => (
                <div
                  key={session.id}
                  data-testid={`account-session-row-${session.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-elevated/40 px-4 py-3.5"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <Laptop className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-medium text-fg">{session.deviceSummary}</p>
                        {session.isCurrent ? (
                          <Badge variant="success">
                            <span className="inline-flex items-center gap-1">
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              This device
                            </span>
                          </Badge>
                        ) : null}
                      </div>
                      <p className="text-xs text-muted">
                        IP: <span className="font-mono">{session.ipAddress ?? "Unknown"}</span> ·
                        Signed in {formatDateTime(session.createdAt)} · Expires{" "}
                        {formatDateTime(session.expiresAt)}
                      </p>
                    </div>
                  </div>

                  {!session.isCurrent ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      loading={revokingSessionId === session.id}
                      onClick={() => void handleRevokeSession(session.id)}
                      data-testid={`account-revoke-session-${session.id}`}
                    >
                      <span className="text-danger">Revoke</span>
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {/* Confirmation Dialog for Sign Out Other Devices */}
      <Dialog
        open={revokeOthersOpen}
        onClose={() => setRevokeOthersOpen(false)}
        title="Sign out other devices?"
        description="This immediately revokes all other active web refresh sessions on your account. Your current browser will stay signed in."
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={() => setRevokeOthersOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={revokingOthers}
            onClick={() => void handleRevokeOtherSessions()}
            data-testid="confirm-revoke-other-sessions-btn"
          >
            Sign out other devices
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

export default function AccountPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading account settings…</p>}>
      <AccountPageContent />
    </Suspense>
  );
}
