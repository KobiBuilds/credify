"use client";

import { type FormEvent, type ReactNode, useId, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useSWRConfig } from "swr";
import {
  Activity,
  Award,
  BarChart3,
  Blocks,
  ChevronDown,
  CreditCard,
  FileCheck2,
  FileSpreadsheet,
  Globe,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  Mail,
  Menu,
  Palette,
  Plus,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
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
import { ThemeToggle } from "./theme-toggle";

interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  adminOnly?: boolean;
  exactMatch?: boolean;
}

const PRIMARY_NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Overview", icon: LayoutDashboard, exactMatch: true },
  { href: "/credentials", label: "Credentials", icon: Award },
  { href: "/designs", label: "Designs", icon: Palette },
  { href: "/issued", label: "Issued", icon: FileCheck2 },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
  { href: "/batch", label: "Batch Studio", icon: FileSpreadsheet },
  { href: "/jobs", label: "Jobs", icon: Activity },
];

const ADVANCED_NAV_ITEMS: readonly NavItem[] = [
  { href: "/domains", label: "Domains", icon: Globe },
  { href: "/integrations", label: "Integrations", icon: Blocks, exactMatch: true },
  { href: "/integrations/lms", label: "LMS (LTI 1.3)", icon: GraduationCap },
  { href: "/webhooks", label: "Webhooks", icon: Webhook },
  { href: "/api-keys", label: "API Keys", icon: KeyRound },
  { href: "/team", label: "Team", icon: Users },
  { href: "/audit-logs", label: "Audit Logs", icon: ShieldCheck, adminOnly: true },
  { href: "/billing", label: "Billing", icon: CreditCard, adminOnly: true },
  { href: "/settings", label: "Settings", icon: Settings },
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
  const visiblePrimaryNavItems = PRIMARY_NAV_ITEMS.filter((item) => !item.adminOnly || isOrgAdmin);
  const visibleAdvancedNavItems = ADVANCED_NAV_ITEMS.filter(
    (item) => !item.adminOnly || isOrgAdmin,
  );
  const isAdvancedRouteActive = visibleAdvancedNavItems.some((item) =>
    isNavItemActive(item, pathname),
  );
  const [advancedPref, setAdvancedPref] = useState<{ open: boolean; forPathname: string | null }>({
    open: false,
    forPathname: null,
  });
  const isAdvancedOpen =
    advancedPref.forPathname === pathname
      ? advancedPref.open
      : advancedPref.open || isAdvancedRouteActive;
  const desktopAdvancedNavId = useId();
  const mobileAdvancedNavId = useId();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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

  function toggleAdvancedNav() {
    setAdvancedPref({ open: !isAdvancedOpen, forPathname: pathname });
  }

  const renderNavLink = (item: NavItem, onNavigate?: () => void) => {
    const Icon = item.icon;
    const active = isNavItemActive(item, pathname);
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
          active ? "bg-brand/10 text-brand" : "text-muted hover:bg-surface-elevated hover:text-fg"
        }`}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{item.label}</span>
      </Link>
    );
  };

  const sidebarContent = (advancedNavId: string, onNavigate?: () => void) => (
    <div className="flex h-full flex-col gap-5">
      {/* Brand */}
      <div className="flex items-center justify-between px-1">
        <Link
          href="/"
          onClick={onNavigate}
          className="inline-flex items-center gap-2.5 font-semibold text-fg"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-white">
            <Award className="h-4 w-4" aria-hidden="true" />
          </span>
          <span>Credify</span>
        </Link>
        <Badge variant="neutral">{activeOrg.role}</Badge>
      </div>

      {/* Org & Workspace Switchers */}
      <div className="space-y-3 rounded-xl border border-border bg-surface-elevated/60 p-3">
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
              label: ws.isDefault ? `${ws.name} (Default)` : ws.name,
            }))}
          />
        </div>
      </div>

      {/* Navigation */}
      <nav aria-label="Main navigation" className="min-h-0 flex-1 space-y-1 overflow-y-auto">
        {visiblePrimaryNavItems.map((item) => renderNavLink(item, onNavigate))}

        {visibleAdvancedNavItems.length > 0 && (
          <div className="mt-3 border-t border-border/70 pt-3">
            <button
              type="button"
              onClick={toggleAdvancedNav}
              aria-expanded={isAdvancedOpen}
              aria-controls={isAdvancedOpen ? advancedNavId : undefined}
              data-testid="sidebar-advanced-toggle"
              className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors cursor-pointer ${
                !isAdvancedOpen && isAdvancedRouteActive
                  ? "bg-brand/10 text-brand"
                  : "text-muted hover:bg-surface-elevated hover:text-fg"
              }`}
            >
              <span className="flex items-center gap-3">
                <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Advanced Settings</span>
              </span>
              <ChevronDown
                className={`h-4 w-4 shrink-0 transition-transform ${
                  isAdvancedOpen ? "rotate-0" : "-rotate-90"
                }`}
                aria-hidden="true"
              />
            </button>

            {isAdvancedOpen && (
              <div id={advancedNavId} className="mt-1 space-y-1 pl-2">
                {visibleAdvancedNavItems.map((item) => renderNavLink(item, onNavigate))}
              </div>
            )}
          </div>
        )}
      </nav>

      {/* Support Footer (when configured) */}
      {supportLink && (
        <div className="border-t border-border pt-4">
          <a
            href={supportLink.href}
            {...(supportLink.kind === "url"
              ? { target: "_blank", rel: "noopener noreferrer" }
              : {})}
            onClick={onNavigate}
            className="flex items-center gap-3 rounded-lg border border-border bg-surface-elevated/40 px-3 py-2 text-sm font-medium text-muted transition-colors hover:bg-surface-elevated hover:text-fg"
          >
            <LifeBuoy className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{supportLink.label}</span>
          </a>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-h-screen bg-bg text-fg">
      {/* Persistent Viewport-Sticky Desktop Sidebar */}
      <aside className="sticky top-0 hidden h-screen w-72 shrink-0 border-r border-border bg-surface p-4 lg:flex lg:flex-col">
        {sidebarContent(desktopAdvancedNavId)}
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky Top Bar (Theme Switch + Account & Sign Out always accessible on long pages) */}
        <header
          data-testid="dashboard-top-bar"
          className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-border bg-surface/95 px-4 py-2.5 backdrop-blur-xs sm:px-8"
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
            <span className="truncate font-semibold text-fg lg:hidden">{activeOrg.name}</span>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <ThemeToggle />
            <div className="flex items-center gap-2.5 rounded-xl border border-border bg-surface-elevated/60 p-1 sm:pl-3 sm:pr-1.5">
              <div className="hidden min-w-0 max-w-48 text-right sm:block">
                <p className="truncate text-xs font-medium leading-tight text-fg">{user.name}</p>
                <p className="truncate text-[11px] leading-tight text-muted">{user.email}</p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                loading={signingOut}
                onClick={handleSignOut}
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only md:not-sr-only">Sign out</span>
              </Button>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-8">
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

      {/* Mobile Navigation Drawer built on owned native <dialog> */}
      <Dialog
        open={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        title="Navigation"
        maxWidthClass="max-w-sm"
      >
        {mobileMenuOpen
          ? sidebarContent(mobileAdvancedNavId, () => setMobileMenuOpen(false))
          : null}
      </Dialog>

      {/* + New Organization Modal */}
      <Dialog
        open={newOrgOpen}
        onClose={() => setNewOrgOpen(false)}
        title="Create Organization"
        description="Provision a new issuing organization with its own default workspace and RBAC."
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
