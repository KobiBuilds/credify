"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  clearClientSessionHint,
  setClientSessionHint,
  setTenantForbiddenObserver,
  useAuthMe,
  type AuthMeOrgSummary,
  type AuthMeResponseDto,
  type AuthMeWorkspaceSummary,
  type PublicUserDto,
} from "@credify/react-shared";

export const ACTIVE_ORG_STORAGE_KEY = "credify:activeOrgId";

export function activeWorkspaceStorageKey(orgId: string): string {
  return `credify:activeWorkspaceId:${orgId}`;
}

export function persistActiveTenantSelection(orgId: string, workspaceId?: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(ACTIVE_ORG_STORAGE_KEY, orgId);
    if (workspaceId) {
      window.localStorage.setItem(activeWorkspaceStorageKey(orgId), workspaceId);
    }
  } catch {
    // Ignore restricted storage environments
  }
}

function readStoredOrgId(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage.getItem(ACTIVE_ORG_STORAGE_KEY);
  } catch {
    return null;
  }
}

function readStoredWorkspaceId(orgId: string): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage.getItem(activeWorkspaceStorageKey(orgId));
  } catch {
    return null;
  }
}

export interface TenantContextValue {
  user: PublicUserDto;
  organizations: readonly AuthMeOrgSummary[];
  activeOrg: AuthMeOrgSummary;
  activeWorkspace: AuthMeWorkspaceSummary;
  setActiveOrgId: (orgId: string) => void;
  setActiveWorkspaceId: (workspaceId: string) => void;
  refreshSession: () => Promise<AuthMeResponseDto | undefined>;
}

const TenantContext = createContext<TenantContextValue | null>(null);

export function useTenant(): TenantContextValue {
  const ctx = useContext(TenantContext);
  if (!ctx) {
    throw new Error("useTenant must be used inside a TenantProvider.");
  }
  return ctx;
}

export function TenantProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { data: me, error, isLoading, mutate } = useAuthMe(true);

  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(() => readStoredOrgId());
  const [selectedWorkspaceByOrg, setSelectedWorkspaceByOrg] = useState<Record<string, string>>({});
  const forbiddenRevalidateInflightRef = useRef<Promise<void> | null>(null);

  const organizations = useMemo(() => me?.organizations ?? [], [me?.organizations]);

  const activeOrg = useMemo<AuthMeOrgSummary | null>(() => {
    if (organizations.length === 0) {
      return null;
    }
    if (selectedOrgId) {
      const match = organizations.find((org) => org.id === selectedOrgId);
      if (match) {
        return match;
      }
    }
    return organizations[0] ?? null;
  }, [organizations, selectedOrgId]);

  const activeWorkspace = useMemo<AuthMeWorkspaceSummary | null>(() => {
    if (!activeOrg || activeOrg.workspaces.length === 0) {
      return null;
    }
    const preferredWsId =
      selectedWorkspaceByOrg[activeOrg.id] ?? readStoredWorkspaceId(activeOrg.id);
    if (preferredWsId) {
      const match = activeOrg.workspaces.find((ws) => ws.id === preferredWsId);
      if (match) {
        return match;
      }
    }
    return activeOrg.workspaces.find((ws) => ws.isDefault) ?? activeOrg.workspaces[0] ?? null;
  }, [activeOrg, selectedWorkspaceByOrg]);

  const activeOrgIdRef = useRef<string | null>(null);
  const activeWorkspaceIdRef = useRef<string | null>(null);
  activeOrgIdRef.current = activeOrg?.id ?? null;
  activeWorkspaceIdRef.current = activeWorkspace?.id ?? null;

  const setActiveOrgId = useCallback((orgId: string) => {
    setSelectedOrgId(orgId);
    persistActiveTenantSelection(orgId);
  }, []);

  const setActiveWorkspaceId = useCallback(
    (workspaceId: string) => {
      if (!activeOrg) {
        return;
      }
      setSelectedWorkspaceByOrg((prev) => ({
        ...prev,
        [activeOrg.id]: workspaceId,
      }));
      persistActiveTenantSelection(activeOrg.id, workspaceId);
    },
    [activeOrg],
  );

  // Persist resolved org & workspace selection to localStorage when valid
  useEffect(() => {
    if (activeOrg && activeWorkspace) {
      persistActiveTenantSelection(activeOrg.id, activeWorkspace.id);
    }
  }, [activeOrg, activeWorkspace]);

  // Redirect unauthenticated users to /login?returnTo=... and 0-org users to /onboarding
  useEffect(() => {
    if (isLoading) {
      return;
    }

    if (error && error.statusCode === 401) {
      clearClientSessionHint();
      const query = searchParams?.toString();
      const currentPath = `${pathname || "/"}${query ? `?${query}` : ""}`;
      router.replace(`/login?returnTo=${encodeURIComponent(currentPath)}`);
      return;
    }

    if (me?.user) {
      setClientSessionHint();
    }

    if (me && me.organizations.length === 0) {
      const fromTry = searchParams?.get("from") === "try";
      router.replace(fromTry ? "/onboarding?from=try" : "/onboarding");
    }
  }, [error, isLoading, me, pathname, router, searchParams]);

  // Deduped 403 membership revalidation: only switch tenant or redirect if active org/workspace
  // disappeared from refreshed me.organizations (never reset on role/permission 403s).
  useEffect(() => {
    setTenantForbiddenObserver(() => {
      if (forbiddenRevalidateInflightRef.current) {
        return;
      }

      const task = (async () => {
        try {
          const refreshed = await mutate();
          if (!refreshed) {
            return;
          }
          if (refreshed.organizations.length === 0) {
            router.replace("/onboarding");
            return;
          }

          const currentOrgId = activeOrgIdRef.current;
          const currentWsId = activeWorkspaceIdRef.current;
          const stillOrg = refreshed.organizations.find((o) => o.id === currentOrgId);

          if (!stillOrg) {
            const fallbackOrg = refreshed.organizations[0];
            if (fallbackOrg) {
              setSelectedOrgId(fallbackOrg.id);
              const fallbackWs =
                fallbackOrg.workspaces.find((w) => w.isDefault) ?? fallbackOrg.workspaces[0];
              persistActiveTenantSelection(fallbackOrg.id, fallbackWs?.id);
            }
            return;
          }

          if (currentWsId && !stillOrg.workspaces.some((w) => w.id === currentWsId)) {
            const fallbackWs =
              stillOrg.workspaces.find((w) => w.isDefault) ?? stillOrg.workspaces[0];
            if (fallbackWs) {
              setSelectedWorkspaceByOrg((prev) => ({
                ...prev,
                [stillOrg.id]: fallbackWs.id,
              }));
              persistActiveTenantSelection(stillOrg.id, fallbackWs.id);
            }
          }
        } finally {
          forbiddenRevalidateInflightRef.current = null;
        }
      })();

      forbiddenRevalidateInflightRef.current = task;
    });

    return () => {
      setTenantForbiddenObserver(null);
    };
  }, [mutate, router]);

  if (isLoading || (!me && !error)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg text-muted">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-border border-t-brand" />
          <p className="text-sm">Loading workspace...</p>
        </div>
      </div>
    );
  }

  if (error || !me || !activeOrg || !activeWorkspace) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-bg text-muted">
        <p className="text-sm">Redirecting...</p>
      </div>
    );
  }

  const value: TenantContextValue = {
    user: me.user,
    organizations,
    activeOrg,
    activeWorkspace,
    setActiveOrgId,
    setActiveWorkspaceId,
    refreshSession: () => mutate(),
  };

  return <TenantContext.Provider value={value}>{children}</TenantContext.Provider>;
}
