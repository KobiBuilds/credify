"use client";

import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

export interface DropdownMenuContextValue {
  open: boolean;
  close: (restoreFocus?: boolean) => void;
}

const DropdownMenuContext = createContext<DropdownMenuContextValue | null>(null);

export function useDropdownMenu(): DropdownMenuContextValue {
  const ctx = useContext(DropdownMenuContext);
  if (!ctx) {
    throw new Error("useDropdownMenu must be used inside a DropdownMenu.");
  }
  return ctx;
}

export interface DropdownMenuTriggerRenderProps {
  open: boolean;
  toggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  ariaExpanded: boolean;
  ariaControls: string | undefined;
}

export interface DropdownMenuProps {
  renderTrigger: (props: DropdownMenuTriggerRenderProps) => ReactNode;
  children: ReactNode;
  align?: "left" | "right";
  panelClassName?: string;
  panelTestId?: string;
}

export function DropdownMenu({
  renderTrigger,
  children,
  align = "right",
  panelClassName = "",
  panelTestId,
}: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) {
      buttonRef.current?.focus();
    }
  }, []);

  const toggle = useCallback(() => {
    setOpen((prev) => !prev);
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }

    function handlePointerDown(event: Event) {
      const target = event.target as Node | null;
      if (target && containerRef.current && !containerRef.current.contains(target)) {
        setOpen(false);
      }
    }

    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
      }
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, close]);

  return (
    <DropdownMenuContext.Provider value={{ open, close }}>
      <div ref={containerRef} className="relative inline-block text-left">
        {renderTrigger({
          open,
          toggle,
          buttonRef,
          ariaExpanded: open,
          ariaControls: open ? panelId : undefined,
        })}

        {open ? (
          <div
            id={panelId}
            data-testid={panelTestId}
            className={`absolute top-full z-40 mt-2 max-w-[calc(100vw-2rem)] rounded-2xl border border-border bg-surface text-fg shadow-xl ${
              align === "right" ? "right-0" : "left-0"
            } ${panelClassName}`}
          >
            {children}
          </div>
        ) : null}
      </div>
    </DropdownMenuContext.Provider>
  );
}

export interface DropdownMenuGroupProps {
  ariaLabel: string;
  children: ReactNode;
  className?: string;
}

export function DropdownMenuGroup({ ariaLabel, children, className = "" }: DropdownMenuGroupProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const menuEl = menuRef.current;
    if (!menuEl) {
      return;
    }
    const items = Array.from(
      menuEl.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])'),
    );
    if (items.length === 0) {
      return;
    }

    const currentIndex = items.findIndex((item) => item === document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const nextIndex = currentIndex >= 0 ? (currentIndex + 1) % items.length : 0;
      items[nextIndex]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      const prevIndex =
        currentIndex >= 0 ? (currentIndex - 1 + items.length) % items.length : items.length - 1;
      items[prevIndex]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  }

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={className}
    >
      {children}
    </div>
  );
}
