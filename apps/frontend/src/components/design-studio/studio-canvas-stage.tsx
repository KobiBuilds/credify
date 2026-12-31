"use client";

import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import {
  AlignCenterHorizontal,
  ArrowDown,
  ArrowUp,
  Copy,
  Image as ImageIcon,
  Lock,
  MoreHorizontal,
  QrCode,
  Trash2,
  Unlock,
} from "lucide-react";
import {
  Badge,
  fitDesignTextToBox,
  resolveEffectiveFontWeight,
  type DesignKindValue,
  type DesignOverlayElement,
  type DesignStarterKey,
  type DesignTintModeValue,
} from "@credify/react-shared";
import { StarterPreviewImage } from "../starter-preview-image";
import {
  CHECKERBOARD_STYLE,
  QUICK_BINDINGS,
  detectTextDir,
  hasDynamicBinding,
  isWideScriptText,
  resolveCanvasCssFontFamily,
  resolveOverlayAssetUrl,
  resolvePreviewBindingText,
  type StudioPopoverId,
  type StudioSampleData,
} from "./studio-types";

export interface StudioCanvasStageProps {
  orgId: string | undefined;
  workspaceId: string | undefined;
  apiBaseUrl: string;
  allowLoopbackHttp: boolean;
  canManage: boolean;
  designKind: DesignKindValue;
  widthPx: number;
  heightPx: number;
  transparentBg: boolean;
  starterKey: DesignStarterKey | null;
  tintMode: DesignTintModeValue;
  accentColorHex: string;
  safeBgUrl: string | null;
  orgLogoUrl: string | null;
  elements: DesignOverlayElement[];
  selectedId: string | null;
  lockedIds: ReadonlySet<string>;
  canvasMode: "sample" | "tags";
  snapEnabled: boolean;
  zoomPct: number;
  sampleData: StudioSampleData;
  openPopover: StudioPopoverId;
  onSelectElement: (id: string | null) => void;
  onDoubleClickText: (id: string) => void;
  onTogglePopover: (id: StudioPopoverId) => void;
  onZoomChange: (pct: number) => void;
  onPushUndoSnapshot: () => void;
  onUpdateElementLive: (
    id: string,
    updater: (el: DesignOverlayElement) => DesignOverlayElement,
  ) => void;
  onInsertInlineAttribute: (elementId: string, binding: string) => void;
  onCenterHorizontal: (id: string) => void;
  onMoveLayer: (id: string, delta: 1 | -1) => void;
  onToggleLock: (id: string) => void;
  onDuplicateLayer: (id: string) => void;
  onDeleteLayer: (id: string) => void;
}

interface ActiveDrag {
  elementId: string;
  mode: "move" | "resize";
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
  originW: number;
  originH: number;
  snapshotPushed: boolean;
}

export function StudioCanvasStage({
  orgId,
  workspaceId,
  apiBaseUrl,
  allowLoopbackHttp,
  canManage,
  designKind,
  widthPx,
  heightPx,
  transparentBg,
  starterKey,
  tintMode,
  accentColorHex,
  safeBgUrl,
  orgLogoUrl,
  elements,
  selectedId,
  lockedIds,
  canvasMode,
  snapEnabled,
  zoomPct,
  sampleData,
  openPopover,
  onSelectElement,
  onDoubleClickText,
  onTogglePopover,
  onZoomChange,
  onPushUndoSnapshot,
  onUpdateElementLive,
  onInsertInlineAttribute,
  onCenterHorizontal,
  onMoveLayer,
  onToggleLock,
  onDuplicateLayer,
  onDeleteLayer,
}: StudioCanvasStageProps) {
  const isBadge = designKind === "BADGE";
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ActiveDrag | null>(null);
  const [renderedWidth, setRenderedWidth] = useState(isBadge ? 440 : 760);
  const [snapGuideX, setSnapGuideX] = useState(false);
  const [snapGuideY, setSnapGuideY] = useState(false);

  // Measure rendered canvas width continuously (desktop, mobile, and zoom slider)
  useEffect(() => {
    const node = canvasRef.current;
    if (!node) return;
    const measure = () => {
      const w = node.getBoundingClientRect().width;
      if (w > 0) setRenderedWidth(w);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(measure);
    obs.observe(node);
    return () => obs.disconnect();
  }, [widthPx, heightPx, zoomPct, isBadge]);

  // Compute exact WYSIWYG scale from ACTIVE LOCAL widthPx (never stale persisted design.widthPx)
  const canvasScale = Math.max(0.1, renderedWidth / Math.max(1, widthPx));
  const baseMaxPx = isBadge ? 440 : widthPx < heightPx ? 560 : 780;
  const zoomedMaxPx = Math.round(baseMaxPx * (zoomPct / 100));

  const selectedElement = elements.find((el) => el.id === selectedId) ?? null;

  function startPointerInteraction(
    e: ReactPointerEvent<HTMLElement>,
    el: DesignOverlayElement,
    mode: "move" | "resize",
  ) {
    e.stopPropagation();
    onSelectElement(el.id);
    if (!canManage || lockedIds.has(el.id)) return;

    const ew = el.type === "qr" ? el.size : el.width;
    const eh = el.type === "qr" ? el.size : el.height;
    dragRef.current = {
      elementId: el.id,
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: el.x,
      originY: el.y,
      originW: ew,
      originH: eh,
      snapshotPushed: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    const canvas = canvasRef.current;
    if (!drag || !canvas) return;

    const rect = canvas.getBoundingClientRect();
    const scale = Math.max(0.05, rect.width / Math.max(1, widthPx));
    const dx = Math.round((e.clientX - drag.startClientX) / scale);
    const dy = Math.round((e.clientY - drag.startClientY) / scale);

    if (!drag.snapshotPushed && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
      onPushUndoSnapshot();
      drag.snapshotPushed = true;
    }
    if (!drag.snapshotPushed) return;

    if (drag.mode === "resize") {
      onUpdateElementLive(drag.elementId, (cur) => {
        if (cur.type === "qr") {
          const maxSize = Math.min(widthPx - cur.x, heightPx - cur.y);
          const nextSize = Math.max(48, Math.min(maxSize, drag.originW + Math.max(dx, dy)));
          return { ...cur, size: nextSize };
        }
        const nextW = Math.max(60, Math.min(widthPx - cur.x, drag.originW + dx));
        const nextH = Math.max(32, Math.min(heightPx - cur.y, drag.originH + dy));
        return { ...cur, width: nextW, height: nextH };
      });
      return;
    }

    let nextX = Math.max(0, Math.min(widthPx - drag.originW, drag.originX + dx));
    let nextY = Math.max(0, Math.min(heightPx - drag.originH, drag.originY + dy));
    let hitCenterX = false;
    let hitCenterY = false;

    if (snapEnabled) {
      const threshLogical = Math.round(8 / scale);
      const centerX = nextX + drag.originW / 2;
      const centerY = nextY + drag.originH / 2;
      if (Math.abs(centerX - widthPx / 2) <= threshLogical) {
        nextX = Math.round(widthPx / 2 - drag.originW / 2);
        hitCenterX = true;
      }
      if (Math.abs(centerY - heightPx / 2) <= threshLogical) {
        nextY = Math.round(heightPx / 2 - drag.originH / 2);
        hitCenterY = true;
      }
    }

    setSnapGuideX(hitCenterX);
    setSnapGuideY(hitCenterY);

    onUpdateElementLive(drag.elementId, (cur) => ({ ...cur, x: nextX, y: nextY }));
  }

  function handlePointerUp() {
    dragRef.current = null;
    setSnapGuideX(false);
    setSnapGuideY(false);
  }

  // Compute sibling-overlay floating pill placement (outside <div role="button"> & overflow-hidden!)
  function renderFloatingPill() {
    if (!selectedElement || !canManage) return null;
    const ew = selectedElement.type === "qr" ? selectedElement.size : selectedElement.width;
    const eh = selectedElement.type === "qr" ? selectedElement.size : selectedElement.height;
    const centerXPct = Math.max(16, Math.min(84, ((selectedElement.x + ew / 2) / widthPx) * 100));
    const topPct = (selectedElement.y / heightPx) * 100;
    const placeBelow = topPct < 14;
    const bottomPct = ((selectedElement.y + eh) / heightPx) * 100;
    const isLocked = lockedIds.has(selectedElement.id);
    const idx = elements.findIndex((x) => x.id === selectedElement.id);

    return (
      <div
        data-testid="floating-element-pill"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          left: `${centerXPct}%`,
          top: placeBelow ? `calc(${bottomPct}% + 10px)` : `calc(${topPct}% - 44px)`,
        }}
        className="absolute z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-border bg-surface px-1.5 py-1 text-xs shadow-lg"
      >
        {selectedElement.type === "text" && (
          <div className="relative">
            <button
              type="button"
              aria-label="Insert dynamic attribute"
              aria-expanded={openPopover === "inlineAttr"}
              title="Insert dynamic attribute"
              onClick={() => onTogglePopover(openPopover === "inlineAttr" ? null : "inlineAttr")}
              className="inline-flex h-7 items-center justify-center rounded-lg px-1.5 font-mono font-bold text-success hover:bg-surface-elevated cursor-pointer"
            >
              [+]
            </button>
            {openPopover === "inlineAttr" && (
              <div className="absolute left-0 top-full z-40 mt-1.5 w-56 space-y-1.5 rounded-xl border border-border bg-surface p-2.5 shadow-xl">
                <div className="font-semibold text-fg">Insert Attribute</div>
                <div className="flex flex-wrap gap-1">
                  {QUICK_BINDINGS.map((q) => (
                    <button
                      key={q.value}
                      type="button"
                      onClick={() => onInsertInlineAttribute(selectedElement.id, q.value)}
                      className="rounded-md border border-border bg-bg px-2 py-1 text-xs text-fg hover:bg-surface-elevated cursor-pointer"
                    >
                      {q.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <button
          type="button"
          aria-label="Duplicate selected layer"
          title="Duplicate (⌘D)"
          onClick={() => onDuplicateLayer(selectedElement.id)}
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-fg hover:bg-surface-elevated cursor-pointer"
        >
          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <button
          type="button"
          aria-label="Delete selected layer"
          title="Delete"
          disabled={isLocked}
          onClick={() => onDeleteLayer(selectedElement.id)}
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-danger hover:bg-danger/10 disabled:opacity-35 cursor-pointer"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <div className="relative">
          <button
            type="button"
            aria-label="More layer actions"
            aria-expanded={openPopover === "moreMenu"}
            title="Arrange & Lock"
            onClick={() => onTogglePopover(openPopover === "moreMenu" ? null : "moreMenu")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-fg hover:bg-surface-elevated cursor-pointer"
          >
            <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          {openPopover === "moreMenu" && (
            <div className="absolute right-0 top-full z-40 mt-1.5 w-48 space-y-0.5 rounded-xl border border-border bg-surface p-1.5 shadow-xl">
              <button
                type="button"
                disabled={isLocked}
                onClick={() => onCenterHorizontal(selectedElement.id)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-fg hover:bg-surface-elevated disabled:opacity-40 cursor-pointer"
              >
                <AlignCenterHorizontal className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                <span>Center Horizontally</span>
              </button>
              <button
                type="button"
                disabled={idx >= elements.length - 1}
                onClick={() => onMoveLayer(selectedElement.id, 1)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-fg hover:bg-surface-elevated disabled:opacity-40 cursor-pointer"
              >
                <ArrowUp className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                <span>Bring Forward</span>
              </button>
              <button
                type="button"
                disabled={idx <= 0}
                onClick={() => onMoveLayer(selectedElement.id, -1)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-fg hover:bg-surface-elevated disabled:opacity-40 cursor-pointer"
              >
                <ArrowDown className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                <span>Send Backward</span>
              </button>
              <button
                type="button"
                onClick={() => onToggleLock(selectedElement.id)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-fg hover:bg-surface-elevated cursor-pointer"
              >
                {isLocked ? (
                  <Unlock className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                ) : (
                  <Lock className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                )}
                <span>{isLocked ? "Unlock Layer" : "Lock Layer"}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      onPointerDown={(e) => {
        const target = e.target as HTMLElement;
        if (
          target.closest('[data-canvas-layer="true"]') ||
          target.closest('[data-testid="floating-element-pill"]') ||
          target.closest('[data-testid="studio-zoom-bar"]') ||
          target.closest('[data-testid="badge-legibility-strip"]')
        ) {
          return;
        }
        onSelectElement(null);
      }}
      className="relative flex min-h-[520px] flex-1 flex-col items-center justify-center px-4 pt-6 pb-5 sm:px-8"
    >
      {/* Relative wrapper OUTSIDE overflow-hidden so sibling Floating Pill never clips */}
      <div className="relative w-full transition-all" style={{ maxWidth: `${zoomedMaxPx}px` }}>
        {/* Interactive Canvas Sheet */}
        <div
          ref={canvasRef}
          data-testid="design-overlay-canvas"
          className="relative w-full overflow-hidden rounded-sm border border-border bg-white shadow-xl"
          style={{
            aspectRatio: `${widthPx} / ${heightPx}`,
            ...(transparentBg ? CHECKERBOARD_STYLE : {}),
          }}
        >
          {/* Background Layer: eager full-res Starter or uploaded custom background */}
          {starterKey ? (
            <StarterPreviewImage
              orgId={orgId}
              workspaceId={workspaceId}
              starterKey={starterKey}
              tintMode={tintMode}
              accentColorHex={tintMode === "CUSTOM" ? accentColorHex : null}
              alt="Design starter background"
              transparentBg={false}
              thumb={false}
              lazy={false}
              className="pointer-events-none absolute inset-0 h-full w-full"
              imgClassName={`h-full w-full ${isBadge ? "object-contain" : "object-cover"}`}
            />
          ) : safeBgUrl ? (
            <img
              src={safeBgUrl}
              alt="Custom design background"
              className={`pointer-events-none absolute inset-0 h-full w-full ${
                isBadge ? "object-contain" : "object-cover"
              }`}
            />
          ) : (
            <div className="pointer-events-none absolute inset-4 rounded border border-dashed border-border/80" />
          )}

          {/* Magnetic Center Snap Guide Lines */}
          {snapGuideX && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-1/2 z-20 w-px border-l border-dashed border-brand"
            />
          )}
          {snapGuideY && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-1/2 z-20 h-px border-t border-dashed border-brand"
            />
          )}

          {/* Overlay Elements */}
          {elements.map((el, idx) => {
            const isSelected = selectedId === el.id;
            const isLocked = lockedIds.has(el.id);
            const isDynamicAttr = el.type === "text" && hasDynamicBinding(el.binding);
            const ew = el.type === "qr" ? el.size : el.width;
            const eh = el.type === "qr" ? el.size : el.height;

            const leftPct = (el.x / widthPx) * 100;
            const topPct = (el.y / heightPx) * 100;
            const widthPct = (ew / widthPx) * 100;
            const heightPct = (eh / heightPx) * 100;

            const outlineClass = isSelected
              ? isDynamicAttr
                ? "ring-2 ring-success bg-success/10"
                : "ring-2 ring-brand bg-brand/5"
              : isDynamicAttr
                ? "hover:ring-1 hover:ring-success/80"
                : "hover:ring-1 hover:ring-brand/70";

            const resolvedText =
              el.type === "text"
                ? canvasMode === "tags"
                  ? el.binding
                  : resolvePreviewBindingText(el.binding, el.dateFormat ?? "iso", sampleData)
                : "";

            const layerLabel =
              el.type === "text"
                ? `Text layer: ${resolvedText || el.binding}`
                : el.type === "qr"
                  ? "Verification QR Code layer"
                  : el.type === "logo"
                    ? "Org Logo layer"
                    : el.binding
                      ? `Image layer: ${el.binding}`
                      : "Image layer";

            return (
              <div
                key={el.id}
                role="button"
                tabIndex={0}
                aria-label={layerLabel}
                data-canvas-layer="true"
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectElement(el.id);
                  }
                }}
                onPointerDown={(e) => startPointerInteraction(e, el, "move")}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (el.type === "text" && canManage) {
                    onDoubleClickText(el.id);
                  }
                }}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                  zIndex: idx + 5,
                  touchAction: "none",
                }}
                className={`absolute select-none rounded-[2px] ${
                  isLocked || !canManage ? "cursor-default" : "cursor-move"
                } ${outlineClass}`}
              >
                {el.type === "text" &&
                  (() => {
                    const rawText = resolvedText;
                    const wide = isWideScriptText(rawText, el.fontFamily);
                    const fit = fitDesignTextToBox(rawText, el, wide);
                    const cssPx = Math.max(8, Math.round(fit.fittedFontSize * canvasScale));
                    const weight = resolveEffectiveFontWeight(el.fontFamily, el.fontWeight);
                    const dir = detectTextDir(rawText, el.direction);
                    return (
                      <div
                        dir={dir}
                        style={{
                          fontFamily: resolveCanvasCssFontFamily(el.fontFamily),
                          fontSize: `${cssPx}px`,
                          fontWeight: weight,
                          color: el.color,
                          lineHeight: 1.25,
                          textAlign: el.align,
                          justifyContent:
                            el.align === "left"
                              ? "flex-start"
                              : el.align === "right"
                                ? "flex-end"
                                : "center",
                        }}
                        className={`flex h-full w-full items-center overflow-hidden px-1 ${
                          canvasMode === "tags"
                            ? "border border-dashed border-success/70 bg-success/10"
                            : ""
                        }`}
                      >
                        <span className="break-words">{rawText}</span>
                      </div>
                    );
                  })()}

                {el.type === "qr" && (
                  <div
                    style={{
                      backgroundColor: el.backgroundColor ?? "#ffffff",
                      color: el.foregroundColor ?? "#0f172a",
                    }}
                    className="flex h-full w-full items-center justify-center rounded border border-border/70 p-1"
                  >
                    <QrCode className="h-full w-full" aria-hidden="true" />
                  </div>
                )}

                {el.type === "logo" && (
                  <div className="flex h-full w-full items-center justify-center overflow-hidden">
                    {orgLogoUrl ? (
                      <img
                        src={orgLogoUrl}
                        alt="Organization logo"
                        className={`pointer-events-none h-full w-full ${
                          el.objectFit === "cover" ? "object-cover" : "object-contain"
                        }`}
                      />
                    ) : (
                      <div
                        data-testid={`canvas-logo-placeholder-${el.id}`}
                        title="Organization logo slot — upload your logo in Settings → Brand Kit"
                        className={`flex h-full w-full items-center justify-center rounded border border-dashed transition-opacity ${
                          isSelected
                            ? "border-brand/70 bg-brand/5 text-brand opacity-100"
                            : "border-border/60 bg-transparent text-muted opacity-40 hover:opacity-85"
                        }`}
                      >
                        <ImageIcon
                          className="h-4 w-4 max-h-[65%] max-w-[65%] shrink-0"
                          aria-hidden="true"
                        />
                      </div>
                    )}
                  </div>
                )}

                {el.type === "image" &&
                  (() => {
                    const assetUrl = el.storageKey
                      ? resolveOverlayAssetUrl(el.storageKey, apiBaseUrl, allowLoopbackHttp)
                      : null;
                    return assetUrl ? (
                      <img
                        src={assetUrl}
                        alt="Design overlay image"
                        data-testid={`canvas-image-layer-${el.id}`}
                        className={`pointer-events-none h-full w-full ${
                          el.objectFit === "cover" ? "object-cover" : "object-contain"
                        }`}
                        style={
                          el.borderRadius ? { borderRadius: `${el.borderRadius}px` } : undefined
                        }
                      />
                    ) : (
                      <div
                        data-testid={`canvas-image-layer-${el.id}`}
                        className="flex h-full w-full items-center justify-center gap-1 rounded border border-dashed border-border bg-surface/80 text-xs text-muted"
                      >
                        <ImageIcon className="h-4 w-4" aria-hidden="true" />
                        <span>{el.binding ?? "Image"}</span>
                      </div>
                    );
                  })()}

                {/* Corner Resize Handle (visual non-button handle inside drag container) */}
                {isSelected && canManage && !isLocked && (
                  <span
                    aria-hidden="true"
                    onPointerDown={(e) => startPointerInteraction(e, el, "resize")}
                    onPointerMove={(e) => {
                      e.stopPropagation();
                      handlePointerMove(e);
                    }}
                    onPointerUp={(e) => {
                      e.stopPropagation();
                      handlePointerUp();
                    }}
                    onPointerCancel={(e) => {
                      e.stopPropagation();
                      handlePointerUp();
                    }}
                    className={`absolute -right-1.5 -bottom-1.5 h-3 w-3 rounded-full border-2 bg-surface cursor-nwse-resize ${
                      isDynamicAttr ? "border-success" : "border-brand"
                    }`}
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Sibling Overlay: Floating Element Pill (Zero nested-interactive WCAG violations & zero clipping!) */}
        {renderFloatingPill()}
      </div>

      {/* Badge Multi-Size Legibility Strip (Preserves data-testid="badge-legibility-strip") */}
      {isBadge && (
        <div
          data-testid="badge-legibility-strip"
          className="mt-5 w-full max-w-md rounded-xl border border-border bg-surface p-3 text-xs"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="font-medium text-muted">Badge Legibility Preview</span>
            <Badge variant="success">64px · 160px · 512px</Badge>
          </div>
          <div className="flex items-end justify-around gap-3 text-muted">
            {[
              { px: 64, boxPx: 40, box: "h-10 w-10" },
              { px: 160, boxPx: 64, box: "h-16 w-16" },
              { px: 512, boxPx: 96, box: "h-24 w-24" },
            ].map((sz) => {
              const previewScale =
                widthPx > 0 && heightPx > 0 ? Math.min(sz.boxPx / widthPx, sz.boxPx / heightPx) : 0;
              const scaledW = widthPx * previewScale;
              const scaledH = heightPx * previewScale;
              return (
                <div key={sz.px} className="flex flex-col items-center gap-1">
                  <div
                    className={`relative ${sz.box} overflow-hidden rounded-full ring-1 ring-border`}
                    style={transparentBg ? CHECKERBOARD_STYLE : undefined}
                  >
                    {starterKey ? (
                      <StarterPreviewImage
                        orgId={orgId}
                        workspaceId={workspaceId}
                        starterKey={starterKey}
                        tintMode={tintMode}
                        accentColorHex={tintMode === "CUSTOM" ? accentColorHex : null}
                        alt={`Badge ${sz.px}px preview`}
                        transparentBg={false}
                        thumb
                        lazy={false}
                        className="h-full w-full"
                      />
                    ) : safeBgUrl ? (
                      <img
                        src={safeBgUrl}
                        alt={`Badge ${sz.px}px preview`}
                        className="h-full w-full object-contain"
                      />
                    ) : null}

                    {elements.length > 0 && previewScale > 0 && (
                      <div
                        aria-hidden="true"
                        data-testid={`badge-legibility-overlay-${sz.px}`}
                        className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
                      >
                        <div
                          style={{
                            width: `${scaledW}px`,
                            height: `${scaledH}px`,
                          }}
                          className="relative shrink-0 overflow-hidden"
                        >
                          <div
                            style={{
                              width: `${widthPx}px`,
                              height: `${heightPx}px`,
                              transform: `scale(${previewScale})`,
                              transformOrigin: "top left",
                            }}
                            className="relative"
                          >
                            {elements.map((el, idx) => {
                              const ew = el.type === "qr" ? el.size : el.width;
                              const eh = el.type === "qr" ? el.size : el.height;

                              if (el.type === "logo") {
                                if (!orgLogoUrl) return null;
                                return (
                                  <img
                                    key={el.id}
                                    src={orgLogoUrl}
                                    alt=""
                                    style={{
                                      position: "absolute",
                                      left: `${el.x}px`,
                                      top: `${el.y}px`,
                                      width: `${ew}px`,
                                      height: `${eh}px`,
                                      zIndex: idx + 1,
                                    }}
                                    className={
                                      el.objectFit === "cover" ? "object-cover" : "object-contain"
                                    }
                                  />
                                );
                              }

                              if (el.type === "image") {
                                const assetUrl = el.storageKey
                                  ? resolveOverlayAssetUrl(
                                      el.storageKey,
                                      apiBaseUrl,
                                      allowLoopbackHttp,
                                    )
                                  : null;
                                if (!assetUrl) return null;
                                return (
                                  <img
                                    key={el.id}
                                    src={assetUrl}
                                    alt=""
                                    style={{
                                      position: "absolute",
                                      left: `${el.x}px`,
                                      top: `${el.y}px`,
                                      width: `${ew}px`,
                                      height: `${eh}px`,
                                      zIndex: idx + 1,
                                      ...(el.borderRadius
                                        ? { borderRadius: `${el.borderRadius}px` }
                                        : {}),
                                    }}
                                    className={
                                      el.objectFit === "cover" ? "object-cover" : "object-contain"
                                    }
                                  />
                                );
                              }

                              if (el.type === "qr") {
                                return (
                                  <div
                                    key={el.id}
                                    style={{
                                      position: "absolute",
                                      left: `${el.x}px`,
                                      top: `${el.y}px`,
                                      width: `${ew}px`,
                                      height: `${eh}px`,
                                      zIndex: idx + 1,
                                      backgroundColor: el.backgroundColor ?? "#ffffff",
                                      color: el.foregroundColor ?? "#0f172a",
                                    }}
                                    className="flex items-center justify-center rounded p-1"
                                  >
                                    <QrCode className="h-full w-full" aria-hidden="true" />
                                  </div>
                                );
                              }

                              const rawText = resolvePreviewBindingText(
                                el.binding,
                                el.dateFormat ?? "iso",
                                sampleData,
                              );
                              const wide = isWideScriptText(rawText, el.fontFamily);
                              const fit = fitDesignTextToBox(rawText, el, wide);
                              const weight = resolveEffectiveFontWeight(
                                el.fontFamily,
                                el.fontWeight,
                              );
                              const dir = detectTextDir(rawText, el.direction);
                              return (
                                <div
                                  key={el.id}
                                  dir={dir}
                                  style={{
                                    position: "absolute",
                                    left: `${el.x}px`,
                                    top: `${el.y}px`,
                                    width: `${ew}px`,
                                    height: `${eh}px`,
                                    zIndex: idx + 1,
                                    fontFamily: resolveCanvasCssFontFamily(el.fontFamily),
                                    fontSize: `${fit.fittedFontSize}px`,
                                    fontWeight: weight,
                                    color: el.color,
                                    lineHeight: 1.25,
                                    textAlign: el.align,
                                    justifyContent:
                                      el.align === "left"
                                        ? "flex-start"
                                        : el.align === "right"
                                          ? "flex-end"
                                          : "center",
                                  }}
                                  className="flex items-center overflow-hidden px-1"
                                >
                                  <span className="break-words">{rawText}</span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                  <span>{sz.px}px</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Quiet Bottom-Right Zoom Slider (60%–140% + clickable 100% reset) */}
      <div
        data-testid="studio-zoom-bar"
        className="mt-6 flex w-full flex-wrap items-center justify-between gap-2 text-xs text-muted"
      >
        <span>Double-click text to edit · Click margin or press Esc for Canvas settings</span>
        <div className="inline-flex items-center gap-2.5 rounded-full border border-border bg-surface px-3 py-1">
          <input
            type="range"
            min={60}
            max={140}
            step={5}
            aria-label="Canvas zoom"
            value={zoomPct}
            onChange={(e) => onZoomChange(Number(e.target.value) || 100)}
            className="w-24 accent-brand cursor-pointer"
          />
          <button
            type="button"
            title="Reset zoom to 100%"
            onClick={() => onZoomChange(100)}
            className="w-10 text-right font-mono text-fg hover:underline cursor-pointer"
          >
            {zoomPct}%
          </button>
        </div>
      </div>
    </div>
  );
}
