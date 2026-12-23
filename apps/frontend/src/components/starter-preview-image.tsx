"use client";

import { useEffect, useState } from "react";
import {
  fetchStarterPreviewBlobUrl,
  useVariables,
  type DesignStarterKey,
  type DesignTintModeValue,
} from "@credify/react-shared";

export interface StarterPreviewImageProps {
  orgId: string | undefined;
  workspaceId: string | undefined;
  starterKey: DesignStarterKey;
  tintMode?: DesignTintModeValue;
  accentColorHex?: string | null;
  alt: string;
  transparentBg?: boolean;
  className?: string;
  imgClassName?: string;
}

/**
 * Fetches an authenticated, live brand-tinted starter PNG thumbnail via Blob URL
 * (sending tenant headers x-credify-org / x-credify-workspace) and deterministically
 * revokes the object URL on dependency change or unmount (F030 §4.5).
 */
export function StarterPreviewImage({
  orgId,
  workspaceId,
  starterKey,
  tintMode = "ORG_BRAND",
  accentColorHex,
  alt,
  transparentBg = false,
  className = "",
  imgClassName = "h-full w-full object-contain",
}: StarterPreviewImageProps) {
  const { apiBaseUrl } = useVariables();
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const effectiveHex =
    tintMode === "CUSTOM" && accentColorHex && /^#[0-9A-Fa-f]{6}$/.test(accentColorHex)
      ? accentColorHex
      : undefined;

  useEffect(() => {
    if (!orgId || !workspaceId) return;

    const controller = new AbortController();
    let active = true;
    let createdUrl: string | null = null;
    setFailed(false);

    fetchStarterPreviewBlobUrl(orgId, workspaceId, starterKey, {
      tintMode,
      accentColorHex: effectiveHex,
      signal: controller.signal,
      baseUrl: apiBaseUrl,
    })
      .then((url) => {
        if (!active) {
          URL.revokeObjectURL(url);
          return;
        }
        createdUrl = url;
        setBlobUrl(url);
      })
      .catch(() => {
        if (active && !controller.signal.aborted) {
          setFailed(true);
        }
      });

    return () => {
      active = false;
      controller.abort();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [orgId, workspaceId, starterKey, tintMode, effectiveHex, apiBaseUrl]);

  const checkerboardStyle = transparentBg
    ? {
        backgroundImage:
          "linear-gradient(45deg, rgba(148,163,184,0.18) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.18) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.18) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.18) 75%)",
        backgroundSize: "16px 16px",
        backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
      }
    : undefined;

  return (
    <div className={`relative overflow-hidden ${className}`} style={checkerboardStyle}>
      {blobUrl ? (
        <img src={blobUrl} alt={alt} className={imgClassName} />
      ) : failed ? (
        <div className="flex h-full w-full items-center justify-center p-3 text-center text-xs text-muted">
          Preview unavailable
        </div>
      ) : (
        <div className="h-full w-full animate-pulse bg-surface-elevated/80" aria-hidden="true" />
      )}
    </div>
  );
}
