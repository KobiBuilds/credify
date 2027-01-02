"use client";

import {
  Suspense,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useState,
} from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  Award,
  Building2,
  KeyRound,
  Palette,
  Trash2,
  Upload,
} from "lucide-react";
import {
  ApiError,
  BRAND_HEX_COLOR_REGEX,
  Badge,
  Button,
  Dialog,
  Input,
  SLUG_REGEX,
  deleteOrganization,
  deleteWorkspace,
  updateOrgBranding,
  updateOrganization,
  updateWorkspace,
  uploadOrganizationLogo,
  useOrgBranding,
  useToast,
  useVariables,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";
import { EndorsementsSettingsSection } from "../../../components/endorsements-settings-section";
import { RuntimeStatusCard } from "../../../components/runtime-status-card";
import { SigningKeysSection } from "../../../components/signing-keys-section";
import { isLoopbackOriginUrl, sanitizeExternalUrl } from "../../../lib/navigation";

const MAX_LOGO_FILE_BYTES = 2 * 1024 * 1024;

type SettingsTabKey = "brand" | "workspace" | "keys" | "endorsements" | "diagnostics";

interface SettingsTabDef {
  id: SettingsTabKey;
  label: string;
  icon: typeof Palette;
}

function SettingsPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiBaseUrl, mainUrl, showRuntimeDiagnostics } = useVariables();
  const { toast } = useToast();
  const { activeOrg, activeWorkspace, refreshSession } = useTenant();

  const isOrgOwner = activeOrg.role === "OWNER";
  const isOrgAdmin = activeOrg.role === "OWNER" || activeOrg.role === "ADMIN";
  const canViewSigningKeys =
    activeOrg.role === "OWNER" || activeOrg.role === "ADMIN" || activeOrg.role === "MEMBER";
  const isWorkspaceAdmin =
    isOrgAdmin || activeWorkspace.role === "OWNER" || activeWorkspace.role === "ADMIN";
  const effectiveWorkspaceRole = activeWorkspace.role ?? activeOrg.role;
  const canIssueEndorsements =
    isOrgAdmin ||
    effectiveWorkspaceRole === "OWNER" ||
    effectiveWorkspaceRole === "ADMIN" ||
    effectiveWorkspaceRole === "MEMBER";
  const isLastWorkspace = activeOrg.workspaces.length <= 1;

  const tabs = useMemo<SettingsTabDef[]>(() => {
    const items: SettingsTabDef[] = [
      { id: "brand", label: "Brand Kit", icon: Palette },
      { id: "workspace", label: "Workspace", icon: Building2 },
    ];
    if (canViewSigningKeys) {
      items.push({ id: "keys", label: "Signing Keys", icon: KeyRound });
    }
    items.push({ id: "endorsements", label: "Endorsements", icon: Award });
    if (showRuntimeDiagnostics === true) {
      items.push({ id: "diagnostics", label: "Diagnostics", icon: Activity });
    }
    return items;
  }, [canViewSigningKeys, showRuntimeDiagnostics]);

  const activeTab = useMemo<SettingsTabKey>(() => {
    const raw = searchParams.get("tab");
    if (raw && tabs.some((t) => t.id === raw)) {
      return raw as SettingsTabKey;
    }
    return "brand";
  }, [searchParams, tabs]);

  function switchTab(nextTab: SettingsTabKey) {
    const target = nextTab === "brand" ? "/settings" : `/settings?tab=${nextTab}`;
    router.replace(target, { scroll: false });
  }

  function handleTabListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const currentIndex = tabs.findIndex((t) => t.id === activeTab);
    if (currentIndex < 0) return;
    let nextTab: SettingsTabKey | null = null;
    if (event.key === "ArrowRight") {
      nextTab = tabs[(currentIndex + 1) % tabs.length]!.id;
    } else if (event.key === "ArrowLeft") {
      nextTab = tabs[(currentIndex - 1 + tabs.length) % tabs.length]!.id;
    } else if (event.key === "Home") {
      nextTab = tabs[0]!.id;
    } else if (event.key === "End") {
      nextTab = tabs[tabs.length - 1]!.id;
    }
    if (!nextTab) return;
    event.preventDefault();
    switchTab(nextTab);
    document.getElementById(`settings-tab-${nextTab}`)?.focus();
  }

  const brandingQuery = useOrgBranding(activeOrg.id, true);
  const canHideCredifyBranding = brandingQuery.data?.branding?.canHideCredifyBranding ?? true;

  // Organization Profile & Brand Kit state
  const [orgName, setOrgName] = useState(activeOrg.name);
  const [orgSlug, setOrgSlug] = useState(activeOrg.slug);
  const [orgLogoUrl, setOrgLogoUrl] = useState(activeOrg.logoUrl ?? "");
  const [brandColor, setBrandColor] = useState("#0F766E");
  const [faviconUrl, setFaviconUrl] = useState("");
  const [issuerWebsiteUrl, setIssuerWebsiteUrl] = useState("");
  const [portalSupportEmail, setPortalSupportEmail] = useState("");
  const [portalFooterText, setPortalFooterText] = useState("");
  const [linkedinOrganizationId, setLinkedinOrganizationId] = useState("");
  const [hideCredifyBranding, setHideCredifyBranding] = useState(false);
  const [savingOrg, setSavingOrg] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);

  // Workspace Settings state
  const [wsName, setWsName] = useState(activeWorkspace.name);
  const [wsSlug, setWsSlug] = useState(activeWorkspace.slug);
  const [savingWs, setSavingWs] = useState(false);

  // Delete Workspace modal
  const [deleteWsOpen, setDeleteWsOpen] = useState(false);
  const [deletingWs, setDeletingWs] = useState(false);

  // Delete Organization modal (OWNER-only)
  const [deleteOrgOpen, setDeleteOrgOpen] = useState(false);
  const [confirmOrgSlug, setConfirmOrgSlug] = useState("");
  const [deletingOrg, setDeletingOrg] = useState(false);

  useEffect(() => {
    setOrgName(activeOrg.name);
    setOrgSlug(activeOrg.slug);
    setOrgLogoUrl(activeOrg.logoUrl ?? "");
  }, [activeOrg]);

  useEffect(() => {
    const b = brandingQuery.data?.branding;
    if (b) {
      setBrandColor(b.brandPrimaryColor || "#0F766E");
      if (b.logoUrl) {
        setOrgLogoUrl(b.logoUrl);
      }
      setFaviconUrl(b.faviconUrl ?? "");
      setIssuerWebsiteUrl(b.issuerWebsiteUrl ?? "");
      setPortalSupportEmail(b.portalSupportEmail ?? "");
      setPortalFooterText(b.portalFooterText ?? "");
      setLinkedinOrganizationId(b.linkedinOrganizationId ?? "");
      setHideCredifyBranding(b.hideCredifyBranding);
    }
  }, [brandingQuery.data]);

  useEffect(() => {
    setWsName(activeWorkspace.name);
    setWsSlug(activeWorkspace.slug);
  }, [activeWorkspace]);

  const allowLoopbackHttp = isLoopbackOriginUrl(mainUrl) || isLoopbackOriginUrl(apiBaseUrl);
  const persistedLogoUrl =
    brandingQuery.data !== undefined ? brandingQuery.data.branding.logoUrl : activeOrg.logoUrl;
  const safeLogoPreviewUrl = sanitizeExternalUrl(persistedLogoUrl, {
    allowRelativePaths: ["/api/public/", "/api/storage/public/"],
    allowLoopbackHttp,
  });

  async function handleLogoFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_LOGO_FILE_BYTES) {
      toast({
        title: "Logo file is too large",
        description: "Please upload a PNG or SVG logo up to 2 MB.",
        variant: "error",
      });
      return;
    }

    const isSvg = file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg");
    const isPng = file.type === "image/png" || file.name.toLowerCase().endsWith(".png");
    if (!isSvg && !isPng) {
      toast({
        title: "Unsupported logo format",
        description: "Upload a PNG or SVG file.",
        variant: "error",
      });
      return;
    }

    setUploadingLogo(true);
    try {
      let payload: { pngBase64?: string; svg?: string };
      if (isSvg) {
        payload = { svg: await file.text() };
      } else {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = "";
        for (let i = 0; i < bytes.length; i += 1) {
          binary += String.fromCharCode(bytes[i]!);
        }
        payload = { pngBase64: btoa(binary) };
      }
      const res = await uploadOrganizationLogo(activeOrg.id, payload, apiBaseUrl);
      setOrgLogoUrl(res.branding.logoUrl ?? "");
      await Promise.all([brandingQuery.mutate(), refreshSession()]);
      toast({
        title: "Organization logo uploaded",
        description: "All Certificate & Badge designs with an Org Logo slot will use this logo.",
        variant: "success",
      });
    } catch (err) {
      toast({
        title: "Failed to upload logo",
        description: err instanceof ApiError ? err.message : "Logo upload failed.",
        variant: "error",
      });
    } finally {
      setUploadingLogo(false);
    }
  }

  async function handleSaveOrg(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedSlug = orgSlug.trim().toLowerCase();
    if (!SLUG_REGEX.test(normalizedSlug)) {
      toast({
        title: "Invalid organization slug",
        description: "Slug must be 3-63 lowercase letters, numbers, or hyphens.",
        variant: "error",
      });
      return;
    }

    const normalizedBrandColor = brandColor.trim();
    if (normalizedBrandColor && !BRAND_HEX_COLOR_REGEX.test(normalizedBrandColor)) {
      toast({
        title: "Invalid brand color",
        description: "Brand primary color must be a #RRGGBB hex value.",
        variant: "error",
      });
      return;
    }

    setSavingOrg(true);
    try {
      await updateOrganization(
        activeOrg.id,
        {
          name: orgName.trim(),
          slug: normalizedSlug,
        },
        apiBaseUrl,
      );
      await updateOrgBranding(
        activeOrg.id,
        {
          logoUrl: orgLogoUrl.trim() || null,
          brandPrimaryColor: normalizedBrandColor || null,
          faviconUrl: faviconUrl.trim() || null,
          issuerWebsiteUrl: issuerWebsiteUrl.trim() || null,
          portalSupportEmail: portalSupportEmail.trim() || null,
          portalFooterText: portalFooterText.trim() || null,
          linkedinOrganizationId: linkedinOrganizationId.trim() || null,
          ...(canHideCredifyBranding ? { hideCredifyBranding } : {}),
        },
        apiBaseUrl,
      );
      await Promise.all([brandingQuery.mutate(), refreshSession()]);
      toast({ title: "Organization profile & brand kit saved", variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to save organization",
        description: err instanceof ApiError ? err.message : "Update failed.",
        variant: "error",
        ...(err instanceof ApiError && err.statusCode === 402
          ? { action: { label: "View Billing", href: "/billing?tab=plans" } }
          : {}),
      });
    } finally {
      setSavingOrg(false);
    }
  }

  async function handleSaveWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedSlug = wsSlug.trim().toLowerCase();
    if (!SLUG_REGEX.test(normalizedSlug)) {
      toast({
        title: "Invalid workspace slug",
        description: "Slug must be 3-63 lowercase letters, numbers, or hyphens.",
        variant: "error",
      });
      return;
    }

    setSavingWs(true);
    try {
      await updateWorkspace(
        activeOrg.id,
        activeWorkspace.id,
        {
          name: wsName.trim(),
          slug: normalizedSlug,
        },
        apiBaseUrl,
      );
      await refreshSession();
      toast({ title: "Workspace settings saved", variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to save workspace",
        description: err instanceof ApiError ? err.message : "Update failed.",
        variant: "error",
      });
    } finally {
      setSavingWs(false);
    }
  }

  async function handleDeleteWorkspace() {
    setDeletingWs(true);
    try {
      await deleteWorkspace(activeOrg.id, activeWorkspace.id, apiBaseUrl);
      setDeleteWsOpen(false);
      await refreshSession();
      toast({ title: `Deleted workspace "${activeWorkspace.name}"`, variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to delete workspace",
        description: err instanceof ApiError ? err.message : "Delete failed.",
        variant: "error",
      });
    } finally {
      setDeletingWs(false);
    }
  }

  async function handleDeleteOrg() {
    setDeletingOrg(true);
    try {
      await deleteOrganization(activeOrg.id, apiBaseUrl);
      setDeleteOrgOpen(false);
      setConfirmOrgSlug("");
      await refreshSession();
      toast({ title: `Deleted organization "${activeOrg.name}"`, variant: "success" });
    } catch (err) {
      toast({
        title: "Failed to delete organization",
        description: err instanceof ApiError ? err.message : "Delete failed.",
        variant: "error",
      });
    } finally {
      setDeletingOrg(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-fg">Settings</h1>
        <p className="mt-1 text-sm text-muted">
          Manage organization branding, workspace configuration, and identity settings.
        </p>
      </div>

      {/* Accessible URL-Synced Settings Tablist */}
      <div
        role="tablist"
        aria-label="Organization settings sections"
        onKeyDown={handleTabListKeyDown}
        className="flex flex-wrap gap-1 border-b border-border pb-2"
      >
        {tabs.map(({ id, label, icon: Icon }) => {
          const selected = activeTab === id;
          return (
            <button
              key={id}
              id={`settings-tab-${id}`}
              type="button"
              role="tab"
              tabIndex={selected ? 0 : -1}
              aria-selected={selected}
              aria-controls={selected ? `settings-panel-${id}` : undefined}
              data-testid={`settings-tab-${id}`}
              onClick={() => switchTab(id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors cursor-pointer ${
                selected
                  ? "bg-brand/10 text-brand"
                  : "text-muted hover:bg-surface-elevated hover:text-fg"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab 1: Organization Profile & Unified Brand Kit (#brand) */}
      {activeTab === "brand" ? (
        <div
          id="settings-panel-brand"
          role="tabpanel"
          aria-labelledby="settings-tab-brand"
          data-testid="settings-panel-brand"
        >
          <section
            id="brand"
            className="scroll-mt-20 rounded-2xl border border-border bg-surface p-6 space-y-5"
          >
            <div>
              <h2 className="text-lg font-semibold text-fg">
                Organization Profile &amp; Brand Kit
              </h2>
              <p className="text-xs text-muted">
                {isOrgAdmin
                  ? "Your brand primary color automatically tints starter Certificates & Badges, and your logo and portal metadata power recipient portals and claim emails."
                  : "Read-only view. Organization Owners and Admins can edit these fields."}
              </p>
            </div>

            <form onSubmit={handleSaveOrg} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input
                label="Organization name"
                required
                disabled={!isOrgAdmin}
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
              />
              <Input
                label="Organization slug"
                required
                disabled={!isOrgAdmin}
                value={orgSlug}
                onChange={(e) => setOrgSlug(e.target.value.toLowerCase())}
              />

              {/* Direct Org Logo Upload */}
              <div className="sm:col-span-2 rounded-xl border border-border bg-surface-elevated/50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-surface p-1.5">
                      {safeLogoPreviewUrl ? (
                        <img
                          src={safeLogoPreviewUrl}
                          alt={`${orgName} logo`}
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <span className="text-xs font-medium text-muted">No logo</span>
                      )}
                    </div>
                    <div>
                      <p className="text-sm font-medium text-fg">Organization Logo</p>
                      <p className="text-xs text-muted">
                        Upload PNG or SVG (max 2 MB) for starter templates and public portals.
                      </p>
                    </div>
                  </div>
                  {isOrgAdmin && (
                    <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface px-3.5 py-2 text-xs font-medium text-fg shadow-xs transition-colors hover:border-brand hover:text-brand">
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{uploadingLogo ? "Uploading…" : "Upload Logo (PNG / SVG)"}</span>
                      <input
                        type="file"
                        accept="image/png,image/svg+xml,.png,.svg"
                        className="sr-only"
                        disabled={uploadingLogo}
                        onChange={handleLogoFileUpload}
                        data-testid="org-logo-file-input"
                      />
                    </label>
                  )}
                </div>

                <Input
                  label="Logo URL (managed automatically on upload, or paste an https:// URL)"
                  type="text"
                  disabled={!isOrgAdmin}
                  value={orgLogoUrl}
                  onChange={(e) => setOrgLogoUrl(e.target.value)}
                  placeholder="https://example.org/logo.png"
                />
              </div>

              {/* Brand Primary Color */}
              <div className="sm:col-span-2 flex flex-wrap items-end gap-4 rounded-xl border border-border bg-surface-elevated/50 p-4">
                <div className="flex items-center gap-2">
                  <Palette className="h-4 w-4 text-brand" aria-hidden="true" />
                  <label
                    htmlFor="settings-brand-color-picker"
                    className="text-sm font-medium text-fg"
                  >
                    Brand Primary Color
                  </label>
                </div>
                <input
                  id="settings-brand-color-picker"
                  type="color"
                  disabled={!isOrgAdmin}
                  value={BRAND_HEX_COLOR_REGEX.test(brandColor) ? brandColor : "#0F766E"}
                  onChange={(e) => setBrandColor(e.target.value.toUpperCase())}
                  className="h-10 w-14 cursor-pointer rounded-lg border border-border bg-surface p-1"
                />
                <div className="w-40">
                  <Input
                    label="Hex"
                    disabled={!isOrgAdmin}
                    value={brandColor}
                    onChange={(e) => setBrandColor(e.target.value)}
                    placeholder="#0F766E"
                  />
                </div>
                <p className="flex-1 min-w-[200px] text-xs text-muted">
                  Used to auto-tint your Starter Gallery Certificates &amp; Badges and accent public
                  recipient portals and claim emails.
                </p>
              </div>

              <Input
                label="Favicon URL"
                placeholder="https://cdn.acme.edu/favicon.ico"
                disabled={!isOrgAdmin}
                value={faviconUrl}
                onChange={(e) => setFaviconUrl(e.target.value)}
              />
              <Input
                label="Issuer Website URL"
                placeholder="https://acme.edu"
                disabled={!isOrgAdmin}
                value={issuerWebsiteUrl}
                onChange={(e) => setIssuerWebsiteUrl(e.target.value)}
              />
              <Input
                label="Portal Support Email"
                type="email"
                placeholder="credentials@acme.edu"
                disabled={!isOrgAdmin}
                value={portalSupportEmail}
                onChange={(e) => setPortalSupportEmail(e.target.value)}
              />
              <Input
                label="LinkedIn Organization ID (Optional)"
                placeholder="1441"
                hint="Numeric LinkedIn Company ID so 1-click Add to Profile links your official company page and logo."
                maxLength={20}
                disabled={!isOrgAdmin}
                value={linkedinOrganizationId}
                onChange={(e) => setLinkedinOrganizationId(e.target.value)}
              />
              <div className="sm:col-span-2">
                <Input
                  label="Portal Footer Text"
                  placeholder="© 2027 Acme University. All rights reserved."
                  maxLength={280}
                  disabled={!isOrgAdmin}
                  value={portalFooterText}
                  onChange={(e) => setPortalFooterText(e.target.value)}
                />
              </div>

              <div className="sm:col-span-2 space-y-1.5">
                <label
                  className={`flex items-center gap-2 text-sm ${
                    canHideCredifyBranding ? "text-fg" : "text-muted"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={canHideCredifyBranding ? hideCredifyBranding : false}
                    onChange={(e) => setHideCredifyBranding(e.target.checked)}
                    disabled={!isOrgAdmin || !canHideCredifyBranding}
                    className="h-4 w-4 rounded border-border"
                  />
                  <span>Hide &ldquo;Powered by Credify&rdquo; badge on recipient portals</span>
                  {!canHideCredifyBranding ? (
                    <Badge variant="neutral">Upgrade Required</Badge>
                  ) : null}
                </label>
                {!canHideCredifyBranding ? (
                  <p className="pl-6 text-xs text-muted">
                    Your current Cloud plan includes Credify attribution on portals and emails.{" "}
                    <Link href="/billing?tab=plans" className="font-medium text-brand underline">
                      Upgrade on Billing
                    </Link>{" "}
                    to remove Credify branding.
                  </p>
                ) : null}
              </div>

              {isOrgAdmin && (
                <div className="sm:col-span-2 flex justify-end">
                  <Button type="submit" loading={savingOrg}>
                    Save organization &amp; brand kit
                  </Button>
                </div>
              )}
            </form>
          </section>
        </div>
      ) : null}

      {/* Tab 2: Active Workspace Settings + Danger Zone (OWNER-only) */}
      {activeTab === "workspace" ? (
        <div
          id="settings-panel-workspace"
          role="tabpanel"
          aria-labelledby="settings-tab-workspace"
          data-testid="settings-panel-workspace"
          className="space-y-6"
        >
          <section className="rounded-2xl border border-border bg-surface p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-fg">
                  Workspace Settings — {activeWorkspace.name}
                </h2>
                <p className="text-xs text-muted">
                  Update or archive the active workspace within {activeOrg.name}.
                </p>
              </div>
              {isWorkspaceAdmin && (
                <Button
                  variant="danger"
                  size="sm"
                  disabled={isLastWorkspace}
                  title={
                    isLastWorkspace
                      ? "Cannot delete the last active workspace in an organization."
                      : "Delete workspace"
                  }
                  onClick={() => setDeleteWsOpen(true)}
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  Delete Workspace
                </Button>
              )}
            </div>

            {isLastWorkspace && isWorkspaceAdmin && (
              <p className="text-xs text-muted">
                Every organization must keep at least one active workspace.
              </p>
            )}

            <form onSubmit={handleSaveWorkspace} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input
                label="Workspace name"
                required
                disabled={!isWorkspaceAdmin}
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
              />
              <Input
                label="Workspace slug"
                required
                disabled={!isWorkspaceAdmin}
                value={wsSlug}
                onChange={(e) => setWsSlug(e.target.value.toLowerCase())}
              />
              {isWorkspaceAdmin && (
                <div className="sm:col-span-2 flex justify-end">
                  <Button type="submit" loading={savingWs}>
                    Save workspace
                  </Button>
                </div>
              )}
            </form>
          </section>

          {isOrgOwner && (
            <section className="rounded-2xl border border-danger/40 bg-danger/5 p-6 space-y-3">
              <div className="flex items-center gap-2 text-danger">
                <AlertTriangle className="h-5 w-5" aria-hidden="true" />
                <h2 className="text-lg font-semibold">Danger Zone</h2>
              </div>
              <p className="text-sm text-muted">
                Archiving <strong>{activeOrg.name}</strong> disables the organization and all of its
                workspaces immediately. Only organization Owners can perform this action.
              </p>
              <div>
                <Button
                  variant="danger"
                  onClick={() => {
                    setConfirmOrgSlug("");
                    setDeleteOrgOpen(true);
                  }}
                >
                  Delete Organization
                </Button>
              </div>
            </section>
          )}
        </div>
      ) : null}

      {/* Tab 3: Signing Keys & did:web Identity (F005 — hidden for VIEWER) */}
      {activeTab === "keys" && canViewSigningKeys ? (
        <div
          id="settings-panel-keys"
          role="tabpanel"
          aria-labelledby="settings-tab-keys"
          data-testid="settings-panel-keys"
        >
          <SigningKeysSection orgId={activeOrg.id} orgRole={activeOrg.role} />
        </div>
      ) : null}

      {/* Tab 4: OB 3.0 Endorsements (F027) */}
      {activeTab === "endorsements" ? (
        <div
          id="settings-panel-endorsements"
          role="tabpanel"
          aria-labelledby="settings-tab-endorsements"
          data-testid="settings-panel-endorsements"
        >
          <EndorsementsSettingsSection
            orgId={activeOrg.id}
            workspaceId={activeWorkspace.id}
            isOrgAdmin={isOrgAdmin}
            canIssue={canIssueEndorsements}
            canRevoke={canIssueEndorsements}
          />
        </div>
      ) : null}

      {/* Tab 5: Runtime Diagnostics (F037 §4.4 — gated behind showRuntimeDiagnostics) */}
      {activeTab === "diagnostics" && showRuntimeDiagnostics === true ? (
        <div
          id="settings-panel-diagnostics"
          role="tabpanel"
          aria-labelledby="settings-tab-diagnostics"
          data-testid="settings-panel-diagnostics"
        >
          <RuntimeStatusCard />
        </div>
      ) : null}

      {/* Delete Workspace Confirmation Dialog */}
      <Dialog
        open={deleteWsOpen}
        onClose={() => setDeleteWsOpen(false)}
        title={`Delete "${activeWorkspace.name}"?`}
        description="This workspace will be archived and removed from active switchers."
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteWsOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={deletingWs} onClick={handleDeleteWorkspace}>
              Confirm delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          Are you sure you want to delete workspace <strong>{activeWorkspace.name}</strong> (
          <code>{activeWorkspace.slug}</code>)?
        </p>
      </Dialog>

      {/* Delete Organization Confirmation Dialog */}
      <Dialog
        open={deleteOrgOpen}
        onClose={() => setDeleteOrgOpen(false)}
        title={`Delete organization "${activeOrg.name}"?`}
        description={`Type "${activeOrg.slug}" below to confirm archiving this organization.`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteOrgOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={confirmOrgSlug !== activeOrg.slug}
              loading={deletingOrg}
              onClick={handleDeleteOrg}
            >
              Delete Organization
            </Button>
          </>
        }
      >
        <Input
          label={`Confirm slug (${activeOrg.slug})`}
          value={confirmOrgSlug}
          onChange={(e) => setConfirmOrgSlug(e.target.value)}
          placeholder={activeOrg.slug}
        />
      </Dialog>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading settings…</p>}>
      <SettingsPageContent />
    </Suspense>
  );
}
