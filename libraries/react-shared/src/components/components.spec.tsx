import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Button } from "./button.js";
import { Input } from "./input.js";
import { Select } from "./select.js";
import { Dialog } from "./dialog.js";
import { ToastProvider, useToast } from "./toast.js";
import { Badge } from "./badge.js";
import { DataTable } from "./data-table.js";
import { EmptyState } from "./empty-state.js";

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
});
