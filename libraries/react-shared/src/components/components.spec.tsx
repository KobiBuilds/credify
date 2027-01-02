import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "./button.js";
import { Input } from "./input.js";
import { PasswordInput } from "./password-input.js";
import { Select } from "./select.js";
import { Dialog } from "./dialog.js";
import { ToastProvider, useToast } from "./toast.js";
import { Badge } from "./badge.js";
import { DataTable } from "./data-table.js";
import { EmptyState } from "./empty-state.js";
import { ErrorReferenceBadge } from "./error-reference-badge.js";
import { UserAvatar, sanitizeAvatarUrl } from "./user-avatar.js";
import { DropdownMenu, DropdownMenuGroup } from "./dropdown-menu.js";
import { THEME_STORAGE_KEY, ThemeProvider, useTheme } from "../context/theme-context.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("@credify/react-shared owned UI primitives", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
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

  it("renders Button loading state, Input error ARIA attributes, Select options, and Badge", async () => {
    await act(async () => {
      root!.render(
        <div>
          <Button loading>Saving</Button>
          <Input label="Email" error="Invalid email" defaultValue="bad" />
          <Select
            label="Role"
            defaultValue="MEMBER"
            options={[
              { value: "ADMIN", label: "Admin" },
              { value: "MEMBER", label: "Member" },
            ]}
          />
          <Badge variant="milestone">Milestone 1 · F007</Badge>
        </div>,
      );
    });

    const button = container!.querySelector("button")!;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");

    const input = container!.querySelector("input")!;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const errorEl = container!.querySelector('[role="alert"]')!;
    expect(errorEl.textContent).toBe("Invalid email");
    expect(input.getAttribute("aria-describedby")).toContain(errorEl.id);

    const select = container!.querySelector("select")!;
    expect(select.options).toHaveLength(2);
    expect(container!.textContent).toContain("Milestone 1 · F007");
  });

  it("uses native <dialog> element and fires onClose on cancel/Escape", async () => {
    const onClose = vi.fn();
    await act(async () => {
      root!.render(
        <Dialog open={true} onClose={onClose} title="Create Organization">
          <p>Body content</p>
        </Dialog>,
      );
    });

    const dialog = container!.querySelector("dialog")!;
    expect(dialog).not.toBeNull();
    expect(dialog.hasAttribute("open")).toBe(true);

    await act(async () => {
      dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("queues and dismisses notifications via ToastProvider and useToast", async () => {
    let fireToast!: () => void;

    function Trigger() {
      const { toast } = useToast();
      fireToast = () => {
        toast({
          title: "Invite created",
          description: "Link ready to copy",
          variant: "success",
          durationMs: 0,
        });
      };
      return null;
    }

    await act(async () => {
      root!.render(
        <ToastProvider>
          <Trigger />
        </ToastProvider>,
      );
    });

    await act(async () => {
      fireToast();
    });
    expect(container!.textContent).toContain("Invite created");

    const dismissBtn = container!.querySelector(
      'button[aria-label="Dismiss notification"]',
    ) as HTMLButtonElement;
    await act(async () => {
      dismissBtn.click();
    });
    expect(container!.textContent).not.toContain("Invite created");
  });

  it("renders DataTable rows and falls back to EmptyState when empty", async () => {
    interface Row {
      id: string;
      name: string;
    }
    const columns = [{ key: "name", header: "Name", cell: (r: Row) => r.name }];

    await act(async () => {
      root!.render(
        <DataTable
          columns={columns}
          data={[]}
          rowKey={(r) => r.id}
          emptyState={
            <EmptyState
              title="No templates yet"
              description="Coming in M1"
              milestoneBadge="Milestone 1 · F007"
            />
          }
        />,
      );
    });
    expect(container!.textContent).toContain("No templates yet");
    expect(container!.textContent).toContain("Milestone 1 · F007");

    await act(async () => {
      root!.render(
        <DataTable columns={columns} data={[{ id: "1", name: "Alice" }]} rowKey={(r) => r.id} />,
      );
    });
    expect(container!.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(container!.textContent).toContain("Alice");
  });

  it("renders ErrorReferenceBadge with distinct aria-labels, safe clipboard copy, and unmount timer cleanup (F029 AC-5)", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    try {
      await act(async () => {
        root!.render(
          <div>
            <ErrorReferenceBadge referenceId="req-abc-123" />
            <ErrorReferenceBadge label="Job ID" referenceId="job-456" />
            <ErrorReferenceBadge label="Workflow ID" referenceId="wf-789" />
          </div>,
        );
      });

      const defaultBtn = container!.querySelector(
        'button[aria-label="Copy reference ID"]',
      ) as HTMLButtonElement;
      const jobBtn = container!.querySelector(
        'button[aria-label="Copy Job ID"]',
      ) as HTMLButtonElement;
      const wfBtn = container!.querySelector(
        'button[aria-label="Copy Workflow ID"]',
      ) as HTMLButtonElement;

      expect(defaultBtn).not.toBeNull();
      expect(jobBtn).not.toBeNull();
      expect(wfBtn).not.toBeNull();

      await act(async () => {
        defaultBtn.click();
      });
      expect(writeText).toHaveBeenCalledWith("req-abc-123");

      // Unmount while copied reset timer is pending -> should clean up cleanly with zero errors
      await act(async () => {
        root!.unmount();
        root = null;
      });
      vi.advanceTimersByTime(3_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("trims blank referenceId on ToastProvider and extends error toast duration to 8000ms when referenceId is present (F029 AC-5)", async () => {
    vi.useFakeTimers();
    let fireToasts!: () => void;

    function Trigger() {
      const { toast } = useToast();
      fireToasts = () => {
        toast({
          title: "Error with ref",
          description: "Something failed",
          variant: "error",
          referenceId: "  req-err-888  ",
        });
        toast({
          title: "Error with blank ref",
          variant: "error",
          referenceId: "   ",
        });
      };
      return null;
    }

    try {
      await act(async () => {
        root!.render(
          <ToastProvider>
            <Trigger />
          </ToastProvider>,
        );
      });

      await act(async () => {
        fireToasts();
      });

      expect(container!.textContent).toContain("Error with ref");
      expect(container!.textContent).toContain("req-err-888");
      expect(container!.querySelectorAll('button[aria-label="Copy reference ID"]')).toHaveLength(1);

      // After 5000ms, blank-ref error toast (4500ms) is dismissed while ref error toast (8000ms) remains visible
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      expect(container!.textContent).not.toContain("Error with blank ref");
      expect(container!.textContent).toContain("Error with ref");

      // After another 3500ms (8500ms total), ref error toast dismisses
      await act(async () => {
        vi.advanceTimersByTime(3_500);
      });
      expect(container!.textContent).not.toContain("Error with ref");
    } finally {
      vi.useRealTimers();
    }
  });

  it("promotes ToastProvider in the Top Layer via popover='manual', portals into the topmost open Dialog, and returns cleanly on close", async () => {
    const showPopoverCalls: HTMLElement[] = [];
    const hidePopoverCalls: HTMLElement[] = [];
    const openPopovers = new WeakSet<Element>();

    const origShowPopover = HTMLElement.prototype.showPopover;
    const origHidePopover = HTMLElement.prototype.hidePopover;
    const origMatches = Element.prototype.matches;

    HTMLElement.prototype.showPopover = function showPopoverMock() {
      openPopovers.add(this);
      showPopoverCalls.push(this);
    };
    HTMLElement.prototype.hidePopover = function hidePopoverMock() {
      openPopovers.delete(this);
      hidePopoverCalls.push(this);
    };
    Element.prototype.matches = function matchesMock(selector: string) {
      if (selector === ":popover-open") {
        return openPopovers.has(this);
      }
      return origMatches.call(this, selector);
    };

    try {
      let fireToast!: (title: string) => void;
      const onCloseA = vi.fn();
      const onCloseB = vi.fn();

      function Harness({ openA, openB }: { openA: boolean; openB: boolean }) {
        const { toast } = useToast();
        fireToast = (title: string) => {
          toast({ title, variant: "error", durationMs: 0 });
        };
        return (
          <>
            <Dialog open={openA} onClose={onCloseA} title="Dialog A">
              <p>Body A</p>
            </Dialog>
            <Dialog open={openB} onClose={onCloseB} title="Dialog B">
              <p>Body B</p>
            </Dialog>
          </>
        );
      }

      await act(async () => {
        root!.render(
          <ToastProvider>
            <Harness openA={true} openB={false} />
          </ToastProvider>,
        );
      });

      const dialogs = container!.querySelectorAll("dialog");
      const dialogA = dialogs[0]!;
      const dialogB = dialogs[1]!;

      // Firing a toast while Dialog A is open portals the manual popover into Dialog A and promotes it.
      await act(async () => {
        fireToast("Failed to create API key");
      });

      const viewportInA = dialogA.querySelector('[role="status"][popover="manual"]');
      expect(viewportInA).not.toBeNull();
      expect(viewportInA?.textContent).toContain("Failed to create API key");
      expect(openPopovers.has(viewportInA!)).toBe(true);
      expect(showPopoverCalls.length).toBeGreaterThanOrEqual(1);

      // Opening nested Dialog B moves the toast viewport into Dialog B and re-promotes it.
      const prevShowCount = showPopoverCalls.length;
      await act(async () => {
        root!.render(
          <ToastProvider>
            <Harness openA={true} openB={true} />
          </ToastProvider>,
        );
      });

      expect(dialogA.querySelector('[role="status"][popover="manual"]')).toBeNull();
      const viewportInB = dialogB.querySelector('[role="status"][popover="manual"]');
      expect(viewportInB).not.toBeNull();
      expect(viewportInB?.textContent).toContain("Failed to create API key");
      expect(showPopoverCalls.length).toBeGreaterThan(prevShowCount);

      // Clicking Dismiss inside Dialog B dismisses the toast and hides the popover without closing Dialog B.
      const dismissBtn = viewportInB!.querySelector(
        'button[aria-label="Dismiss notification"]',
      ) as HTMLButtonElement;
      await act(async () => {
        dismissBtn.click();
      });
      expect(onCloseB).not.toHaveBeenCalled();
      expect(onCloseA).not.toHaveBeenCalled();
      expect(openPopovers.has(viewportInB!)).toBe(false);
      expect(hidePopoverCalls.length).toBeGreaterThanOrEqual(1);

      // Fire another toast, close both dialogs, and verify the toast stays visible outside dialogs.
      await act(async () => {
        fireToast("Still visible after close");
      });
      await act(async () => {
        root!.render(
          <ToastProvider>
            <Harness openA={false} openB={false} />
          </ToastProvider>,
        );
      });

      expect(dialogA.querySelector('[role="status"][popover="manual"]')).toBeNull();
      expect(dialogB.querySelector('[role="status"][popover="manual"]')).toBeNull();
      const rootViewport = container!.querySelector('[role="status"][popover="manual"]');
      expect(rootViewport).not.toBeNull();
      expect(rootViewport?.textContent).toContain("Still visible after close");
      expect(openPopovers.has(rootViewport!)).toBe(true);
    } finally {
      HTMLElement.prototype.showPopover = origShowPopover;
      HTMLElement.prototype.hidePopover = origHidePopover;
      Element.prototype.matches = origMatches;
    }
  });

  it("syncs Dialog native close event to onClose only when open and avoids double-firing on controlled close", async () => {
    const onClose = vi.fn();
    await act(async () => {
      root!.render(
        <Dialog open={true} onClose={onClose} title="Sync Test">
          <p>Body</p>
        </Dialog>,
      );
    });

    const dialog = container!.querySelector("dialog")!;
    // Native close fired while open={true} should notify React state.
    await act(async () => {
      dialog.dispatchEvent(new Event("close"));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Controlled transition open={true} -> open={false} must not re-fire onClose.
    await act(async () => {
      root!.render(
        <Dialog open={false} onClose={onClose} title="Sync Test">
          <p>Body</p>
        </Dialog>,
      );
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders UserAvatar initials, blocks unsafe URL schemes, and recovers when avatarUrl updates after load error (F038 AC-2, AC-5)", async () => {
    expect(sanitizeAvatarUrl("https://cdn.example.com/a.png")).toBe(
      "https://cdn.example.com/a.png",
    );
    expect(sanitizeAvatarUrl("/api/public/avatars/usr_1/file.png")).toBe(
      "/api/public/avatars/usr_1/file.png",
    );
    expect(sanitizeAvatarUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeAvatarUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(sanitizeAvatarUrl("//evil.example.com/x.png")).toBeNull();
    expect(sanitizeAvatarUrl("/\\evil.example.com/x.png")).toBeNull();
    expect(sanitizeAvatarUrl("/\n/evil.example.com/x.png")).toBeNull();

    await act(async () => {
      root!.render(<UserAvatar name="Ada Lovelace" avatarUrl="javascript:alert(1)" />);
    });
    expect(container!.querySelector("img")).toBeNull();
    expect(container!.textContent).toBe("AL");

    await act(async () => {
      root!.render(
        <UserAvatar name="Ada Lovelace" avatarUrl="https://cdn.example.com/broken.png" />,
      );
    });
    const brokenImg = container!.querySelector("img")!;
    expect(brokenImg).not.toBeNull();
    await act(async () => {
      brokenImg.dispatchEvent(new Event("error"));
    });
    expect(container!.querySelector("img")).toBeNull();
    expect(container!.textContent).toBe("AL");

    await act(async () => {
      root!.render(<UserAvatar name="Ada Lovelace" avatarUrl="https://cdn.example.com/good.png" />);
    });
    const nextImg = container!.querySelector("img")!;
    expect(nextImg).not.toBeNull();
    expect(nextImg.getAttribute("src")).toBe("https://cdn.example.com/good.png");
  });

  it("implements accessible DropdownMenu disclosure popover with inner role=menu keyboard navigation and focus restoration (F038 AC-2)", async () => {
    await act(async () => {
      root!.render(
        <div>
          <button type="button" data-testid="outside-btn">
            Outside
          </button>
          <DropdownMenu
            panelTestId="test-dropdown-panel"
            renderTrigger={({ toggle, buttonRef, ariaExpanded, ariaControls }) => (
              <button
                ref={buttonRef}
                type="button"
                onClick={toggle}
                aria-expanded={ariaExpanded}
                aria-controls={ariaControls}
                data-testid="test-dropdown-trigger"
              >
                Account
              </button>
            )}
          >
            <div>Identity Header</div>
            <DropdownMenuGroup ariaLabel="Account links">
              <a href="/account" role="menuitem">
                Profile
              </a>
              <a href="/account?tab=security" role="menuitem">
                Security
              </a>
              <a href="/account?tab=sessions" role="menuitem">
                Sessions
              </a>
            </DropdownMenuGroup>
          </DropdownMenu>
        </div>,
      );
    });

    const trigger = container!.querySelector(
      '[data-testid="test-dropdown-trigger"]',
    ) as HTMLButtonElement;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-controls")).toBeNull();

    await act(async () => {
      trigger.click();
    });
    const panel = container!.querySelector('[data-testid="test-dropdown-panel"]') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.getAttribute("role")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(panel.id);

    const menu = panel.querySelector('[role="menu"]') as HTMLElement;
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(items).toHaveLength(3);
    items[0]!.focus();
    expect(document.activeElement).toBe(items[0]);

    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(document.activeElement).toBe(items[1]);

    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(document.activeElement).toBe(items[2]);

    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    });
    expect(document.activeElement).toBe(items[0]);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container!.querySelector('[data-testid="test-dropdown-panel"]')).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);

    await act(async () => {
      trigger.click();
    });
    expect(container!.querySelector('[data-testid="test-dropdown-panel"]')).not.toBeNull();
    const outsideBtn = container!.querySelector('[data-testid="outside-btn"]') as HTMLButtonElement;
    await act(async () => {
      outsideBtn.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(container!.querySelector('[data-testid="test-dropdown-panel"]')).toBeNull();
  });

  it("keeps DataTable scroll container keyboard-focusable, Dialog viewport-bounded, and Toast long tokens wrapped (QA-003, QA-004, QA-010)", async () => {
    let fireLongToast!: () => void;

    function ToastTrigger() {
      const { toast } = useToast();
      fireLongToast = () => {
        toast({
          title: "Copied DID",
          description:
            "did:web:app.example.test:api:organizations:0196f8a2-b3c4-7abc-8def-0123456789ab",
          variant: "success",
          durationMs: 0,
        });
      };
      return null;
    }

    await act(async () => {
      root!.render(
        <ToastProvider>
          <ToastTrigger />
          <DataTable
            columns={[{ key: "id", header: "ID", cell: (r: { id: string }) => r.id }]}
            data={[{ id: "row-1" }]}
            rowKey={(r) => r.id}
          />
          <Dialog open={true} onClose={vi.fn()} title="Navigation" footer={<Button>Done</Button>}>
            <div>Scrollable content</div>
          </Dialog>
        </ToastProvider>,
      );
    });

    const tableScrollWrapper = container!.querySelector("table")?.parentElement;
    expect(tableScrollWrapper?.getAttribute("tabindex")).toBe("0");
    expect(tableScrollWrapper?.className).toContain("overflow-x-auto");

    const dialogEl = container!.querySelector("dialog");
    expect(dialogEl?.className).toContain("max-h-[calc(100dvh-2rem)]");
    expect(dialogEl?.className).toContain("overflow-hidden");
    const scrollableBody = Array.from(dialogEl?.querySelectorAll("div") ?? []).find((el) =>
      el.className.includes("overflow-y-auto"),
    );
    expect(scrollableBody).toBeDefined();
    expect(scrollableBody?.className).toContain("min-h-0");

    await act(async () => {
      fireLongToast();
    });
    const descriptionEl = Array.from(document.querySelectorAll("p")).find((p) =>
      p.textContent?.includes("did:web:app.example.test"),
    );
    expect(descriptionEl?.className).toContain("break-words");
    expect(descriptionEl?.className).toContain("[overflow-wrap:anywhere]");
    const dismissBtn = document.querySelector('button[aria-label="Dismiss notification"]');
    expect(dismissBtn?.className).toContain("shrink-0");
  });

  it("toggles PasswordInput visibility with accessible labels and preserves error ARIA linkage (QA-008)", async () => {
    await act(async () => {
      root!.render(<PasswordInput label="Password" error="Too short" defaultValue="secret123" />);
    });

    const input = container!.querySelector("input") as HTMLInputElement;
    const toggleBtn = container!.querySelector("button") as HTMLButtonElement;
    expect(input.type).toBe("password");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(toggleBtn.getAttribute("aria-label")).toBeNull();
    expect(toggleBtn.textContent).toBe("Show password");
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");
    expect(toggleBtn.type).toBe("button");

    await act(async () => {
      toggleBtn.click();
    });
    expect(input.type).toBe("text");
    expect(toggleBtn.textContent).toBe("Hide password");
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      toggleBtn.click();
    });
    expect(input.type).toBe("password");
    expect(toggleBtn.textContent).toBe("Show password");
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");
  });

  it("syncs stored ThemeProvider preference on mount without SSR mismatch (QA-001)", async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "dark");
    document.documentElement.dataset.theme = "dark";

    function Probe() {
      const { preference, resolvedTheme, setPreference } = useTheme();
      return (
        <div>
          <span data-testid="pref">{preference}</span>
          <span data-testid="resolved">{resolvedTheme}</span>
          <button type="button" onClick={() => setPreference("light")}>
            Switch Light
          </button>
        </div>
      );
    }

    try {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <Probe />
          </ThemeProvider>,
        );
      });

      expect(container!.querySelector('[data-testid="pref"]')?.textContent).toBe("dark");
      expect(container!.querySelector('[data-testid="resolved"]')?.textContent).toBe("dark");
      expect(document.documentElement.dataset.theme).toBe("dark");

      const btn = container!.querySelector("button") as HTMLButtonElement;
      await act(async () => {
        btn.click();
      });
      expect(container!.querySelector('[data-testid="pref"]')?.textContent).toBe("light");
      expect(document.documentElement.dataset.theme).toBe("light");
      expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    } finally {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    }
  });
});
