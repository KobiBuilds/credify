"use client";

import Link from "next/link";
import { ArrowRight, Building2, FolderKanban, Sparkles, Users } from "lucide-react";
import { Badge } from "@credify/react-shared";
import { useTenant } from "../../context/tenant-context";
import { RuntimeStatusCard } from "../../components/runtime-status-card";

export default function DashboardOverviewPage() {
  const { user, activeOrg, activeWorkspace } = useTenant();

  return (
    <div className="space-y-8">
      <div className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wider text-brand">
          Issuer Control Plane
        </p>
        <h1 className="text-3xl font-bold tracking-tight text-fg">Welcome back, {user.name}</h1>
        <p className="text-sm text-muted">
          Manage your active organization, workspaces, team access, and self-hosted runtime.
        </p>
      </div>

      {/* Active Org & Workspace Summary Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="rounded-2xl border border-border bg-surface p-6 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 text-sm font-medium text-muted">
              <Building2 className="h-4 w-4 text-brand" aria-hidden="true" />
              <span>Active Organization</span>
            </div>
            <Badge variant="brand">{activeOrg.role}</Badge>
          </div>
          <div>
            <h2 className="text-xl font-semibold text-fg">{activeOrg.name}</h2>
            <p className="mt-0.5 font-mono text-xs text-muted">slug: {activeOrg.slug}</p>
          </div>
          <p className="text-xs text-muted">
            {activeOrg.workspaces.length}{" "}
            {activeOrg.workspaces.length === 1 ? "workspace" : "workspaces"} available in this
            organization.
          </p>
        </div>

        <div className="rounded-2xl border border-border bg-surface p-6 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 text-sm font-medium text-muted">
              <FolderKanban className="h-4 w-4 text-brand" aria-hidden="true" />
              <span>Active Workspace</span>
            </div>
            <div className="flex items-center gap-1.5">
              {activeWorkspace.isDefault && <Badge variant="neutral">Default</Badge>}
              <Badge variant="success">{activeWorkspace.role}</Badge>
            </div>
          </div>
          <div>
            <h2 className="text-xl font-semibold text-fg">{activeWorkspace.name}</h2>
            <p className="mt-0.5 font-mono text-xs text-muted">slug: {activeWorkspace.slug}</p>
          </div>
          <p className="text-xs text-muted">
            All workspace-scoped views automatically target <code>{activeWorkspace.slug}</code>.
          </p>
        </div>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Link
          href="/team"
          className="group rounded-2xl border border-border bg-surface p-5 transition-colors hover:border-brand/50"
        >
          <div className="flex items-center justify-between">
            <Users className="h-5 w-5 text-brand" aria-hidden="true" />
            <ArrowRight
              className="h-4 w-4 text-muted transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
          <h3 className="mt-3 text-sm font-semibold text-fg">Invite Team</h3>
          <p className="mt-1 text-xs text-muted">
            Manage organization RBAC roles, workspace assignments, and one-time invite links.
          </p>
        </Link>

        <Link
          href="/settings"
          className="group rounded-2xl border border-border bg-surface p-5 transition-colors hover:border-brand/50"
        >
          <div className="flex items-center justify-between">
            <FolderKanban className="h-5 w-5 text-brand" aria-hidden="true" />
            <ArrowRight
              className="h-4 w-4 text-muted transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
          <h3 className="mt-3 text-sm font-semibold text-fg">Manage Workspaces</h3>
          <p className="mt-1 text-xs text-muted">
            Configure organization profile, workspace slugs, and runtime settings.
          </p>
        </Link>

        <Link
          href="/credentials"
          className="group rounded-2xl border border-border bg-surface p-5 transition-colors hover:border-brand/50"
        >
          <div className="flex items-center justify-between">
            <Sparkles className="h-5 w-5 text-brand" aria-hidden="true" />
            <ArrowRight
              className="h-4 w-4 text-muted transition-transform group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </div>
          <h3 className="mt-3 text-sm font-semibold text-fg">Explore M1 Roadmap</h3>
          <p className="mt-1 text-xs text-muted">
            Preview upcoming Open Badges 3.0 signing, deterministic rendering, and B2B API surfaces.
          </p>
        </Link>
      </div>

      <RuntimeStatusCard />
    </div>
  );
}
