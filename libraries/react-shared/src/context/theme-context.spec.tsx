import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
  ThemeProvider,
  useTheme,
  type ThemeContextValue,
} from "./theme-context.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ThemeProvider & THEME_INIT_SCRIPT", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  let listeners: Array<(e: MediaQueryListEvent) => void> = [];
  let prefersDark = false;

  beforeEach(() => {
    listeners = [];
    prefersDark = false;
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    document.documentElement.style.colorScheme = "";

    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("dark") ? prefersDark : !prefersDark,
        media: query,
        addEventListener: (_event: string, cb: (e: MediaQueryListEvent) => void) => {
          listeners.push(cb);
        },
        removeEventListener: (_event: string, cb: (e: MediaQueryListEvent) => void) => {
          listeners = listeners.filter((l) => l !== cb);
        },
      })),
    });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
  });

  it("initializes document dataset.theme before paint via THEME_INIT_SCRIPT", () => {
    prefersDark = true;
    new Function(THEME_INIT_SCRIPT)();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");

    window.localStorage.setItem(THEME_STORAGE_KEY, "light");
    new Function(THEME_INIT_SCRIPT)();
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("defaults to system, responds to matchMedia changes, and persists explicit preference", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    let ctx!: ThemeContextValue;
    function Consumer() {
      ctx = useTheme();
      return null;
    }

    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Consumer />
        </ThemeProvider>,
      );
    });

    expect(ctx.preference).toBe("system");
    expect(ctx.resolvedTheme).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");

    await act(async () => {
      prefersDark = true;
      for (const listener of listeners) {
        listener({ matches: true } as MediaQueryListEvent);
      }
    });
    expect(ctx.resolvedTheme).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");

    await act(async () => {
      ctx.setPreference("light");
    });
    expect(ctx.preference).toBe("light");
    expect(ctx.resolvedTheme).toBe("light");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });
});
