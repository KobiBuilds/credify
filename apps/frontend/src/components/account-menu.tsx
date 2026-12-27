"use client";

import Link from "next/link";
import { ChevronDown, Laptop, Lock, LogOut, User } from "lucide-react";
import {
  Badge,
  DropdownMenu,
  DropdownMenuGroup,
  UserAvatar,
  useDropdownMenu,
  type PublicUserDto,
} from "@credify/react-shared";
import { ThemeToggle } from "./theme-toggle";

export interface AccountMenuProps {
  user: PublicUserDto;
  signingOut: boolean;
  onSignOut: () => Promise<void> | void;
}

function AccountMenuPanelBody({ user, signingOut, onSignOut }: AccountMenuProps) {
  const { close } = useDropdownMenu();
  const isVerified = user.emailVerifiedAt !== null;

  return (
    <>
      {/* Identity Header (outside role="menu" for strict WAI-ARIA 1.2 compliance) */}
      <div className="flex items-center gap-3 px-3.5 py-3">
        <UserAvatar name={user.name} avatarUrl={user.avatarUrl} size="md" decorative />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p className="truncate text-xs font-semibold text-fg">{user.name}</p>
            <Badge variant={isVerified ? "success" : "warning"}>
              {isVerified ? "Verified" : "Unverified"}
            </Badge>
          </div>
          <p className="truncate text-xs text-muted">{user.email}</p>
        </div>
      </div>

      {/* Personal Account Navigation Menu */}
      <DropdownMenuGroup
        ariaLabel="Account navigation"
        className="border-t border-border p-1.5 space-y-0.5"
      >
        <Link
          href="/account"
          role="menuitem"
          onClick={() => close()}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium text-fg transition-colors hover:bg-surface-elevated focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand"
        >
          <User className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
          <span>Profile &amp; Preferences</span>
        </Link>
        <Link
          href="/account?tab=security"
          role="menuitem"
          onClick={() => close()}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium text-fg transition-colors hover:bg-surface-elevated focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand"
        >
          <Lock className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
          <span>Password &amp; Security</span>
        </Link>
        <Link
          href="/account?tab=sessions"
          role="menuitem"
          onClick={() => close()}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium text-fg transition-colors hover:bg-surface-elevated focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand"
        >
          <Laptop className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
          <span>Active Sessions</span>
        </Link>
      </DropdownMenuGroup>

      {/* Inline Appearance Switcher (outside role="menu"; keeps popover open on toggle) */}
      <div className="border-t border-border px-3 py-2.5 space-y-2">
        <span className="block text-xs font-medium text-muted">Appearance</span>
        <ThemeToggle fullWidth />
      </div>

      {/* Sign Out Footer */}
      <div className="border-t border-border p-1.5">
        <button
          type="button"
          disabled={signingOut}
          onClick={() => {
            close();
            void onSignOut();
          }}
          data-testid="account-menu-signout"
          aria-label={signingOut ? "Signing out…" : "Sign out"}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-semibold text-danger transition-colors hover:bg-danger/10 disabled:opacity-50 cursor-pointer"
        >
          <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{signingOut ? "Signing out…" : "Sign out"}</span>
        </button>
      </div>
    </>
  );
}

export function AccountMenu({ user, signingOut, onSignOut }: AccountMenuProps) {
  return (
    <DropdownMenu
      panelTestId="account-menu-panel"
      panelClassName="w-72"
      align="right"
      renderTrigger={({ open, toggle, buttonRef, ariaExpanded, ariaControls }) => (
        <button
          ref={buttonRef}
          type="button"
          onClick={toggle}
          aria-expanded={ariaExpanded}
          aria-controls={ariaControls}
          data-testid="account-menu-trigger"
          className="inline-flex items-center gap-2 rounded-full border border-border bg-surface py-1 pl-1.5 pr-2.5 text-fg transition-colors hover:bg-surface-elevated focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand cursor-pointer sm:pr-3"
        >
          <UserAvatar name={user.name} avatarUrl={user.avatarUrl} size="sm" decorative />
          <span className="sr-only sm:not-sr-only max-w-36 truncate text-xs font-medium text-fg">
            {user.name}
          </span>
          <span className="sr-only">, account menu</span>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${
              open ? "rotate-180" : "rotate-0"
            }`}
            aria-hidden="true"
          />
        </button>
      )}
    >
      <AccountMenuPanelBody user={user} signingOut={signingOut} onSignOut={onSignOut} />
    </DropdownMenu>
  );
}
