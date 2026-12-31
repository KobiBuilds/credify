"use client";

import {
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  Braces,
  ChevronLeft,
  Copy,
  Layers,
  LayoutTemplate,
  Lock,
  PenTool,
  QrCode,
  Trash2,
  Type,
  Unlock,
  Upload,
} from "lucide-react";
import {
  Badge,
  Button,
  Input,
  type DesignFontFamily,
  type DesignKindValue,
  type DesignOverlayElement,
  type DesignStarterCatalogItemDto,
  type DesignStarterCategory,
  type DesignStarterKey,
  type DesignTintModeValue,
} from "@credify/react-shared";
import { StarterPreviewImage } from "../starter-preview-image";
import {
  BUILTIN_FONT_SPECS,
  CERT_STARTER_CATEGORIES,
  QUICK_BINDINGS,
  buildDrawnSignatureSvg,
  resolveCanvasCssFontFamily,
  type BuilderRailTab,
} from "./studio-types";

export interface StudioBuilderRailProps {
  orgId: string | undefined;
  workspaceId: string | undefined;
  designKind: DesignKindValue;
  canManage: boolean;
  activeRail: BuilderRailTab;
  drawerOpen: boolean;
  onSelectRail: (tab: BuilderRailTab) => void;
  onCloseDrawer: () => void;
  // Templates (strictly kind-scoped)
  starters: DesignStarterCatalogItemDto[];
  activeStarterKey: DesignStarterKey | null;
  tintMode: DesignTintModeValue;
  accentColorHex: string;
  onTintModeChange: (mode: DesignTintModeValue) => void;
  onAccentHexChange: (hex: string) => void;
  onApplyStarter: (starter: DesignStarterCatalogItemDto) => void;
  onResetToStarterDefaults: () => void;
  // Uploads
  uploadingAsset: boolean;
  uploadingBg: boolean;
  overlayAssetInputRef: RefObject<HTMLInputElement | null>;
  bgUploadInputRef: RefObject<HTMLInputElement | null>;
  onAddLogo: () => void;
  onUploadOverlayAsset: (e: ChangeEvent<HTMLInputElement>) => void;
  onUploadBackground: (e: ChangeEvent<HTMLInputElement>) => void;
  // Signatures
  onInsertTypedSignature: (name: string, fontFamily: DesignFontFamily, color: string) => void;
  onInsertDrawnSignatureSvg: (svgMarkup: string) => Promise<boolean>;
  // Text / Attributes / QR
  onAddTextPreset: (preset: "heading" | "subheading" | "body") => void;
  onInsertBinding: (label: string, binding: string) => void;
  onAddQr: () => void;
  // Layers
  elements: DesignOverlayElement[];
  selectedId: string | null;
  lockedIds: ReadonlySet<string>;
  onSelectLayer: (id: string) => void;
  onMoveLayer: (id: string, delta: 1 | -1) => void;
  onToggleLock: (id: string) => void;
  onDuplicateLayer: (id: string) => void;
  onDeleteLayer: (id: string) => void;
}

const RAIL_ITEMS: ReadonlyArray<{
  id: BuilderRailTab;
  label: string;
  heading: string;
  icon: typeof LayoutTemplate;
}> = [
  { id: "templates", label: "Templates", heading: "All Templates", icon: LayoutTemplate },
  { id: "uploads", label: "Uploads", heading: "Uploads & Media", icon: Upload },
  { id: "signatures", label: "Signatures", heading: "Signatures (Free)", icon: PenTool },
  { id: "text", label: "Text", heading: "Text & Fonts", icon: Type },
  { id: "attributes", label: "Attributes", heading: "Dynamic Attributes", icon: Braces },
  { id: "qr", label: "QR Codes", heading: "QR Codes (Free)", icon: QrCode },
  { id: "layers", label: "Layers", heading: "Layers", icon: Layers },
];

const SIGNATURE_FONTS: ReadonlyArray<{ id: DesignFontFamily; label: string }> = [
  { id: "GreatVibes", label: "Great Vibes" },
  { id: "DancingScript", label: "Dancing Script" },
  { id: "NotoSerif", label: "Noto Serif" },
];

export function StudioBuilderRail({
  orgId,
  workspaceId,
  designKind,
  canManage,
  activeRail,
  drawerOpen,
  onSelectRail,
  onCloseDrawer,
  starters,
  activeStarterKey,
  tintMode,
  accentColorHex,
  onTintModeChange,
  onAccentHexChange,
  onApplyStarter,
  onResetToStarterDefaults,
  uploadingAsset,
  uploadingBg,
  overlayAssetInputRef,
  bgUploadInputRef,
  onAddLogo,
  onUploadOverlayAsset,
  onUploadBackground,
  onInsertTypedSignature,
  onInsertDrawnSignatureSvg,
  onAddTextPreset,
  onInsertBinding,
  onAddQr,
  elements,
  selectedId,
  lockedIds,
  onSelectLayer,
  onMoveLayer,
  onToggleLock,
  onDuplicateLayer,
  onDeleteLayer,
}: StudioBuilderRailProps) {
  const isBadge = designKind === "BADGE";
  const kindStarters = starters.filter((s) => s.kind === designKind);
  const [starterCat, setStarterCat] = useState<"all" | Exclude<DesignStarterCategory, "badge">>(
    "all",
  );

  // Signature Studio state
  const [sigTab, setSigTab] = useState<"type" | "draw" | "upload">("type");
  const [sigTypedName, setSigTypedName] = useState("Dr. Elena Vance");
  const [sigTypedFont, setSigTypedFont] = useState<DesignFontFamily>("GreatVibes");
  const [sigTypedColor, setSigTypedColor] = useState("#1e293b");
  const [sigDrawColor, setSigDrawColor] = useState("#0f172a");
  const [sigStrokes, setSigStrokes] = useState<Array<Array<{ x: number; y: number }>>>([]);
  const [submittingDrawnSig, setSubmittingDrawnSig] = useState(false);

  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);
  const activeStrokeRef = useRef<Array<{ x: number; y: number }>>([]);
  const sigUploadInputRef = useRef<HTMLInputElement | null>(null);

  const filteredStarters = isBadge
    ? kindStarters
    : kindStarters.filter((s) => starterCat === "all" || s.category === starterCat);

  const activeMeta = RAIL_ITEMS.find((r) => r.id === activeRail) ?? RAIL_ITEMS[0]!;

  // Redraw signature <canvas> whenever strokes or ink color change
  useEffect(() => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = sigDrawColor;
    ctx.fillStyle = sigDrawColor;
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const pts of sigStrokes) {
      if (pts.length === 0) continue;
      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc(pts[0]!.x, pts[0]!.y, 1.5, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(pts[0]!.x, pts[0]!.y);
      for (let i = 1; i < pts.length; i += 1) {
        ctx.lineTo(pts[i]!.x, pts[i]!.y);
      }
      ctx.stroke();
    }
  }, [sigStrokes, sigDrawColor, sigTab, activeRail, drawerOpen]);

  function getCanvasPoint(e: ReactPointerEvent<HTMLCanvasElement>): { x: number; y: number } {
    const canvas = drawCanvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width),
      y: Math.round(((e.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height),
    };
  }

  function handleSigPointerDown(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (!canManage) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getCanvasPoint(e);
    isDrawingRef.current = true;
    activeStrokeRef.current = [pt];
    setSigStrokes((prev) => [...prev, [pt]]);
  }

  function handleSigPointerMove(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (!isDrawingRef.current) return;
    const pt = getCanvasPoint(e);
    activeStrokeRef.current = [...activeStrokeRef.current, pt];
    const current = activeStrokeRef.current;
    setSigStrokes((prev) => [...prev.slice(0, -1), current]);
  }

  function handleSigPointerUp() {
    isDrawingRef.current = false;
  }

  async function handleCommitDrawnSig() {
    if (!canManage || sigStrokes.length === 0) return;
    const canvas = drawCanvasRef.current;
    const w = canvas?.width ?? 248;
    const h = canvas?.height ?? 110;
    const svg = buildDrawnSignatureSvg(sigStrokes, w, h, sigDrawColor);
    setSubmittingDrawnSig(true);
    try {
      const inserted = await onInsertDrawnSignatureSvg(svg);
      if (inserted) {
        setSigStrokes([]);
      }
    } finally {
      setSubmittingDrawnSig(false);
    }
  }

  return (
    <div className="flex shrink-0 flex-col border-b border-border bg-surface lg:flex-row lg:border-b-0 lg:border-r">
      {/* Hidden shared file inputs so programmatic uploads always have stable refs */}
      <input
        ref={bgUploadInputRef}
        type="file"
        accept="image/png,image/svg+xml"
        className="hidden"
        onChange={onUploadBackground}
      />

      {/* 7-Item Vertical Builder Icon Rail (Horizontal strip on < lg) */}
      <div
        role="toolbar"
        aria-label="Design Studio tools"
        className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-surface p-1 lg:w-[76px] lg:flex-col lg:border-b-0 lg:border-r lg:py-2"
      >
        {RAIL_ITEMS.map((item) => {
          const Icon = item.icon;
          const pressed = drawerOpen && activeRail === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={pressed}
              onClick={() => onSelectRail(item.id)}
              className={`flex h-14 w-16 shrink-0 flex-col items-center justify-center gap-1 rounded-lg text-xs transition-colors cursor-pointer lg:w-full ${
                pressed
                  ? "bg-brand/10 font-semibold text-brand"
                  : "text-muted hover:bg-surface-elevated hover:text-fg"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Collapsible 288px Drawer */}
      {drawerOpen && (
        <div className="flex w-full shrink-0 flex-col bg-surface lg:w-[288px]">
          <div className="flex h-12 items-center justify-between border-b border-border px-4">
            <h2 className="text-sm font-semibold text-fg">{activeMeta.heading}</h2>
            <button
              type="button"
              aria-label="Collapse tool drawer"
              title="Collapse drawer for maximum canvas space"
              onClick={onCloseDrawer}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-surface-elevated hover:text-fg cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="max-h-[52vh] space-y-4 overflow-y-auto p-4 text-xs lg:max-h-[calc(100vh-8rem)]">
            {/* 1. Templates (Strictly Kind-Scoped) */}
            {activeRail === "templates" && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-fg">
                    {isBadge
                      ? `Badge Starters (${filteredStarters.length})`
                      : `Certificate Starters (${filteredStarters.length})`}
                  </span>
                </div>

                {!isBadge && (
                  <div className="flex flex-wrap gap-1">
                    {CERT_STARTER_CATEGORIES.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        onClick={() => setStarterCat(c.value)}
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-medium cursor-pointer ${
                          starterCat === c.value
                            ? "border-brand bg-brand text-brand-fg"
                            : "border-border bg-bg text-muted hover:text-fg"
                        }`}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  {filteredStarters.map((st) => {
                    const active = activeStarterKey === st.key;
                    return (
                      <button
                        key={st.key}
                        type="button"
                        disabled={!canManage}
                        onClick={() => onApplyStarter(st)}
                        className={`space-y-1 rounded-xl border p-1.5 text-left transition-colors cursor-pointer disabled:opacity-50 ${
                          active
                            ? "border-brand bg-brand/10"
                            : "border-border bg-bg hover:bg-surface-elevated"
                        }`}
                      >
                        <StarterPreviewImage
                          orgId={orgId}
                          workspaceId={workspaceId}
                          starterKey={st.key}
                          tintMode={tintMode}
                          accentColorHex={tintMode === "CUSTOM" ? accentColorHex : null}
                          alt={st.name}
                          transparentBg={st.transparentBg}
                          thumb
                          lazy
                          className="h-16 w-full rounded border border-border"
                        />
                        <div className="truncate font-medium text-fg">{st.name}</div>
                      </button>
                    );
                  })}
                </div>

                {/* Auto Brand Tint Controls (preserving data-testid="tint-mode-*") */}
                <div className="space-y-2 border-t border-border pt-3">
                  <div className="font-medium text-muted">Auto Brand Tint</div>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: "ORG_BRAND", label: "Org Brand" },
                        { id: "CUSTOM", label: "Custom" },
                        { id: "ORIGINAL", label: "Original" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        disabled={!canManage}
                        data-testid={`tint-mode-${m.id.toLowerCase()}`}
                        onClick={() => onTintModeChange(m.id)}
                        className={`rounded-lg border px-2 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 ${
                          tintMode === m.id
                            ? "border-brand bg-brand text-brand-fg"
                            : "border-border bg-bg text-muted hover:text-fg"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  {tintMode === "CUSTOM" && (
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="color"
                        aria-label="Custom tint color"
                        disabled={!canManage}
                        value={
                          /^#[0-9a-fA-F]{6}$/.test(accentColorHex) ? accentColorHex : "#0f766e"
                        }
                        onChange={(e) => onAccentHexChange(e.target.value.toUpperCase())}
                        className="h-8 w-10 rounded border border-border bg-transparent cursor-pointer"
                      />
                      <Input
                        aria-label="Custom tint hex"
                        disabled={!canManage}
                        value={accentColorHex}
                        onChange={(e) => onAccentHexChange(e.target.value)}
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 2. Uploads */}
            {activeRail === "uploads" && (
              <div className="space-y-3">
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full justify-between"
                  disabled={!canManage}
                  onClick={onAddLogo}
                >
                  <span>Insert Organization Logo</span>
                  <span className="text-xs text-muted">/settings</span>
                </Button>

                <div className="space-y-1.5">
                  <input
                    ref={overlayAssetInputRef}
                    data-testid="upload-image-layer-input"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    className="hidden"
                    onChange={onUploadOverlayAsset}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    className="w-full"
                    disabled={!canManage}
                    loading={uploadingAsset}
                    data-testid="upload-image-layer-button"
                    onClick={() => overlayAssetInputRef.current?.click()}
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    Upload Image, Seal or Crest
                  </Button>
                  <p className="text-xs text-muted">PNG, JPEG, WebP, or sanitized SVG · ≤ 3 MB</p>
                </div>

                <div className="space-y-2 border-t border-border pt-3">
                  <div className="font-medium text-muted">Custom Canvas Background</div>
                  <Button
                    type="button"
                    variant="secondary"
                    className="w-full"
                    disabled={!canManage}
                    loading={uploadingBg}
                    onClick={() => bgUploadInputRef.current?.click()}
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    Upload Background SVG / PNG
                  </Button>
                  {activeStarterKey && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="w-full"
                      disabled={!canManage}
                      onClick={onResetToStarterDefaults}
                    >
                      Reset layout to starter defaults
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* 3. Free Signature Studio (Type / Draw / Upload — Zero Paywall) */}
            {activeRail === "signatures" && (
              <div className="space-y-3">
                <div className="inline-flex w-full rounded-lg border border-border bg-bg p-0.5">
                  {(["type", "draw", "upload"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setSigTab(t)}
                      className={`flex-1 rounded-md py-1.5 font-medium capitalize cursor-pointer ${
                        sigTab === t ? "bg-brand text-brand-fg" : "text-muted hover:text-fg"
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>

                {sigTab === "type" && (
                  <div className="space-y-2.5">
                    <div className="flex items-end gap-2">
                      <div className="flex-1">
                        <Input
                          label="Signer name"
                          disabled={!canManage}
                          value={sigTypedName}
                          onChange={(e) => setSigTypedName(e.target.value)}
                        />
                      </div>
                      <input
                        type="color"
                        aria-label="Typed signature color"
                        disabled={!canManage}
                        value={sigTypedColor}
                        onChange={(e) => setSigTypedColor(e.target.value)}
                        className="mb-0.5 h-9 w-9 rounded-lg border border-border bg-transparent cursor-pointer"
                      />
                    </div>
                    <div className="space-y-1.5">
                      {SIGNATURE_FONTS.map((sf) => (
                        <button
                          key={sf.id}
                          type="button"
                          disabled={!canManage}
                          onClick={() => setSigTypedFont(sf.id)}
                          className={`w-full rounded-xl border p-2.5 text-left cursor-pointer ${
                            sigTypedFont === sf.id
                              ? "border-brand bg-brand/10"
                              : "border-border bg-bg hover:bg-surface-elevated"
                          }`}
                        >
                          <div
                            className="truncate text-xl leading-snug text-fg"
                            style={{
                              fontFamily: resolveCanvasCssFontFamily(sf.id),
                              color: sigTypedColor,
                            }}
                          >
                            {sigTypedName.trim() || "Dr. Elena Vance"}
                          </div>
                          <div className="text-xs text-muted">{sf.label}</div>
                        </button>
                      ))}
                    </div>
                    <Button
                      type="button"
                      variant="primary"
                      className="w-full"
                      disabled={!canManage || !sigTypedName.trim()}
                      onClick={() =>
                        onInsertTypedSignature(sigTypedName.trim(), sigTypedFont, sigTypedColor)
                      }
                    >
                      Insert Typed Signature
                    </Button>
                  </div>
                )}

                {sigTab === "draw" && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between text-muted">
                      <span>Draw freehand signature</span>
                      <input
                        type="color"
                        aria-label="Drawn signature ink color"
                        disabled={!canManage}
                        value={sigDrawColor}
                        onChange={(e) => setSigDrawColor(e.target.value)}
                        className="h-6 w-6 rounded border border-border bg-transparent cursor-pointer"
                      />
                    </div>
                    <canvas
                      ref={drawCanvasRef}
                      width={248}
                      height={110}
                      data-testid="signature-draw-canvas"
                      style={{ touchAction: "none" }}
                      onPointerDown={handleSigPointerDown}
                      onPointerMove={handleSigPointerMove}
                      onPointerUp={handleSigPointerUp}
                      onPointerCancel={handleSigPointerUp}
                      className="w-full rounded-xl border border-border bg-white cursor-crosshair"
                    />
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={!canManage || sigStrokes.length === 0}
                        onClick={() => setSigStrokes([])}
                      >
                        Clear
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        className="flex-1"
                        loading={submittingDrawnSig}
                        disabled={!canManage || sigStrokes.length === 0}
                        data-testid="insert-drawn-signature-button"
                        onClick={() => void handleCommitDrawnSig()}
                      >
                        Insert Drawn SVG
                      </Button>
                    </div>
                  </div>
                )}

                {sigTab === "upload" && (
                  <div className="space-y-2">
                    <input
                      ref={sigUploadInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/svg+xml"
                      className="hidden"
                      onChange={onUploadOverlayAsset}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      className="w-full"
                      disabled={!canManage}
                      loading={uploadingAsset}
                      onClick={() => sigUploadInputRef.current?.click()}
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      Upload PNG / SVG Signature
                    </Button>
                    <p className="text-xs text-muted">Transparent PNG or sanitized SVG · ≤ 3 MB</p>
                  </div>
                )}
              </div>
            )}

            {/* 4. Text & Bundled OFL Fonts */}
            {activeRail === "text" && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <button
                    type="button"
                    disabled={!canManage}
                    onClick={() => onAddTextPreset("heading")}
                    className="w-full rounded-xl border border-border bg-bg px-3 py-2.5 text-left hover:bg-surface-elevated cursor-pointer disabled:opacity-50"
                  >
                    <span
                      className="block text-base font-bold text-fg"
                      style={{ fontFamily: resolveCanvasCssFontFamily("NotoSerif") }}
                    >
                      Add Heading
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={!canManage}
                    onClick={() => onAddTextPreset("subheading")}
                    className="w-full rounded-xl border border-border bg-bg px-3 py-2 text-left hover:bg-surface-elevated cursor-pointer disabled:opacity-50"
                  >
                    <span className="block text-sm font-medium text-fg">Add Subheading</span>
                  </button>
                  <button
                    type="button"
                    disabled={!canManage}
                    onClick={() => onAddTextPreset("body")}
                    className="w-full rounded-xl border border-border bg-bg px-3 py-2 text-left hover:bg-surface-elevated cursor-pointer disabled:opacity-50"
                  >
                    <span className="block text-xs text-muted">Add Body Copy</span>
                  </button>
                </div>

                <div className="space-y-1.5 border-t border-border pt-3">
                  <div className="font-medium text-muted">8 Built-In Fonts</div>
                  {BUILTIN_FONT_SPECS.map((f) => (
                    <div
                      key={f.value}
                      className="rounded-lg border border-border bg-bg px-2.5 py-2"
                    >
                      <div
                        className="text-sm font-semibold text-fg"
                        style={{ fontFamily: resolveCanvasCssFontFamily(f.value) }}
                      >
                        {f.specimenLabel}
                      </div>
                      <div className="text-xs text-muted">{f.weightsNote}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 5. Dynamic Attributes */}
            {activeRail === "attributes" && (
              <div className="space-y-2.5">
                <p className="text-xs text-muted">
                  Click a dynamic field to append into the selected text layer or insert a new box.
                </p>
                <div className="space-y-1.5">
                  {QUICK_BINDINGS.map((b) => (
                    <button
                      key={b.value}
                      type="button"
                      disabled={!canManage}
                      onClick={() => onInsertBinding(b.label, b.value)}
                      className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-bg px-3 py-2 text-left hover:bg-surface-elevated cursor-pointer disabled:opacity-50"
                    >
                      <span className="font-medium text-fg">{b.label}</span>
                      <code className="font-mono text-xs text-success">{b.value}</code>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 6. QR Codes (Free) */}
            {activeRail === "qr" &&
              (() => {
                const existingQrCount = elements.filter((el) => el.type === "qr").length;
                return (
                  <div className="space-y-3 rounded-xl border border-border bg-bg p-3">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-fg">Verification QR Code</span>
                      <Badge variant="success">Free</Badge>
                    </div>
                    <p className="text-xs text-muted">
                      Links directly to the credential verification portal. Checked automatically
                      for reliable scan contrast.
                    </p>
                    {existingQrCount > 0 && (
                      <div
                        data-testid="qr-already-exists-notice"
                        className="rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs text-fg"
                      >
                        This design already has{" "}
                        {existingQrCount === 1
                          ? "a verification QR code"
                          : `${existingQrCount} verification QR codes`}
                        . Adding another is optional — all QR codes link to the same verification
                        page.
                      </div>
                    )}
                    <Button
                      type="button"
                      variant="primary"
                      className="w-full"
                      disabled={!canManage}
                      onClick={onAddQr}
                    >
                      Add QR Code
                    </Button>
                  </div>
                );
              })()}

            {/* 7. Layers */}
            {activeRail === "layers" && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-muted">
                  <span>Stack order (Top → Bottom)</span>
                  <span className="font-mono">{elements.length}</span>
                </div>
                {elements.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border p-3 text-center text-muted">
                    No overlay layers yet.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {[...elements].reverse().map((el) => {
                      const idx = elements.findIndex((x) => x.id === el.id);
                      const isSel = selectedId === el.id;
                      const isLocked = lockedIds.has(el.id);
                      const title =
                        el.type === "text"
                          ? el.binding.slice(0, 26)
                          : el.type === "qr"
                            ? "Verification QR"
                            : el.type === "logo"
                              ? "Org Logo"
                              : "Image Layer";
                      return (
                        <div
                          key={el.id}
                          className={`rounded-lg border p-2 transition-colors ${
                            isSel
                              ? "border-brand bg-brand/10"
                              : "border-border bg-bg hover:bg-surface-elevated"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <button
                              type="button"
                              onClick={() => onSelectLayer(el.id)}
                              className="min-w-0 flex-1 truncate text-left font-medium text-fg cursor-pointer"
                            >
                              {isLocked ? "🔒 " : ""}
                              {title}
                            </button>
                            <span className="font-mono text-xs text-muted">{el.type}</span>
                          </div>
                          {canManage && (
                            <div className="mt-1.5 flex items-center justify-end gap-1">
                              <button
                                type="button"
                                aria-label="Move layer up"
                                disabled={idx >= elements.length - 1}
                                onClick={() => onMoveLayer(el.id, 1)}
                                className="rounded p-1 text-muted hover:bg-surface-elevated hover:text-fg disabled:opacity-30 cursor-pointer"
                              >
                                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label="Move layer down"
                                disabled={idx <= 0}
                                onClick={() => onMoveLayer(el.id, -1)}
                                className="rounded p-1 text-muted hover:bg-surface-elevated hover:text-fg disabled:opacity-30 cursor-pointer"
                              >
                                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label={isLocked ? "Unlock layer" : "Lock layer"}
                                onClick={() => onToggleLock(el.id)}
                                className="rounded p-1 text-muted hover:bg-surface-elevated hover:text-fg cursor-pointer"
                              >
                                {isLocked ? (
                                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                              </button>
                              <button
                                type="button"
                                aria-label="Duplicate layer"
                                onClick={() => onDuplicateLayer(el.id)}
                                className="rounded p-1 text-muted hover:bg-surface-elevated hover:text-fg cursor-pointer"
                              >
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label="Delete layer"
                                disabled={isLocked}
                                onClick={() => onDeleteLayer(el.id)}
                                className="rounded p-1 text-danger hover:bg-danger/10 disabled:opacity-30 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
