"use client";

import { useState } from "react";
import { hasAsciiControlChars } from "@credify/helpers";

export type UserAvatarSize = "sm" | "md" | "lg";

export interface UserAvatarProps {
  name: string;
  avatarUrl?: string | null;
  size?: UserAvatarSize;
  decorative?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<UserAvatarSize, string> = {
  sm: "h-7 w-7 text-[11px]",
  md: "h-9 w-9 text-xs",
  lg: "h-16 w-16 text-lg",
};

export function sanitizeAvatarUrl(rawUrl: string | null | undefined): string | null {
  const trimmed = rawUrl?.trim() ?? "";
  if (!trimmed || hasAsciiControlChars(trimmed)) {
    return null;
  }
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
      return null;
    }
    try {
      const resolved = new URL(trimmed, "https://credify.invalid");
      if (resolved.origin === "https://credify.invalid") {
        return trimmed;
      }
    } catch {
      return null;
    }
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((segment) => segment.length > 0);
  if (parts.length === 0) {
    return "?";
  }
  if (parts.length === 1) {
    return parts[0]!.slice(0, 2).toUpperCase();
  }
  return `${parts[0]![0] ?? ""}${parts[parts.length - 1]![0] ?? ""}`.toUpperCase();
}

export function UserAvatar({
  name,
  avatarUrl,
  size = "sm",
  decorative = false,
  className = "",
}: UserAvatarProps) {
  const safeAvatarUrl = sanitizeAvatarUrl(avatarUrl);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImage = Boolean(safeAvatarUrl) && failedUrl !== safeAvatarUrl;

  const baseClass = `inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold select-none ${SIZE_CLASSES[size]} ${className}`;

  if (showImage && safeAvatarUrl) {
    return (
      <span className={`${baseClass} border border-border bg-surface-elevated`}>
        <img
          src={safeAvatarUrl}
          alt={decorative ? "" : name}
          onError={() => setFailedUrl(safeAvatarUrl)}
          className="h-full w-full object-cover"
        />
      </span>
    );
  }

  return (
    <span aria-hidden="true" className={`${baseClass} bg-brand text-brand-fg`}>
      {getInitials(name)}
    </span>
  );
}
