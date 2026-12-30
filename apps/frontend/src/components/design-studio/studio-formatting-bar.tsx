"use client";

import { type ChangeEvent, type RefObject } from "react";
import Link from "next/link";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Award,
  ChevronDown,
  Eye,
  Grid2x2,
  Redo2,
  RotateCw,
  SlidersHorizontal,
  Undo2,
  Upload,
} from "lucide-react";
import {
  BRAND_HEX_COLOR_REGEX,
  Badge,
  Button,
  Input,
  Select,
  computeContrastRatio,
  resolveEffectiveFontWeight,
  type DesignDateFormat,
  type DesignElementAlign,
  type DesignFontFamily,
  type DesignImageElement,
  type DesignKindValue,
  type DesignLogoElement,
  type DesignOverlayElement,
  type DesignPresetValue,
  type DesignQrElement,
  type DesignTextElement,
  type DesignTintModeValue,
} from "@credify/react-shared";
import {
  BUILTIN_FONT_SPECS,
  DATE_FORMAT_OPTIONS,
  hasDateBinding,
  type StudioPopoverId,
} from "./studio-types";

export interface StudioFormattingBarProps {
  designId: string;
  designKind: DesignKindValue;
  canManage: boolean;
  // Document / Canvas state
  description: string;
  preset: DesignPresetValue;
  widthPx: number;
  heightPx: number;
  transparentBg: boolean;
  tintMode: DesignTintModeValue;
  accentColorHex: string;
  orgBrandColor: string;
  hasCustomBackground: boolean;
  uploadingBg: boolean;
  uploadingAsset: boolean;
  // Active selection & popover
  selectedElement: DesignOverlayElement | null;
  openPopover: StudioPopoverId;
  onTogglePopover: (id: StudioPopoverId) => void;
  onDeselectToCanvas: () => void;
  // Document mutations
  onDescriptionChange: (val: string) => void;
  onTransparentBgChange: (val: boolean) => void;
  onTintModeChange: (mode: DesignTintModeValue) => void;
  onAccentHexChange: (hex: string) => void;
  onTriggerBgUpload: () => void;
  onClearBackground: () => void;
  onChangePaperPreset: (preset: Exclude<DesignPresetValue, "CUSTOM" | "BADGE_SQUARE">) => void;
  // Element mutations (caller records undo snapshot)
  onUpdateElement: (
    id: string,
    updater: (el: DesignOverlayElement) => DesignOverlayElement,
    recordUndo?: boolean,
  ) => void;
  replaceAssetInputRef: RefObject<HTMLInputElement | null>;
  onReplaceImageFile: (e: ChangeEvent<HTMLInputElement>, elementId: string) => void;
  // Undo / Redo & Row 2 stage controls
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  canvasMode: "sample" | "tags";
  onCanvasModeChange: (mode: "sample" | "tags") => void;
  snapEnabled: boolean;
  onToggleSnap: () => void;
  onOpenPreview: () => void;
}

const BRAND_SWATCHES = ["#4338ca", "#0f172a", "#0f766e", "#92400e", "#334155"];

export function StudioFormattingBar({
  designId,
  designKind,
  canManage,
  description,
  preset,
  widthPx,
  heightPx,
  transparentBg,
  tintMode,
  accentColorHex,
  orgBrandColor,
  hasCustomBackground,
  uploadingBg,
  uploadingAsset,
  selectedElement,
  openPopover,
  onTogglePopover,
  onDeselectToCanvas,
  onDescriptionChange,
  onTransparentBgChange,
  onTintModeChange,
  onAccentHexChange,
  onTriggerBgUpload,
  onClearBackground,
  onChangePaperPreset,
  onUpdateElement,
  replaceAssetInputRef,
  onReplaceImageFile,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  canvasMode,
  onCanvasModeChange,
  snapEnabled,
  onToggleSnap,
  onOpenPreview,
}: StudioFormattingBarProps) {
  const isBadge = designKind === "BADGE";
  const isA4 = preset === "A4_LANDSCAPE" || preset === "A4_PORTRAIT";
  const isLetter = preset === "LETTER_LANDSCAPE" || preset === "LETTER_PORTRAIT";
  const isPortrait = preset === "A4_PORTRAIT" || preset === "LETTER_PORTRAIT";

  const effectiveTintColor =
    tintMode === "CUSTOM" && BRAND_HEX_COLOR_REGEX.test(accentColorHex)
      ? accentColorHex
      : tintMode === "ORG_BRAND" && BRAND_HEX_COLOR_REGEX.test(orgBrandColor)
        ? orgBrandColor
        : "#4338ca";

  const brandSwatches = Array.from(
    new Set([
      ...(BRAND_HEX_COLOR_REGEX.test(orgBrandColor) ? [orgBrandColor.toLowerCase()] : []),
      ...BRAND_SWATCHES,
    ]),
  ).slice(0, 6);

  const newCredentialHref =
    designKind === "BADGE"
      ? `/credentials?new=1&badgeDesignId=${encodeURIComponent(designId)}`
      : `/credentials?new=1&certificateDesignId=${encodeURIComponent(designId)}`;

  function renderPositionPopover(el: DesignOverlayElement) {
    const isQr = el.type === "qr";
    const wVal = isQr ? el.size : el.width;
    const hVal = isQr ? el.size : el.height;
    return (
      <div className="relative" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          aria-expanded={openPopover === "position"}
          onClick={() => onTogglePopover(openPopover === "position" ? null : "position")}
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-bg px-2.5 text-xs text-muted hover:bg-surface-elevated hover:text-fg cursor-pointer"
        >
          <span>Position</span>
          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        {openPopover === "position" && (
          <div className="absolute right-0 top-full z-40 mt-1.5 w-64 space-y-2.5 rounded-xl border border-border bg-surface p-3 shadow-xl">
            <div className="text-xs font-semibold text-fg">Coordinates (px)</div>
            <div className="grid grid-cols-2 gap-2">
              <Input
                label="X"
                type="number"
                disabled={!canManage}
                value={String(el.x)}
                onChange={(e) => {
                  const nx = Math.max(
                    0,
                    Math.min(widthPx, Math.round(Number(e.target.value) || 0)),
                  );
                  onUpdateElement(el.id, (cur) => ({ ...cur, x: nx }));
                }}
              />
              <Input
                label="Y"
                type="number"
                disabled={!canManage}
                value={String(el.y)}
                onChange={(e) => {
                  const ny = Math.max(
                    0,
                    Math.min(heightPx, Math.round(Number(e.target.value) || 0)),
                  );
                  onUpdateElement(el.id, (cur) => ({ ...cur, y: ny }));
                }}
              />
              <Input
                label={isQr ? "Size" : "Width"}
                type="number"
                disabled={!canManage}
                value={String(wVal)}
                onChange={(e) => {
                  const nw = Math.max(
                    24,
                    Math.min(widthPx, Math.round(Number(e.target.value) || 40)),
                  );
                  onUpdateElement(el.id, (cur) =>
                    cur.type === "qr" ? { ...cur, size: nw } : { ...cur, width: nw },
                  );
                }}
              />
              {!isQr && (
                <Input
                  label="Height"
                  type="number"
                  disabled={!canManage}
                  value={String(hVal)}
                  onChange={(e) => {
                    const nh = Math.max(
                      24,
                      Math.min(heightPx, Math.round(Number(e.target.value) || 40)),
                    );
                    onUpdateElement(el.id, (cur) =>
                      cur.type === "qr" ? cur : { ...cur, height: nh },
                    );
                  }}
                />
              )}
            </div>
            {el.type === "image" && (
              <details className="border-t border-border pt-2 text-xs">
                <summary className="cursor-pointer font-medium text-muted hover:text-fg">
                  Advanced (Storage Key)
                </summary>
                <div className="mt-2 space-y-1.5">
                  <Input
                    label="Storage Key"
                    disabled={!canManage}
                    value={el.storageKey ?? ""}
                    onChange={(e) => {
                      const val = e.target.value;
                      onUpdateElement(el.id, (cur) =>
                        cur.type === "image" ? { ...cur, storageKey: val } : cur,
                      );
                    }}
                  />
                  {el.source === "binding" && el.binding && (
                    <p className="font-mono text-xs text-muted">Binding: {el.binding}</p>
                  )}
                </div>
              </details>
            )}
          </div>
        )}
      </div>
    );
  }

  function renderTextControls(el: DesignTextElement) {
    const singleWeight = el.fontFamily === "GreatVibes" || el.fontFamily === "NotoSansCJK";
    const effectiveWeight = resolveEffectiveFontWeight(el.fontFamily, el.fontWeight);
    const isScaling = el.minFontSize < el.maxFontSize;
    const isCustomOrgFont = !BUILTIN_FONT_SPECS.some((f) => f.value === el.fontFamily);
    const fontOptions = [
      ...BUILTIN_FONT_SPECS.map((f) => ({ value: f.value, label: f.label })),
      ...(isCustomOrgFont ? [{ value: el.fontFamily, label: el.fontFamily }] : []),
    ];

    const stepFontSize = (delta: number) => {
      if (!canManage) return;
      onUpdateElement(el.id, (cur) => {
        if (cur.type !== "text") return cur;
        const nextMax = Math.max(6, Math.min(400, cur.maxFontSize + delta));
        const curScaling = cur.minFontSize < cur.maxFontSize;
        const nextMin = curScaling ? Math.max(4, Math.min(cur.minFontSize, nextMax)) : nextMax;
        return { ...cur, minFontSize: nextMin, maxFontSize: nextMax };
      });
    };

    const toggleScaling = (checked: boolean) => {
      if (!canManage) return;
      onUpdateElement(el.id, (cur) => {
        if (cur.type !== "text") return cur;
        const nextMin = checked
          ? Math.max(4, Math.min(cur.maxFontSize, Math.round(cur.maxFontSize * 0.55)))
          : cur.maxFontSize;
        return { ...cur, minFontSize: nextMin };
      });
    };

    return (
      <>
        <div className="w-36">
          <Select
            aria-label="Font family"
            disabled={!canManage}
            value={el.fontFamily}
            onChange={(e) => {
              const nextFamily = e.target.value as DesignFontFamily;
              onUpdateElement(el.id, (cur) =>
                cur.type === "text" ? { ...cur, fontFamily: nextFamily } : cur,
              );
            }}
            options={fontOptions}
            className="h-8 py-1 text-xs"
          />
        </div>

        <div className="w-28">
          <Select
            aria-label="Font weight"
            disabled={!canManage || singleWeight}
            title={
              singleWeight ? `${el.fontFamily} is single-weight (clamped to 400)` : "Font weight"
            }
            value={String(effectiveWeight)}
            onChange={(e) => {
              const nextWeight = Number(e.target.value) === 700 ? 700 : 400;
              onUpdateElement(el.id, (cur) =>
                cur.type === "text" ? { ...cur, fontWeight: nextWeight } : cur,
              );
            }}
            options={[
              { value: "400", label: "Regular" },
              { value: "700", label: "Bold" },
            ]}
            className="h-8 py-1 text-xs"
          />
        </div>

        {/* Inline Font Size Stepper (- 60 +) */}
        <div className="inline-flex h-8 items-center overflow-hidden rounded-lg border border-border bg-bg">
          <button
            type="button"
            aria-label="Decrease font size"
            disabled={!canManage || el.maxFontSize <= 6}
            onClick={() => stepFontSize(-4)}
            className="h-full w-7 text-fg hover:bg-surface-elevated disabled:opacity-35 cursor-pointer"
          >
            −
          </button>
          <span className="min-w-[34px] px-1.5 text-center font-mono text-xs text-fg">
            {el.maxFontSize}
          </span>
          <button
            type="button"
            aria-label="Increase font size"
            disabled={!canManage || el.maxFontSize >= 400}
            onClick={() => stepFontSize(4)}
            className="h-full w-7 text-fg hover:bg-surface-elevated disabled:opacity-35 cursor-pointer"
          >
            +
          </button>
        </div>

        {/* Inline AutoShrink Scaling Checkbox + Bounds Popover */}
        <div className="relative inline-flex items-center" onClick={(e) => e.stopPropagation()}>
          <label className="inline-flex h-8 items-center gap-1.5 rounded-l-lg pl-2 pr-1 text-xs text-fg hover:bg-surface-elevated cursor-pointer">
            <input
              type="checkbox"
              disabled={!canManage}
              checked={isScaling}
              onChange={(e) => toggleScaling(e.target.checked)}
              className="accent-brand cursor-pointer"
            />
            <span>Scaling</span>
          </label>
          <button
            type="button"
            aria-label="Configure AutoShrink bounds and direction"
            aria-expanded={openPopover === "scaling"}
            onClick={() => onTogglePopover(openPopover === "scaling" ? null : "scaling")}
            className="inline-flex h-8 items-center rounded-r-lg px-1.5 text-muted hover:bg-surface-elevated hover:text-fg cursor-pointer"
          >
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          {openPopover === "scaling" && (
            <div className="absolute left-0 top-full z-40 mt-1.5 w-64 space-y-2.5 rounded-xl border border-border bg-surface p-3 shadow-xl">
              <div className="text-xs font-semibold text-fg">AutoShrink &amp; Layout</div>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  label="Min px"
                  type="number"
                  min={4}
                  max={el.maxFontSize}
                  disabled={!canManage}
                  value={String(el.minFontSize)}
                  onChange={(e) => {
                    const nextMin = Math.max(
                      4,
                      Math.min(el.maxFontSize, Math.round(Number(e.target.value) || 4)),
                    );
                    onUpdateElement(el.id, (cur) =>
                      cur.type === "text" ? { ...cur, minFontSize: nextMin } : cur,
                    );
                  }}
                />
                <Input
                  label="Max px"
                  type="number"
                  min={6}
                  max={400}
                  disabled={!canManage}
                  value={String(el.maxFontSize)}
                  onChange={(e) => {
                    const nextMax = Math.max(
                      6,
                      Math.min(400, Math.round(Number(e.target.value) || 6)),
                    );
                    onUpdateElement(el.id, (cur) =>
                      cur.type === "text"
                        ? {
                            ...cur,
                            maxFontSize: nextMax,
                            minFontSize: Math.min(cur.minFontSize, nextMax),
                          }
                        : cur,
                    );
                  }}
                />
                <Input
                  label="Max lines"
                  type="number"
                  min={1}
                  max={6}
                  disabled={!canManage}
                  value={String(el.maxLines ?? 2)}
                  onChange={(e) => {
                    const nextLines = Math.max(
                      1,
                      Math.min(6, Math.round(Number(e.target.value) || 1)),
                    );
                    onUpdateElement(el.id, (cur) =>
                      cur.type === "text" ? { ...cur, maxLines: nextLines } : cur,
                    );
                  }}
                />
                <Select
                  label="Direction"
                  disabled={!canManage}
                  value={el.direction ?? "auto"}
                  onChange={(e) => {
                    const dir = e.target.value as "auto" | "ltr" | "rtl";
                    onUpdateElement(el.id, (cur) =>
                      cur.type === "text" ? { ...cur, direction: dir } : cur,
                    );
                  }}
                  options={[
                    { value: "auto", label: "Auto" },
                    { value: "ltr", label: "LTR" },
                    { value: "rtl", label: "RTL" },
                  ]}
                  className="py-1.5 text-xs"
                />
              </div>
            </div>
          )}
        </div>

        <span className="h-5 w-px bg-border" aria-hidden="true" />

        {/* Clean 'A' Color Button + Brand Swatches Popover */}
        <div className="relative" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            aria-label="Text color"
            aria-expanded={openPopover === "color"}
            onClick={() => onTogglePopover(openPopover === "color" ? null : "color")}
            className="inline-flex h-8 w-8 flex-col items-center justify-center rounded-lg hover:bg-surface-elevated cursor-pointer"
          >
            <span className="text-xs font-bold leading-none text-fg">A</span>
            <span
              className="mt-0.5 h-1 w-4 rounded-full border border-border/60"
              style={{ backgroundColor: el.color }}
            />
          </button>
          {openPopover === "color" && (
            <div className="absolute left-0 top-full z-40 mt-1.5 w-60 space-y-2.5 rounded-xl border border-border bg-surface p-3 shadow-xl">
              <div className="text-xs font-semibold text-fg">Text Color</div>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="Pick text color"
                  disabled={!canManage}
                  value={BRAND_HEX_COLOR_REGEX.test(el.color) ? el.color : "#0f172a"}
                  onChange={(e) => {
                    const c = e.target.value;
                    onUpdateElement(
                      el.id,
                      (cur) => (cur.type === "text" ? { ...cur, color: c } : cur),
                      false,
                    );
                  }}
                  className="h-8 w-10 rounded border border-border bg-transparent cursor-pointer"
                />
                <Input
                  aria-label="Text color hex"
                  disabled={!canManage}
                  value={el.color}
                  onChange={(e) => {
                    const c = e.target.value;
                    onUpdateElement(el.id, (cur) =>
                      cur.type === "text" ? { ...cur, color: c } : cur,
                    );
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <div className="text-xs text-muted">Org Brand Swatches</div>
                <div className="flex flex-wrap gap-1.5">
                  {brandSwatches.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      disabled={!canManage}
                      aria-label={`Apply color ${hex}`}
                      onClick={() =>
                        onUpdateElement(el.id, (cur) =>
                          cur.type === "text" ? { ...cur, color: hex } : cur,
                        )
                      }
                      className="h-6 w-6 rounded-full border border-border cursor-pointer"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Alignment Icon Group */}
        <div className="inline-flex items-center gap-0.5">
          {(
            [
              { val: "left", label: "Align left", Icon: AlignLeft },
              { val: "center", label: "Align center", Icon: AlignCenter },
              { val: "right", label: "Align right", Icon: AlignRight },
            ] as const
          ).map(({ val, label, Icon }) => (
            <button
              key={val}
              type="button"
              aria-label={label}
              aria-pressed={el.align === val}
              disabled={!canManage}
              onClick={() =>
                onUpdateElement(el.id, (cur) =>
                  cur.type === "text" ? { ...cur, align: val as DesignElementAlign } : cur,
                )
              }
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md cursor-pointer disabled:opacity-40 ${
                el.align === val
                  ? "bg-brand/10 text-brand"
                  : "text-muted hover:bg-surface-elevated hover:text-fg"
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ))}
        </div>

        {/* Conditional UTC Date Format Select (only when date binding present) */}
        {hasDateBinding(el.binding) && (
          <div className="w-40">
            <Select
              aria-label="Date format"
              disabled={!canManage}
              value={el.dateFormat ?? "iso"}
              onChange={(e) => {
                const df = e.target.value as DesignDateFormat;
                onUpdateElement(el.id, (cur) =>
                  cur.type === "text" ? { ...cur, dateFormat: df } : cur,
                );
              }}
              options={[...DATE_FORMAT_OPTIONS]}
              className="h-8 py-1 text-xs"
            />
          </div>
        )}

        {/* Edit Text / Binding Popover */}
        <div className="relative" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            aria-expanded={openPopover === "textedit"}
            onClick={() => onTogglePopover(openPopover === "textedit" ? null : "textedit")}
            className="inline-flex h-8 items-center rounded-lg px-2.5 text-xs font-medium text-muted hover:bg-surface-elevated hover:text-fg cursor-pointer"
          >
            Edit Text
          </button>
          {openPopover === "textedit" && (
            <div className="absolute left-0 top-full z-40 mt-1.5 w-72 space-y-2 rounded-xl border border-border bg-surface p-3 shadow-xl">
              <Input
                label="Text / Dynamic Binding"
                autoFocus
                disabled={!canManage}
                value={el.binding}
                onChange={(e) => {
                  const val = e.target.value;
                  onUpdateElement(el.id, (cur) =>
                    cur.type === "text" ? { ...cur, binding: val } : cur,
                  );
                }}
              />
              <p className="text-xs text-muted">
                Supports static copy and merge fields like <code>{"{{recipient_name}}"}</code>.
              </p>
            </div>
          )}
        </div>

        {renderPositionPopover(el)}
      </>
    );
  }

  function renderQrControls(el: DesignQrElement) {
    const fg = el.foregroundColor ?? "#0f172a";
    const bg = el.backgroundColor ?? "#ffffff";
    const ratio = computeContrastRatio(fg, bg);
    const passes = ratio >= 4.5;

    return (
      <>
        <span className="rounded-md bg-bg px-2 py-1 text-xs font-medium text-fg">
          Verification QR
        </span>
        <label className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-bg px-2 text-xs text-muted cursor-pointer">
          <span>FG</span>
          <input
            type="color"
            aria-label="QR foreground color"
            disabled={!canManage}
            value={BRAND_HEX_COLOR_REGEX.test(fg) ? fg : "#0f172a"}
            onChange={(e) => {
              const nextFg = e.target.value;
              onUpdateElement(
                el.id,
                (cur) => (cur.type === "qr" ? { ...cur, foregroundColor: nextFg } : cur),
                false,
              );
            }}
            className="h-5 w-5 rounded border-0 bg-transparent cursor-pointer"
          />
        </label>
        <label className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-bg px-2 text-xs text-muted cursor-pointer">
          <span>BG</span>
          <input
            type="color"
            aria-label="QR background color"
            disabled={!canManage}
            value={BRAND_HEX_COLOR_REGEX.test(bg) ? bg : "#ffffff"}
            onChange={(e) => {
              const nextBg = e.target.value;
              onUpdateElement(
                el.id,
                (cur) => (cur.type === "qr" ? { ...cur, backgroundColor: nextBg } : cur),
                false,
              );
            }}
            className="h-5 w-5 rounded border-0 bg-transparent cursor-pointer"
          />
        </label>
        <Badge variant={passes ? "success" : "danger"} data-testid="qr-contrast-badge">
          {ratio.toFixed(1)}:1 {passes ? "WCAG PASS" : "LOW CONTRAST (<4.5:1)"}
        </Badge>
        <div className="inline-flex h-8 items-center overflow-hidden rounded-lg border border-border bg-bg">
          <button
            type="button"
            aria-label="Decrease QR size"
            disabled={!canManage || el.size <= 48}
            onClick={() =>
              onUpdateElement(el.id, (cur) =>
                cur.type === "qr" ? { ...cur, size: Math.max(48, cur.size - 16) } : cur,
              )
            }
            className="h-full w-7 text-fg hover:bg-surface-elevated disabled:opacity-35 cursor-pointer"
          >
            −
          </button>
          <span className="min-w-[44px] px-1.5 text-center font-mono text-xs text-fg">
            {el.size}px
          </span>
          <button
            type="button"
            aria-label="Increase QR size"
            disabled={!canManage || el.size >= Math.min(widthPx, heightPx)}
            onClick={() =>
              onUpdateElement(el.id, (cur) =>
                cur.type === "qr"
                  ? { ...cur, size: Math.min(Math.min(widthPx, heightPx), cur.size + 16) }
                  : cur,
              )
            }
            className="h-full w-7 text-fg hover:bg-surface-elevated disabled:opacity-35 cursor-pointer"
          >
            +
          </button>
        </div>
        {renderPositionPopover(el)}
      </>
    );
  }

  function renderImageControls(el: DesignImageElement) {
    return (
      <>
        <span className="rounded-md bg-bg px-2 py-1 text-xs font-medium text-fg">Image Layer</span>
        <input
          ref={replaceAssetInputRef}
          data-testid="replace-image-layer-input"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          className="hidden"
          onChange={(e) => onReplaceImageFile(e, el.id)}
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!canManage}
          loading={uploadingAsset}
          data-testid="replace-image-layer-button"
          onClick={() => replaceAssetInputRef.current?.click()}
        >
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          Replace Image
        </Button>
        <div className="w-32">
          <Select
            aria-label="Image object fit"
            disabled={!canManage}
            value={el.objectFit ?? "contain"}
            onChange={(e) => {
              const fit = e.target.value === "cover" ? "cover" : "contain";
              onUpdateElement(el.id, (cur) =>
                cur.type === "image" ? { ...cur, objectFit: fit } : cur,
              );
            }}
            options={[
              { value: "contain", label: "Fit: Contain" },
              { value: "cover", label: "Fit: Cover" },
            ]}
            className="h-8 py-1 text-xs"
          />
        </div>
        {renderPositionPopover(el)}
      </>
    );
  }

  function renderLogoControls(el: DesignLogoElement) {
    return (
      <>
        <span className="rounded-md bg-bg px-2 py-1 text-xs font-medium text-fg">
          Organization Logo
        </span>
        <Link
          href="/settings#brand"
          className="inline-flex h-8 items-center rounded-lg border border-border bg-bg px-2.5 text-xs font-medium text-brand hover:bg-surface-elevated"
        >
          Brand &amp; Settings ↗
        </Link>
        <div className="w-32">
          <Select
            aria-label="Logo object fit"
            disabled={!canManage}
            value={el.objectFit ?? "contain"}
            onChange={(e) => {
              const fit = e.target.value === "cover" ? "cover" : "contain";
              onUpdateElement(el.id, (cur) =>
                cur.type === "logo" ? { ...cur, objectFit: fit } : cur,
              );
            }}
            options={[
              { value: "contain", label: "Fit: Contain" },
              { value: "cover", label: "Fit: Cover" },
            ]}
            className="h-8 py-1 text-xs"
          />
        </div>
        {renderPositionPopover(el)}
      </>
    );
  }

  function renderCanvasControls() {
    return (
      <>
        <span className="rounded-md bg-bg px-2 py-1 text-xs font-medium text-muted">Canvas</span>

        {/* Brand Tint Popover */}
        <div className="relative" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            aria-expanded={openPopover === "tint"}
            onClick={() => onTogglePopover(openPopover === "tint" ? null : "tint")}
            className="inline-flex h-8 items-center gap-2 rounded-lg border border-border bg-bg px-2.5 text-xs font-medium text-fg hover:bg-surface-elevated cursor-pointer"
          >
            <span
              className="h-3.5 w-3.5 rounded-full border border-border"
              style={{ backgroundColor: effectiveTintColor }}
            />
            <span>Brand Tint</span>
          </button>
          {openPopover === "tint" && (
            <div className="absolute left-0 top-full z-40 mt-1.5 w-64 space-y-2.5 rounded-xl border border-border bg-surface p-3 shadow-xl">
              <div className="text-xs font-semibold text-fg">Starter Brand Tint</div>
              <Select
                aria-label="Brand tint mode"
                disabled={!canManage}
                value={tintMode}
                onChange={(e) => onTintModeChange(e.target.value as DesignTintModeValue)}
                options={[
                  { value: "ORG_BRAND", label: "Org Brand Color" },
                  { value: "CUSTOM", label: "Custom Hex" },
                  { value: "ORIGINAL", label: "Original Starter" },
                ]}
                className="py-1.5 text-xs"
              />
              {tintMode === "CUSTOM" && (
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="Canvas custom tint picker"
                    disabled={!canManage}
                    value={BRAND_HEX_COLOR_REGEX.test(accentColorHex) ? accentColorHex : "#0f766e"}
                    onChange={(e) => onAccentHexChange(e.target.value.toUpperCase())}
                    className="h-8 w-10 rounded border border-border bg-transparent cursor-pointer"
                  />
                  <Input
                    aria-label="Canvas custom tint hex"
                    disabled={!canManage}
                    value={accentColorHex}
                    onChange={(e) => onAccentHexChange(e.target.value)}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!canManage}
          loading={uploadingBg}
          onClick={onTriggerBgUpload}
        >
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          {hasCustomBackground ? "Replace Background" : "Upload Background"}
        </Button>

        {hasCustomBackground && canManage && (
          <Button type="button" variant="ghost" size="sm" onClick={onClearBackground}>
            Clear BG
          </Button>
        )}

        {/* Details Popover (Description + Badge transparentBg) */}
        <div className="relative" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            aria-expanded={openPopover === "details"}
            onClick={() => onTogglePopover(openPopover === "details" ? null : "details")}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-bg px-2.5 text-xs font-medium text-fg hover:bg-surface-elevated cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Details</span>
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          {openPopover === "details" && (
            <div className="absolute left-0 top-full z-40 mt-1.5 w-72 space-y-3 rounded-xl border border-border bg-surface p-3 shadow-xl">
              <Input
                label="Design description"
                placeholder="Optional description"
                disabled={!canManage}
                value={description}
                onChange={(e) => onDescriptionChange(e.target.value)}
              />
              {isBadge && (
                <label className="flex items-center gap-2 text-xs text-fg cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={!canManage}
                    checked={transparentBg}
                    onChange={(e) => onTransparentBgChange(e.target.checked)}
                    className="accent-brand cursor-pointer"
                  />
                  <span>Transparent background (PNG alpha)</span>
                </label>
              )}
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <div className="shrink-0">
      {/* ROW 1: Crisp 48px Contextual Formatting Bar (overflow-visible so popovers never clip) */}
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-4 py-1.5 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {selectedElement && (
            <button
              type="button"
              onClick={onDeselectToCanvas}
              title="Deselect layer to edit Canvas settings (Esc)"
              className="inline-flex h-8 items-center rounded-lg border border-border bg-bg px-2 text-xs font-medium text-muted hover:bg-surface-elevated hover:text-fg cursor-pointer"
            >
              Canvas
            </button>
          )}
          {!selectedElement
            ? renderCanvasControls()
            : selectedElement.type === "text"
              ? renderTextControls(selectedElement)
              : selectedElement.type === "qr"
                ? renderQrControls(selectedElement)
                : selectedElement.type === "image"
                  ? renderImageControls(selectedElement)
                  : renderLogoControls(selectedElement)}
        </div>

        {/* Quiet Undo / Redo Pinned Right */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label="Undo"
            title="Undo (⌘Z)"
            disabled={!canManage || !canUndo}
            onClick={onUndo}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-surface-elevated hover:text-fg disabled:opacity-35 cursor-pointer"
          >
            <Undo2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Redo"
            title="Redo (⌘⇧Z)"
            disabled={!canManage || !canRedo}
            onClick={onRedo}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-surface-elevated hover:text-fg disabled:opacity-35 cursor-pointer"
          >
            <Redo2 className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* ROW 2: Weightless Borderless Stage Sub-Strip (Paper Size left · Use in Credential & Preview right) */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 pb-1 text-xs sm:px-6">
        <div className="flex flex-wrap items-center gap-2.5">
          {!isBadge ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted">Paper Size:</span>
              <button
                type="button"
                disabled={!canManage}
                onClick={() => onChangePaperPreset(isPortrait ? "A4_PORTRAIT" : "A4_LANDSCAPE")}
                className={`rounded-md px-2 py-0.5 font-medium cursor-pointer disabled:opacity-50 ${
                  isA4
                    ? "border border-border bg-surface text-fg shadow-xs"
                    : "text-muted hover:text-fg"
                }`}
              >
                A4
              </button>
              <button
                type="button"
                disabled={!canManage}
                onClick={() =>
                  onChangePaperPreset(isPortrait ? "LETTER_PORTRAIT" : "LETTER_LANDSCAPE")
                }
                className={`rounded-md px-2 py-0.5 font-medium cursor-pointer disabled:opacity-50 ${
                  isLetter
                    ? "border border-border bg-surface text-fg shadow-xs"
                    : "text-muted hover:text-fg"
                }`}
              >
                US Letter
              </button>
              <button
                type="button"
                disabled={!canManage}
                onClick={() => {
                  const base = isLetter ? "LETTER" : "A4";
                  onChangePaperPreset(isPortrait ? `${base}_LANDSCAPE` : `${base}_PORTRAIT`);
                }}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-muted hover:bg-surface-elevated hover:text-fg cursor-pointer disabled:opacity-50"
              >
                <span>{isPortrait ? "Portrait" : "Landscape"}</span>
                <RotateCw className="h-3 w-3" aria-hidden="true" />
              </button>
              {preset === "CUSTOM" && (
                <Badge variant="neutral">
                  Custom ({widthPx}×{heightPx})
                </Badge>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-muted">
              <span>Badge Canvas:</span>
              <span className="rounded-md border border-border bg-surface px-2 py-0.5 font-medium text-fg">
                {widthPx}×{heightPx}
                {transparentBg ? " Transparent PNG" : " PNG"}
              </span>
            </div>
          )}

          <span className="hidden h-4 w-px bg-border sm:inline-block" aria-hidden="true" />

          {/* Sample vs {{Tags}} Toggle */}
          <div className="inline-flex rounded-md border border-border bg-surface p-0.5">
            <button
              type="button"
              onClick={() => onCanvasModeChange("sample")}
              className={`rounded px-2 py-0.5 font-medium cursor-pointer ${
                canvasMode === "sample" ? "bg-brand text-brand-fg" : "text-muted hover:text-fg"
              }`}
            >
              Sample
            </button>
            <button
              type="button"
              onClick={() => onCanvasModeChange("tags")}
              className={`rounded px-2 py-0.5 font-medium cursor-pointer ${
                canvasMode === "tags" ? "bg-brand text-brand-fg" : "text-muted hover:text-fg"
              }`}
            >
              {"{{Tags}}"}
            </button>
          </div>

          <button
            type="button"
            aria-pressed={snapEnabled}
            onClick={onToggleSnap}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-1 text-fg hover:bg-surface-elevated cursor-pointer"
          >
            <Grid2x2 className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
            <span>Snap: {snapEnabled ? "On" : "Off"}</span>
          </button>
        </div>

        {/* Right: Quiet Use in New Credential Link + Preview Pill */}
        <div className="flex items-center gap-2">
          <Link
            href={newCredentialHref}
            data-testid="use-in-new-credential-link"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-surface-elevated"
          >
            <Award className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
            <span>Use in New Credential</span>
          </Link>

          <button
            type="button"
            data-testid="render-design-preview-button"
            onClick={onOpenPreview}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-fg shadow-xs hover:bg-surface-elevated cursor-pointer"
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Preview</span>
          </button>
        </div>
      </div>
    </div>
  );
}
