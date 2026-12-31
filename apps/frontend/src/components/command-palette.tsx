"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Award, Compass, Palette, Search, Sparkles } from "lucide-react";
import { Dialog, useAchievements, useDesigns } from "@credify/react-shared";
import type { NavSection } from "./dashboard-shell";

interface PaletteItem {
  id: string;
  group: "Actions" | "Navigation" | "Credentials" | "Designs";
  label: string;
  subtitle?: string;
  href: string;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  orgId: string | null | undefined;
  workspaceId: string | null | undefined;
  navSections: readonly NavSection[];
  isOrgAdmin: boolean;
}

export function CommandPalette({
  open,
  onOpenChange,
  orgId,
  workspaceId,
  navSections,
  isOrgAdmin,
}: CommandPaletteProps) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  // Lazy-enable workspace searches ONLY while palette is open (F045 §4.4)
  const shouldFetch = open && Boolean(orgId && workspaceId);
  const achievementsQuery = useAchievements(orgId, workspaceId, shouldFetch);
  const designsQuery = useDesigns(orgId, workspaceId, undefined, shouldFetch);

  // Global Cmd+K / Ctrl+K shortcut — suppressed when another modal <dialog open> is active
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        const openDialogs = document.querySelectorAll("dialog[open]");
        if (!open && openDialogs.length > 0) {
          return;
        }
        event.preventDefault();
        onOpenChange(!open);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      queueMicrotask(() => inputRef.current?.focus());
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteItem[] = [];

    const quickActions: PaletteItem[] = [
      {
        id: "action:new-credential",
        group: "Actions",
        label: "Create New Credential",
        subtitle: "Define a reusable OB 3.0 course, award, or badge",
        href: "/credentials?new=1",
      },
      {
        id: "action:designs",
        group: "Actions",
        label: "Open Designs & 24 Starters",
        subtitle: "Create or edit certificate and badge templates",
        href: "/designs",
      },
      {
        id: "action:batch",
        group: "Actions",
        label: "Upload Batch Roster (CSV/XLSX)",
        subtitle: "Issue up to 5,000 credentials in Batch Studio",
        href: "/batch",
      },
    ];

    for (const action of quickActions) {
      if (
        !q ||
        action.label.toLowerCase().includes(q) ||
        (action.subtitle?.toLowerCase().includes(q) ?? false)
      ) {
        list.push(action);
      }
    }

    for (const section of navSections) {
      for (const nav of section.items) {
        if (nav.adminOnly && !isOrgAdmin) continue;
        if (
          !q ||
          nav.label.toLowerCase().includes(q) ||
          section.title.toLowerCase().includes(q) ||
          nav.href.toLowerCase().includes(q)
        ) {
          list.push({
            id: `nav:${nav.href}`,
            group: "Navigation",
            label: nav.label,
            subtitle: section.title,
            href: nav.href,
          });
        }
      }
    }

    const achievements = achievementsQuery.data?.items ?? [];
    for (const ach of achievements) {
      if (!q || ach.name.toLowerCase().includes(q) || ach.description.toLowerCase().includes(q)) {
        list.push({
          id: `ach:${ach.id}`,
          group: "Credentials",
          label: ach.name,
          subtitle: `${ach.issuedCount ?? 0} issued`,
          href: `/credentials/${ach.id}`,
        });
      }
    }

    const designs = designsQuery.data?.items ?? [];
    for (const dsn of designs) {
      if (!q || dsn.name.toLowerCase().includes(q) || dsn.kind.toLowerCase().includes(q)) {
        list.push({
          id: `dsn:${dsn.id}`,
          group: "Designs",
          label: dsn.name,
          subtitle: dsn.kind === "BADGE" ? "Digital Badge" : "Certificate",
          href: `/designs/${dsn.id}`,
        });
      }
    }

    return list.slice(0, 30);
  }, [query, navSections, isOrgAdmin, achievementsQuery.data?.items, designsQuery.data?.items]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, items.length]);

  function selectItem(item: PaletteItem) {
    onOpenChange(false);
    router.push(item.href);
  }

  function handleInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onOpenChange(false);
      return;
    }
    if (items.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % items.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const target = items[activeIndex];
      if (target) {
        selectItem(target);
      }
    }
  }

  const groupIcon = (group: PaletteItem["group"]) => {
    if (group === "Actions")
      return <Sparkles className="h-3.5 w-3.5 text-brand" aria-hidden="true" />;
    if (group === "Credentials")
      return <Award className="h-3.5 w-3.5 text-brand" aria-hidden="true" />;
    if (group === "Designs")
      return <Palette className="h-3.5 w-3.5 text-brand" aria-hidden="true" />;
    return <Compass className="h-3.5 w-3.5 text-muted" aria-hidden="true" />;
  };

  return (
    <Dialog
      open={open}
      onClose={() => onOpenChange(false)}
      title="Quick Command"
      description="Jump to pages, Credentials, or Designs."
      maxWidthClass="max-w-lg"
    >
      <div data-testid="command-palette-dialog" className="space-y-3">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            aria-label="Search commands, pages, credentials, and designs"
            data-testid="command-palette-input"
            placeholder="Jump to Analytics, Credentials, Designs…"
            className="h-10 w-full rounded-lg border border-border bg-bg pl-9 pr-3 text-sm text-fg placeholder:text-muted focus:border-brand focus:outline-none"
          />
        </div>

        {items.length === 0 ? (
          <p role="status" className="py-6 text-center text-xs text-muted">
            No matching routes, credentials, or designs found.
          </p>
        ) : (
          <div
            role="listbox"
            aria-label="Command palette results"
            className="max-h-80 space-y-1 overflow-y-auto pr-1"
          >
            {items.map((item, idx) => {
              const selected = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => selectItem(item)}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors cursor-pointer ${
                    selected
                      ? "bg-brand/10 text-fg ring-1 ring-brand/40"
                      : "text-fg hover:bg-surface-elevated"
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {groupIcon(item.group)}
                    <span className="truncate font-medium">{item.label}</span>
                  </span>
                  <span className="shrink-0 text-[11px] text-muted">
                    {item.subtitle ?? item.group}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex items-center justify-between border-t border-border pt-2 text-[11px] text-muted">
          <span>Use ↑↓ to navigate, Enter to jump</span>
          <span>Esc to close</span>
        </div>
      </div>
    </Dialog>
  );
}
