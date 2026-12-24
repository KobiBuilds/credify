import type {
  DesignKindValue,
  DesignOverlayElement,
  DesignPresetValue,
  DesignStarterKey,
  DesignTintModeValue,
} from "@credify/helpers";
import type { DesignTemplateRecord } from "../database/repositories/design-template.repository.js";
import type { RenderDesignConfig } from "./credential-render.service.js";

export interface DesignRenderSnapshot {
  sourceDesignId: string;
  name: string;
  kind: "CERTIFICATE" | "BADGE";
  preset: string;
  widthPx: number;
  heightPx: number;
  transparentBg: boolean;
  starterKey: string | null;
  tintMode: "ORG_BRAND" | "CUSTOM" | "ORIGINAL";
  accentColorHex: string | null;
  backgroundStorageKey: string | null;
  backgroundContentType: string | null;
  elementsJson: unknown;
  sourceDesignUpdatedAt: string;
}

export interface CredentialDesignSnapshotJson {
  certificate: DesignRenderSnapshot | null;
  badge: DesignRenderSnapshot | null;
  capturedAt: string;
}

export function toDesignRenderSnapshot(design: DesignTemplateRecord): DesignRenderSnapshot {
  return {
    sourceDesignId: design.id,
    name: design.name,
    kind: design.kind === "BADGE" ? "BADGE" : "CERTIFICATE",
    preset: design.preset,
    widthPx: design.widthPx,
    heightPx: design.heightPx,
    transparentBg: design.transparentBg,
    starterKey: design.starterKey ?? null,
    tintMode:
      design.tintMode === "CUSTOM"
        ? "CUSTOM"
        : design.tintMode === "ORIGINAL"
          ? "ORIGINAL"
          : "ORG_BRAND",
    accentColorHex: design.accentColorHex ?? null,
    backgroundStorageKey: design.backgroundStorageKey ?? null,
    backgroundContentType: design.backgroundContentType ?? null,
    elementsJson: structuredClone(design.elementsJson),
    sourceDesignUpdatedAt: design.updatedAt.toISOString(),
  };
}

function isDesignRenderSnapshot(value: unknown): value is DesignRenderSnapshot {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.sourceDesignId === "string" &&
    typeof obj.name === "string" &&
    (obj.kind === "CERTIFICATE" || obj.kind === "BADGE") &&
    typeof obj.preset === "string" &&
    typeof obj.widthPx === "number" &&
    typeof obj.heightPx === "number" &&
    typeof obj.transparentBg === "boolean" &&
    typeof obj.tintMode === "string" &&
    typeof obj.sourceDesignUpdatedAt === "string"
  );
}

export function parseCredentialDesignSnapshot(raw: unknown): CredentialDesignSnapshotJson | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.capturedAt !== "string") {
    return null;
  }
  const cert =
    obj.certificate === null
      ? null
      : isDesignRenderSnapshot(obj.certificate)
        ? obj.certificate
        : null;
  const badge = obj.badge === null ? null : isDesignRenderSnapshot(obj.badge) ? obj.badge : null;
  if (!cert && !badge) {
    return null;
  }
  return {
    certificate: cert,
    badge,
    capturedAt: obj.capturedAt,
  };
}

export function snapshotToRenderDesignConfig(snapshot: DesignRenderSnapshot): RenderDesignConfig {
  return {
    kind: snapshot.kind as DesignKindValue,
    preset: snapshot.preset as DesignPresetValue,
    widthPx: snapshot.widthPx,
    heightPx: snapshot.heightPx,
    transparentBg: snapshot.transparentBg,
    starterKey: (snapshot.starterKey as DesignStarterKey | null) ?? null,
    tintMode: snapshot.tintMode as DesignTintModeValue,
    accentColorHex: snapshot.accentColorHex,
    backgroundStorageKey: snapshot.backgroundStorageKey,
    backgroundContentType: snapshot.backgroundContentType,
    elements: Array.isArray(snapshot.elementsJson)
      ? (snapshot.elementsJson as DesignOverlayElement[])
      : [],
  };
}
