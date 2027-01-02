"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme, type ThemePreference } from "@credify/react-shared";

const OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  icon: typeof Sun;
}> = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

export interface ThemeToggleProps {
  fullWidth?: boolean;
}

export function ThemeToggle({ fullWidth = false }: ThemeToggleProps = {}) {
  const { preference, setPreference } = useTheme();

  return (
    <div
      role="group"
      aria-label="Theme preference"
      className={
        fullWidth
          ? "grid w-full grid-cols-3 items-center rounded-lg border border-border bg-surface-elevated p-0.5"
          : "inline-flex items-center rounded-lg border border-border bg-surface-elevated p-0.5"
      }
    >
      {OPTIONS.map(({ value, label, icon: Icon }) => {
        const active = preference === value;
        return (
          <button
            key={value}
            type="button"
            onClick={() => setPreference(value)}
            aria-pressed={active}
            aria-label={`Use ${label} theme`}
            title={`${label} theme`}
            className={`inline-flex min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 items-center justify-center gap-1 rounded-md px-2.5 py-1.5 sm:px-2 sm:py-1 text-xs font-medium transition-colors cursor-pointer ${
              active ? "bg-surface text-fg shadow-xs" : "text-muted hover:text-fg"
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className={fullWidth ? "" : "sr-only sm:not-sr-only"}>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
