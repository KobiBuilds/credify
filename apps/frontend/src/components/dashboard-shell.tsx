"use client";

import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useSWRConfig } from "swr";
import {
  Activity,
  Award,
  BarChart3,
  Blocks,
  CreditCard,
  FileCheck2,
  FileSpreadsheet,
  Globe,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
  Mail,
  Menu,
  Palette,
  PanelLeft,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Users,
  Webhook,
} from "lucide-react";
import { resolveSupportLink } from "@credify/helpers";
import {
  ApiError,
  Badge,
  Button,
  Dialog,
  Input,
  SLUG_REGEX,
  Select,
  createOrganization,
  createWorkspace,
  logout,
  resendVerificationEmail,
  useToast,
  useVariables,
} from "@credify/react-shared";
import { persistActiveTenantSelection, useTenant } from "../context/tenant-context";
import { slugifyName } from "../lib/navigation";
import { AccountMenu } from "./account-menu";
import { CommandPalette } from "./command-palette";

export interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  adminOnly?: boolean;
  hideForViewer?: boolean;
  exactMatch?: boolean;
}

export interface NavSection {
  id: string;
  title: string;
  items: readonly NavItem[];
}

export const NAV_SECTIONS: readonly NavSection[] = [
  {
    id: "issuance",
    title: "Issuance",
    items: [
      { href: "/", label: "Overview", icon: LayoutDashboard, exactMatch: true },
      { href: "/credentials", label: "Credentials", icon: Award },
      { href: "/designs", label: "Designs", icon: Palette },
      { href: "/batch", label: "Batch Studio", icon: FileSpreadsheet },
      { href: "/issued", label: "Issued", icon: FileCheck2 },
      { href: "/analytics", label: "Analytics", icon: BarChart3 },
    ],
  },
  {
    id: "organization",
    title: "Organization",
    items: [
      { href: "/settings", label: "Brand & Settings", icon: Settings },
      { href: "/domains", label: "Domains & Email", icon: Globe },
      { href: "/team", label: "Team", icon: Users },
      { href: "/billing", label: "Billing", icon: CreditCard, adminOnly: true },
      { href: "/integrations", label: "Integrations", icon: Blocks, exactMatch: true },
      { href: "/integrations/lms", label: "LMS (LTI 1.3)", icon: GraduationCap },
    ],
  },
  {
    id: "developers",
    title: "Developers",
    items: [
      { href: "/api-keys", label: "API Keys", icon: KeyRound, hideForViewer: true },
      { href: "/webhooks", label: "Webhooks", icon: Webhook, hideForViewer: true },
      { href: "/jobs", label: "Jobs", icon: Activity },
      { href: "/audit-logs", label: "Audit Logs", icon: ShieldCheck, adminOnly: true },
    ],
  },
];

function isNavItemActive(item: NavItem, pathname: string): boolean {
  return item.exactMatch
    ? pathname === item.href
    : pathname === item.href || pathname.startsWith(`${item.href}/`);
}

export function DashboardShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { mutate: globalMutate } = useSWRConfig();
  const { apiBaseUrl, supportUrl, supportEmail } = useVariables();
  const supportLink = resolveSupportLink({ supportUrl, supportEmail });
  const { toast } = useToast();
  const {
    user,
    organizations,
    activeOrg,
    activeWorkspace,
    setActiveOrgId,
    setActiveWorkspaceId,
    refreshSession,
  } = useTenant();

  const isOrgAdmin = activeOrg.role === "OWNER" || activeOrg.role === "ADMIN";
  const effectiveRole = activeWorkspace?.role ?? activeOrg.role;
  const isViewer = !isOrgAdmin && effectiveRole === "VIEWER";
  const visibleNavSections = NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter(
      (item) => (!item.adminOnly || isOrgAdmin) && (!item.hideForViewer || !isViewer),
    ),
  })).filter((section) => section.items.length > 0);

  const isDesignStudioRoute = /^\/designs\/[^/]+$/.test(pathname);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(isDesignStudioRoute);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  // Auto-enter Focus Mode on /designs/[id] and auto-exit when navigating off studio
  useEffect(() => {
    setSidebarCollapsed(isDesignStudioRoute);
  }, [isDesignStudioRoute]);

  // Create Org Dialog state
  const [newOrgOpen, setNewOrgOpen] = useState(false);
  const [orgName, setOrgName] = useState("");
  const [orgSlug, setOrgSlug] = useState("");
  const [orgSlugEdited, setOrgSlugEdited] = useState(false);
  const [orgError, setOrgError] = useState<string | null>(null);
  const [creatingOrg, setCreatingOrg] = useState(false);

  // Create Workspace Dialog state
  const [newWsOpen, setNewWsOpen] = useState(false);
  const [wsName, setWsName] = useState("");
  const [wsSlug, setWsSlug] = useState("");
  const [wsSlugEdited, setWsSlugEdited] = useState(false);
  const [wsError, setWsError] = useState<string | null>(null);
  const [creatingWs, setCreatingWs] = useState(false);

  const [signingOut, setSigningOut] = useState(false);
  const [resendingVerification, setResendingVerification] = useState(false);

  async function handleResendVerification() {
    setResendingVerification(true);
    try {
      const res = await resendVerificationEmail(apiBaseUrl);
      if (res.alreadyVerified) {
        await refreshSession();
        toast({ title: "Your email is already verified", variant: "success" });
      } else {
        toast({
          title: "Verification email sent",
          description: `Check ${user.email} for your 24-hour verification link.`,
          variant: "success",
        });
      }
    } catch (err) {
      toast({
        title: "Could not resend verification email",
        description: err instanceof ApiError ? err.message : "Please try again shortly.",
        variant: "error",
      });
    } finally {
      setResendingVerification(false);
    }
  }

  async function handleCreateOrg(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOrgError(null);
    const normalizedSlug = orgSlug.trim().toLowerCase();
    if (!SLUG_REGEX.test(normalizedSlug)) {
      setOrgError("Slug must be 3-63 lowercase letters, numbers, or hyphens.");
      return;
    }

    setCreatingOrg(true);
    try {
      const created = await createOrganization(
        { name: orgName.trim(), slug: normalizedSlug },
        apiBaseUrl,
      );
      persistActiveTenantSelection(created.organization.id, created.defaultWorkspace.id);
      setActiveOrgId(created.organization.id);
      await refreshSession();
      setNewOrgOpen(false);
      setOrgName("");
      setOrgSlug("");
      setOrgSlugEdited(false);
      toast({ title: `Created organization "${created.organization.name}"`, variant: "success" });
    } catch (err) {
      setOrgError(err instanceof ApiError ? err.message : "Failed to create organization.");
    } finally {
      setCreatingOrg(false);
    }
  }

  async function handleCreateWorkspace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setWsError(null);
    const normalizedSlug = wsSlug.trim().toLowerCase();
    if (!SLUG_REGEX.test(normalizedSlug)) {
      setWsError("Slug must be 3-63 lowercase letters, numbers, or hyphens.");
      return;
    }

    setCreatingWs(true);
    try {
      const created = await createWorkspace(
        activeOrg.id,
        { name: wsName.trim(), slug: normalizedSlug },
        apiBaseUrl,
      );
      await refreshSession();
      setActiveWorkspaceId(created.id);
      setNewWsOpen(false);
      setWsName("");
      setWsSlug("");
      setWsSlugEdited(false);
      toast({ title: `Created workspace "${created.name}"`, variant: "success" });
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 402) {
        setWsError(
          `${err.message} Upgrade your Cloud plan on the Billing page to add more workspaces.`,
        );
      } else {
        setWsError(err instanceof ApiError ? err.message : "Failed to create workspace.");
      }
    } finally {
      setCreatingWs(false);
    }
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await logout(apiBaseUrl);
      await globalMutate(() => true, undefined, { revalidate: false });
      router.replace("/login");
    } finally {
      setSigningOut(false);
    }
  }

  const renderNavLink = (item: NavItem, onNavigate?: () => void, collapsed = false) => {
    const Icon = item.icon;
    const active = isNavItemActive(item, pathname);
    return (
      <Link
        key={item.href}
        href={item.href}
        prefetch={false}
        title={collapsed ? item.label : undefined}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={`flex items-center rounded-lg py-2 text-sm font-medium transition-colors ${
          collapsed ? "justify-center px-0" : "gap-3 px-3"
        } ${
          active ? "bg-brand/10 text-brand" : "text-muted hover:bg-surface-elevated hover:text-fg"
        }`}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className={collapsed ? "sr-only" : undefined}>{item.label}</span>
      </Link>
    );
  };

  const sidebarContent = (onNavigate?: () => void, collapsed = false) => {
    const isMobileDrawer = Boolean(onNavigate);
    return (
      <div
        className={
          isMobileDrawer
            ? "flex flex-col gap-4"
            : "flex h-full min-h-0 flex-1 flex-col gap-4 overflow-hidden"
        }
      >
        {/* Brand */}
        <div
          className={`flex shrink-0 items-center ${collapsed ? "justify-center" : "justify-between px-1"}`}
        >
          <Link
            href="/"
            prefetch={false}
            title={collapsed ? "Credify" : undefined}
            onClick={onNavigate}
            className="inline-flex items-center gap-2.5 font-semibold text-fg"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand text-white">
              <Award className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className={collapsed ? "sr-only" : undefined}>Credify</span>
          </Link>
          {!collapsed && <Badge variant="neutral">{activeOrg.role}</Badge>}
        </div>

        {/* Org & Workspace Switchers (hidden while collapsed in desktop Focus Mode) */}
        {!collapsed && (
          <div className="shrink-0 space-y-3 rounded-xl border border-border bg-surface-elevated/60 p-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted">Organization</span>
                <button
                  type="button"
                  onClick={() => {
                    onNavigate?.();
                    setOrgError(null);
                    setNewOrgOpen(true);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline cursor-pointer"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  New Org
                </button>
              </div>
              <Select
                aria-label="Active organization"
                value={activeOrg.id}
                onChange={(e) => setActiveOrgId(e.target.value)}
                options={organizations.map((org) => ({
                  value: org.id,
                  label: org.name,
                }))}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted">Workspace</span>
                {isOrgAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      onNavigate?.();
                      setWsError(null);
                      setNewWsOpen(true);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline cursor-pointer"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    New Workspace
                  </button>
                )}
              </div>
              <Select
                aria-label="Active workspace"
                value={activeWorkspace.id}
                onChange={(e) => setActiveWorkspaceId(e.target.value)}
                options={activeOrg.workspaces.map((ws) => ({
                  value: ws.id,
                  label:
                    ws.isDefault && ws.name.trim().toLowerCase() !== "default"
                      ? `${ws.name} (Default)`
                      : ws.name,
                }))}
              />
            </div>
          </div>
        )}

        {/* Navigation Sections: Issuance, Organization, Developers (F041 §4.3) */}
        <nav
          aria-label="Main navigation"
          className={
            isMobileDrawer ? "space-y-4" : "min-h-0 flex-1 space-y-4 overflow-y-auto pr-0.5"
          }
        >
          {visibleNavSections.map((section) => (
            <div
              key={section.id}
              data-testid={`sidebar-section-${section.id}`}
              className="space-y-1"
            >
              <p
                className={
                  collapsed
                    ? "sr-only"
                    : "px-3 text-[11px] font-semibold uppercase tracking-wider text-muted"
                }
              >
                {section.title}
              </p>
              <div className="space-y-0.5">
                {section.items.map((item) => renderNavLink(item, onNavigate, collapsed))}
              </div>
            </div>
          ))}
        </nav>

        {/* Support Footer (when configured) */}
        {supportLink && (
          <div className="shrink-0 border-t border-border pt-4">
            <a
              href={supportLink.href}
              title={collapsed ? supportLink.label : undefined}
              {...(supportLink.kind === "url"
                ? { target: "_blank", rel: "noopener noreferrer" }
                : {})}
              onClick={onNavigate}
              className={`flex items-center rounded-lg border border-border bg-surface-elevated/40 py-2 text-sm font-medium text-muted transition-colors hover:bg-surface-elevated hover:text-fg ${
                collapsed ? "justify-center px-0" : "gap-3 px-3"
              }`}
            >
              <LifeBuoy className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className={collapsed ? "sr-only" : undefined}>{supportLink.label}</span>
            </a>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex min-h-screen bg-bg text-fg">
      {/* Persistent Viewport-Sticky Desktop Sidebar (Slim w-14 Focus Mode on /designs/[id]) */}
      <aside
        className={`sticky top-0 hidden h-screen shrink-0 overflow-hidden border-r border-border bg-surface transition-all lg:flex lg:flex-col ${
          sidebarCollapsed ? "w-14 px-2 py-4" : "w-72 p-4"
        }`}
      >
        {sidebarContent(undefined, sidebarCollapsed)}
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky Top Bar (Compact Account Menu Pill with Inline Appearance Switcher & Sign Out) */}
        <header
          data-testid="dashboard-top-bar"
          className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-border bg-surface/95 px-4 py-2.5 backdrop-blur-xs sm:px-6"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </Button>
            <span className="hidden lg:inline-flex" data-testid="sidebar-focus-toggle-wrapper">
              <Button
                variant="ghost"
                size="sm"
                data-testid="sidebar-focus-toggle"
                aria-label={
                  sidebarCollapsed ? "Expand navigation sidebar" : "Collapse navigation sidebar"
                }
                title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar (Focus Mode)"}
                onClick={() => setSidebarCollapsed((c) => !c)}
              >
                <PanelLeft className="h-4 w-4" aria-hidden="true" />
              </Button>
            </span>
            <span className="truncate font-semibold text-fg lg:hidden">{activeOrg.name}</span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              data-testid="command-palette-trigger"
              aria-keyshortcuts="Meta+K Control+K"
              onClick={() => setCommandPaletteOpen(true)}
              className="inline-flex h-8 items-center gap-2 rounded-lg border border-border bg-bg px-2.5 text-xs font-medium text-muted transition-colors hover:border-brand hover:text-fg cursor-pointer"
            >
              <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Search</span>
              <kbd
                aria-hidden="true"
                className="hidden rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted sm:inline"
              >
                ⌘K
              </kbd>
            </button>
            <AccountMenu user={user} signingOut={signingOut} onSignOut={handleSignOut} />
          </div>
        </header>

        <main
          className={
            isDesignStudioRoute
              ? "w-full max-w-none flex-1 p-0"
              : "mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-8"
          }
        >
          {user.emailVerifiedAt === null ? (
            <div
              role="status"
              data-testid="unverified-email-banner"
              className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-fg"
            >
              <div className="flex items-start gap-2.5">
                <Mail className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                <div>
                  <p className="font-semibold text-fg">Verify your email address ({user.email})</p>
                  <p className="text-xs text-muted">
                    Test credentials, TEST API keys, and live previews to your own email work right
                    away. Verify your email to send live credentials to external recipients, invite
                    teammates, or create LIVE API keys.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={resendingVerification}
                onClick={() => void handleResendVerification()}
                data-testid="resend-verification-button"
              >
                Resend verification email
              </Button>
            </div>
          ) : null}
          {children}
        </main>
      </div>

      {/* Global Command Palette (⌘K / Ctrl+K) */}
      <CommandPalette
        open={commandPaletteOpen}
        onOpenChange={setCommandPaletteOpen}
        orgId={activeOrg.id}
        workspaceId={activeWorkspace.id}
        navSections={visibleNavSections}
        isOrgAdmin={isOrgAdmin}
      />

      {/* Mobile Navigation Drawer built on owned native <dialog> */}
      <Dialog
        open={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        title="Navigation"
        maxWidthClass="max-w-sm"
      >
        {mobileMenuOpen ? sidebarContent(() => setMobileMenuOpen(false)) : null}
      </Dialog>

      {/* + New Organization Modal */}
      <Dialog
        open={newOrgOpen}
        onClose={() => setNewOrgOpen(false)}
        title="Create Organization"
        description="Create a new issuing organization with its own default workspace and team permissions."
      >
        <form onSubmit={handleCreateOrg} className="space-y-4">
          {orgError && (
            <div
              role="alert"
              className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
            >
              {orgError}
            </div>
          )}
          <Input
            label="Organization name"
            required
            value={orgName}
            onChange={(e) => {
              setOrgName(e.target.value);
              if (!orgSlugEdited) setOrgSlug(slugifyName(e.target.value));
            }}
            placeholder="Global Academy"
          />
          <Input
            label="Organization slug"
            required
            value={orgSlug}
            onChange={(e) => {
              setOrgSlugEdited(true);
              setOrgSlug(e.target.value.toLowerCase());
            }}
            placeholder="global-academy"
            hint="3-63 lowercase letters, numbers, or hyphens."
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setNewOrgOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={creatingOrg}>
              Create organization
            </Button>
          </div>
        </form>
      </Dialog>

      {/* + New Workspace Modal */}
      <Dialog
        open={newWsOpen}
        onClose={() => setNewWsOpen(false)}
        title="Create Workspace"
        description={`Add a new workspace inside ${activeOrg.name}.`}
      >
        <form onSubmit={handleCreateWorkspace} className="space-y-4">
          {wsError && (
            <div
              role="alert"
              className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
            >
              {wsError}
            </div>
          )}
          <Input
            label="Workspace name"
            required
            value={wsName}
            onChange={(e) => {
              setWsName(e.target.value);
              if (!wsSlugEdited) setWsSlug(slugifyName(e.target.value));
            }}
            placeholder="Engineering"
          />
          <Input
            label="Workspace slug"
            required
            value={wsSlug}
            onChange={(e) => {
              setWsSlugEdited(true);
              setWsSlug(e.target.value.toLowerCase());
            }}
            placeholder="engineering"
            hint="3-63 lowercase letters, numbers, or hyphens."
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setNewWsOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={creatingWs}>
              Create workspace
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
