"use client";

import {
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  Award,
  Building2,
  Eye,
  FileText,
  Image as ImageIcon,
  Palette,
  QrCode,
  Save,
  Sparkles,
  Trash2,
  Type,
  Upload,
} from "lucide-react";
import {
  ApiError,
  BRAND_HEX_COLOR_REGEX,
  Badge,
  Button,
  Input,
  Select,
  previewDesign,
  updateDesign,
  uploadDesignAsset,
  useDesign,
  useDesignStarters,
  useOrgBranding,
  useToast,
  useVariables,
  type DesignElementAlign,
  type DesignFontFamily,
  type DesignImageElement,
  type DesignLogoElement,
  type DesignOverlayElement,
  type DesignPreviewResponseDto,
  type DesignQrElement,
  type DesignStarterKey,
  type DesignTextElement,
  type DesignTintModeValue,
} from "@credify/react-shared";
import { StarterPreviewImage } from "../../../../components/starter-preview-image";
import { useTenant } from "../../../../context/tenant-context";
import { isLoopbackOriginUrl, sanitizeExternalUrl } from "../../../../lib/navigation";

const QUICK_BINDINGS = [
  { label: "Recipient", value: "{{recipient_name}}" },
  { label: "Achievement", value: "{{achievement_name}}" },
  { label: "Issuer", value: "{{issuer_name}}" },
  { label: "Issued Date", value: "{{issued_at}}" },
  { label: "Valid From", value: "{{valid_from}}" },
  { label: "Expires At", value: "{{expires_at}}" },
  { label: "Public Code", value: "{{public_code}}" },
  { label: "Credential ID", value: "{{credential_id}}" },
];

const FONT_OPTIONS: Array<{ value: DesignFontFamily; label: string }> = [
  { value: "NotoSans", label: "Noto Sans (Latin / Cyrillic / Greek)" },
  { value: "NotoSerif", label: "Noto Serif (Classic Diploma)" },
  { value: "DancingScript", label: "Dancing Script (Signature / Calligraphy)" },
  { value: "NotoSansGeorgian", label: "Noto Sans Georgian" },
  { value: "NotoSansArabic", label: "Noto Sans Arabic (RTL)" },
  { value: "NotoSansCJK", label: "Noto Sans CJK" },
];

const FONT_WEIGHT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "400", label: "Regular (400)" },
  { value: "700", label: "Bold (700)" },
];

const ALIGN_OPTIONS: Array<{ value: DesignElementAlign; label: string }> = [
  { value: "left", label: "Left" },
  { value: "center", label: "Center" },
  { value: "right", label: "Right" },
];

const OVERLAY_ASSET_KEY_REGEX =
  /^public\/designs\/(org_[a-zA-Z0-9_-]+)\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg|jpeg|webp|svg))$/i;

const MAX_OVERLAY_ASSET_BYTES = 3 * 1024 * 1024;

const CHECKERBOARD_STYLE = {
  backgroundImage:
    "linear-gradient(45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.22) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.22) 75%)",
  backgroundSize: "18px 18px",
  backgroundPosition: "0 0, 0 9px, 9px -9px, -9px 0px",
};

interface DragState {
  elementId: string;
  mode: "move" | "resize";
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
  originWidth: number;
  originHeight: number;
}

function readFileAsBase64(file: File): Promise<string> {
  return file.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]!);
    }
    return btoa(binary);
  });
}

function resolveOverlayAssetMimeType(
  file: File,
): "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml" | null {
  const mime = file.type.toLowerCase();
  const lowerName = file.name.toLowerCase();
  if (mime === "image/png" || lowerName.endsWith(".png")) return "image/png";
  if (
    mime === "image/jpeg" ||
    mime === "image/jpg" ||
    lowerName.endsWith(".jpg") ||
    lowerName.endsWith(".jpeg")
  ) {
    return "image/jpeg";
  }
  if (mime === "image/webp" || lowerName.endsWith(".webp")) return "image/webp";
  if (mime === "image/svg+xml" || lowerName.endsWith(".svg")) return "image/svg+xml";
  return null;
}

function resolveOverlayAssetUrl(
  storageKey: string,
  apiBaseUrl: string,
  allowLoopbackHttp: boolean,
): string | null {
  const match = OVERLAY_ASSET_KEY_REGEX.exec(storageKey.trim());
  if (!match) return null;
  const base = apiBaseUrl.replace(/\/+$/, "");
  return sanitizeExternalUrl(`${base}/public/designs/assets/${match[1]}/${match[2]}`, {
    allowRelativePaths: ["/api/public/"],
    allowLoopbackHttp,
  });
}

export default function DesignStudioPage() {
  const params = useParams<{ id: string }>();
  const designId = params?.id;
  const { apiBaseUrl, mainUrl } = useVariables();
  const { toast } = useToast();
  const { activeOrg, activeWorkspace } = useTenant();

  const orgId = activeOrg?.id;
  const workspaceId = activeWorkspace?.id;
  const canManage =
    activeOrg?.role === "OWNER" ||
    activeOrg?.role === "ADMIN" ||
    activeWorkspace?.role === "OWNER" ||
    activeWorkspace?.role === "ADMIN" ||
    activeWorkspace?.role === "MEMBER";

  const designQuery = useDesign(orgId, workspaceId, designId);
  const startersQuery = useDesignStarters(orgId, workspaceId);
  const brandingQuery = useOrgBranding(orgId, Boolean(orgId));
  const design = designQuery.data;

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [transparentBg, setTransparentBg] = useState(false);
  const [starterKey, setStarterKey] = useState<DesignStarterKey | null>(null);
  const [tintMode, setTintMode] = useState<DesignTintModeValue>("ORG_BRAND");
  const [accentColorHex, setAccentColorHex] = useState("#0F766E");
  const [elements, setElements] = useState<DesignOverlayElement[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [uploadingBg, setUploadingBg] = useState(false);
  const [uploadingAsset, setUploadingAsset] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [previewFormat, setPreviewFormat] = useState<"png" | "svg" | "pdf">("png");
  const [previewResult, setPreviewResult] = useState<DesignPreviewResponseDto | null>(null);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const overlayAssetInputRef = useRef<HTMLInputElement | null>(null);
  const replaceAssetInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!design) return;
    setName(design.name);
    setDescription(design.description ?? "");
    setTransparentBg(design.transparentBg);
    setStarterKey(design.starterKey);
    setTintMode(design.tintMode);
    setAccentColorHex(
      design.accentColorHex ?? brandingQuery.data?.branding?.brandPrimaryColor ?? "#0F766E",
    );
    setElements(design.elements);
    setSelectedId((prev) =>
      prev && design.elements.some((el) => el.id === prev)
        ? prev
        : (design.elements[0]?.id ?? null),
    );
  }, [design, brandingQuery.data?.branding?.brandPrimaryColor]);

  useEffect(() => {
    if (design?.kind === "BADGE" && previewFormat === "pdf") {
      setPreviewFormat("png");
    }
  }, [design?.kind, previewFormat]);

  const selectedElement = elements.find((el) => el.id === selectedId) ?? null;
  const allowLoopbackHttp = isLoopbackOriginUrl(mainUrl) || isLoopbackOriginUrl(apiBaseUrl);
  const safeBgUrl = sanitizeExternalUrl(design?.backgroundUrl, {
    allowRelativePaths: ["/api/public/", "/api/storage/public/"],
    allowLoopbackHttp,
  });

  function updateElement(id: string, updater: (el: DesignOverlayElement) => DesignOverlayElement) {
    setElements((prev) => prev.map((el) => (el.id === id ? updater(el) : el)));
  }

  function addTextLayer() {
    if (!design) return;
    const isBadge = design.kind === "BADGE";
    const newEl: DesignTextElement = {
      id: `text_${Date.now().toString(36)}`,
      type: "text",
      binding: isBadge ? "{{achievement_name}}" : "{{recipient_name}}",
      x: Math.round(design.widthPx * 0.14),
      y: Math.round(design.heightPx * (isBadge ? 0.62 : 0.45)),
      width: Math.round(design.widthPx * 0.72),
      height: Math.round(design.heightPx * 0.12),
      fontFamily: "NotoSans",
      minFontSize: 16,
      maxFontSize: isBadge ? 44 : 60,
      fontWeight: 700,
      color: "#0F172A",
      align: "center",
      maxLines: 2,
    };
    setElements((prev) => [...prev, newEl]);
    setSelectedId(newEl.id);
  }

  function addQrLayer() {
    if (!design) return;
    const size = Math.min(200, Math.round(Math.min(design.widthPx, design.heightPx) * 0.16));
    const newEl: DesignQrElement = {
      id: `qr_${Date.now().toString(36)}`,
      type: "qr",
      x: Math.max(0, design.widthPx - size - 80),
      y: Math.max(0, design.heightPx - size - 80),
      size,
      foregroundColor: "#0F172A",
      backgroundColor: "#FFFFFF",
    };
    setElements((prev) => [...prev, newEl]);
    setSelectedId(newEl.id);
  }

  function addLogoLayer() {
    if (!design) return;
    const isBadge = design.kind === "BADGE";
    const w = Math.round(design.widthPx * (isBadge ? 0.24 : 0.16));
    const h = Math.round(design.heightPx * (isBadge ? 0.24 : 0.14));
    const newEl: DesignLogoElement = {
      id: `logo_${Date.now().toString(36)}`,
      type: "logo",
      x: Math.round((design.widthPx - w) / 2),
      y: Math.round(design.heightPx * (isBadge ? 0.22 : 0.08)),
      width: w,
      height: h,
      objectFit: "contain",
    };
    setElements((prev) => [...prev, newEl]);
    setSelectedId(newEl.id);
  }

  async function handleUploadOverlayAsset(
    event: ChangeEvent<HTMLInputElement>,
    replaceElementId?: string,
  ) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !orgId || !workspaceId || !design) return;
    if (file.size > MAX_OVERLAY_ASSET_BYTES) {
      toast({
        variant: "error",
        title: "Overlay image must be at most 3 MB.",
      });
      return;
    }
    const mimeType = resolveOverlayAssetMimeType(file);
    if (!mimeType) {
      toast({
        variant: "error",
        title: "Unsupported image format",
        description: "Upload a PNG, JPEG, WebP, or sanitized SVG image (up to 3 MB).",
      });
      return;
    }

    setUploadingAsset(true);
    try {
      const uploaded = await uploadDesignAsset(
        orgId,
        workspaceId,
        {
          fileName: file.name,
          mimeType,
          dataBase64: await readFileAsBase64(file),
        },
        apiBaseUrl,
      );
      if (replaceElementId) {
        updateElement(replaceElementId, (el) =>
          el.type === "image" ? { ...el, storageKey: uploaded.storageKey } : el,
        );
        toast({
          variant: "success",
          title: "Overlay image replaced",
          description: "Click Save Design when you are ready to publish changes.",
        });
      } else {
        const w = Math.round(design.widthPx * 0.18);
        const h = Math.round(design.heightPx * 0.18);
        const newEl: DesignImageElement = {
          id: `img_${Date.now().toString(36)}`,
          type: "image",
          storageKey: uploaded.storageKey,
          x: Math.round(design.widthPx * 0.1),
          y: Math.round(design.heightPx * 0.1),
          width: w,
          height: h,
          objectFit: "contain",
        };
        setElements((prev) => [...prev, newEl]);
        setSelectedId(newEl.id);
        toast({
          variant: "success",
          title: "Image layer added",
          description: "Drag or resize on the canvas, then click Preview or Save Design.",
        });
      }
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to upload overlay image",
        description: err instanceof ApiError ? err.message : "Upload rejected.",
        action:
          err instanceof ApiError && err.statusCode === 402
            ? { label: "View Billing", href: "/billing" }
            : undefined,
      });
    } finally {
      setUploadingAsset(false);
    }
  }

  function removeElement(id: string) {
    setElements((prev) => prev.filter((el) => el.id !== id));
    setSelectedId((prev) => (prev === id ? null : prev));
  }

  function startDrag(
    event: ReactPointerEvent<HTMLElement>,
    el: DesignOverlayElement,
    mode: "move" | "resize",
  ) {
    if (!canManage) return;
    event.stopPropagation();
    setSelectedId(el.id);
    const originWidth = el.type === "qr" ? el.size : el.width;
    const originHeight = el.type === "qr" ? el.size : el.height;
    dragRef.current = {
      elementId: el.id,
      mode,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: el.x,
      originY: el.y,
      originWidth,
      originHeight,
    };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    const canvas = canvasRef.current;
    if (!drag || !canvas || !design) return;

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const scaleX = design.widthPx / rect.width;
    const scaleY = design.heightPx / rect.height;
    const dx = Math.round((event.clientX - drag.startClientX) * scaleX);
    const dy = Math.round((event.clientY - drag.startClientY) * scaleY);

    updateElement(drag.elementId, (el) => {
      if (drag.mode === "move") {
        const w = el.type === "qr" ? el.size : el.width;
        const h = el.type === "qr" ? el.size : el.height;
        return {
          ...el,
          x: Math.max(0, Math.min(design.widthPx - w, drag.originX + dx)),
          y: Math.max(0, Math.min(design.heightPx - h, drag.originY + dy)),
        };
      }
      if (el.type === "qr") {
        const nextSize = Math.max(48, Math.min(design.widthPx - el.x, drag.originWidth + dx));
        return { ...el, size: nextSize };
      }
      return {
        ...el,
        width: Math.max(40, Math.min(design.widthPx - el.x, drag.originWidth + dx)),
        height: Math.max(24, Math.min(design.heightPx - el.y, drag.originHeight + dy)),
      };
    });
  }

  function stopDrag() {
    dragRef.current = null;
  }

  function buildSavePayload() {
    if (tintMode === "CUSTOM" && !BRAND_HEX_COLOR_REGEX.test(accentColorHex.trim())) {
      throw new Error("Custom accent color must be a valid #RRGGBB hex value.");
    }
    return {
      name: name.trim() || design!.name,
      description: description.trim() ? description.trim() : null,
      transparentBg,
      starterKey,
      tintMode,
      accentColorHex: tintMode === "CUSTOM" ? accentColorHex.trim().toUpperCase() : null,
      elements,
    };
  }

  async function handleSave() {
    if (!orgId || !workspaceId || !design) return;
    setSaving(true);
    try {
      await updateDesign(orgId, workspaceId, design.id, buildSavePayload(), apiBaseUrl);
      await designQuery.mutate();
      toast({ variant: "success", title: "Design saved" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to save design",
        description:
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Could not save design.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleUploadBackground(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !orgId || !workspaceId || !design) return;
    if (file.size > 5 * 1024 * 1024) {
      toast({ variant: "error", title: "Background file must be at most 5 MB." });
      return;
    }
    const isSvg = file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg");
    const isPng = file.type === "image/png" || file.name.toLowerCase().endsWith(".png");
    if (!isSvg && !isPng) {
      toast({ variant: "error", title: "Only SVG or PNG backgrounds are supported." });
      return;
    }

    setUploadingBg(true);
    try {
      const payload = isSvg
        ? { backgroundSvg: await file.text() }
        : { backgroundPngBase64: await readFileAsBase64(file) };
      await updateDesign(orgId, workspaceId, design.id, payload, apiBaseUrl);
      setStarterKey(null);
      await designQuery.mutate();
      toast({
        variant: "success",
        title: "Custom background uploaded",
        description: "Design kind and overlay layers were preserved.",
      });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to upload background",
        description: err instanceof ApiError ? err.message : "Upload rejected.",
        action:
          err instanceof ApiError && err.statusCode === 402
            ? { label: "View Billing", href: "/billing" }
            : undefined,
      });
    } finally {
      setUploadingBg(false);
    }
  }

  async function handlePreview(fmt: "png" | "svg" | "pdf" = previewFormat) {
    if (!orgId || !workspaceId || !design) return;
    setPreviewing(true);
    setPreviewFormat(fmt);
    try {
      if (tintMode === "CUSTOM" && !BRAND_HEX_COLOR_REGEX.test(accentColorHex.trim())) {
        throw new Error("Custom accent color must be a valid #RRGGBB hex value.");
      }
      const res = await previewDesign(
        orgId,
        workspaceId,
        design.id,
        {
          format: fmt,
          draft: {
            name: name.trim() || design.name,
            transparentBg,
            starterKey,
            tintMode,
            accentColorHex: tintMode === "CUSTOM" ? accentColorHex.trim().toUpperCase() : null,
            elements,
          },
          sampleData: {
            recipientName: "Ada Lovelace",
            achievementName: name.trim() || design.name,
            achievementDescription: "Verified open digital credential",
            issuerName: activeOrg?.name ?? "Credify Academy",
          },
        },
        apiBaseUrl,
      );
      setPreviewResult(res);
    } catch (err) {
      toast({
        variant: "error",
        title: "Preview failed",
        description:
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Could not render preview.",
      });
    } finally {
      setPreviewing(false);
    }
  }

  if (designQuery.isLoading) {
    return <p className="text-sm text-muted">Loading design studio…</p>;
  }

  if (designQuery.error || !design) {
    return (
      <div className="space-y-4">
        <Link href="/designs" className="inline-flex items-center gap-1.5 text-sm text-brand">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Designs
        </Link>
        <div
          role="alert"
          className="rounded-xl border border-danger/30 bg-danger/10 p-4 text-sm text-danger"
        >
          {designQuery.error?.message ?? "Design not found."}
        </div>
      </div>
    );
  }

  const isBadge = design.kind === "BADGE";
  const sameKindStarters = (startersQuery.data?.items ?? []).filter((s) => s.kind === design.kind);
  const useInCredentialHref = isBadge
    ? `/credentials?new=1&badgeDesignId=${encodeURIComponent(design.id)}`
    : `/credentials?new=1&certificateDesignId=${encodeURIComponent(design.id)}`;

  const badgePreviewSrc =
    previewResult && previewResult.contentType.startsWith("image/png")
      ? previewResult.dataUrlOrSvg
      : null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <Link
            href="/designs"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-fg"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            All Designs
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-fg">{design.name}</h1>
            <Badge variant={isBadge ? "brand" : "neutral"}>
              {isBadge ? "Badge Studio" : "Certificate Studio"}
            </Badge>
            <Badge variant="neutral">
              {design.widthPx}×{design.heightPx}px
            </Badge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={useInCredentialHref}
            data-testid="use-in-new-credential-link"
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-border bg-surface px-3.5 text-sm font-medium text-fg transition-colors hover:border-brand hover:text-brand"
          >
            <Award className="h-4 w-4 text-brand" aria-hidden="true" />
            Use in New Credential
          </Link>
          <Button
            variant="secondary"
            loading={previewing}
            onClick={() => handlePreview(previewFormat)}
            data-testid="render-design-preview-button"
          >
            <Eye className="h-4 w-4" aria-hidden="true" />
            Preview
          </Button>
          {canManage && (
            <Button loading={saving} onClick={handleSave} data-testid="save-design-button">
              <Save className="h-4 w-4" aria-hidden="true" />
              Save Design
            </Button>
          )}
        </div>
      </div>

      {/* Main Studio Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Interactive Canvas + Badge Legibility + Rendered Preview */}
        <div className="lg:col-span-8 space-y-5">
          {/* Canvas Card */}
          <div className="rounded-2xl border border-border bg-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-muted">
                {isBadge ? (
                  <Award className="h-4 w-4 text-brand" aria-hidden="true" />
                ) : (
                  <FileText className="h-4 w-4 text-brand" aria-hidden="true" />
                )}
                <span>
                  {isBadge
                    ? "Badge Canvas — drag layers or leave 0 overlays for pure emblem artwork"
                    : "Certificate Canvas — drag to move, pull bottom-right handle to resize"}
                </span>
              </div>
              {canManage && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="secondary" onClick={addTextLayer}>
                    <Type className="h-3.5 w-3.5" aria-hidden="true" />
                    Text
                  </Button>
                  <Button size="sm" variant="secondary" onClick={addLogoLayer}>
                    <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Org Logo
                  </Button>
                  <Button size="sm" variant="secondary" onClick={addQrLayer}>
                    <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                    QR
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={uploadingAsset}
                    data-testid="upload-image-layer-button"
                    onClick={() => overlayAssetInputRef.current?.click()}
                  >
                    <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    {uploadingAsset ? "Uploading…" : "Image / Signature"}
                  </Button>
                  <input
                    ref={overlayAssetInputRef}
                    data-testid="upload-image-layer-input"
                    aria-label="Upload image or signature overlay"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg"
                    className="sr-only"
                    disabled={uploadingAsset}
                    onChange={(e) => void handleUploadOverlayAsset(e)}
                  />
                </div>
              )}
            </div>

            <div className={isBadge ? "mx-auto max-w-md" : "w-full"}>
              <div
                ref={canvasRef}
                data-testid="design-overlay-canvas"
                onClick={() => setSelectedId(null)}
                onPointerMove={handlePointerMove}
                onPointerUp={stopDrag}
                onPointerCancel={stopDrag}
                className="relative w-full select-none overflow-hidden rounded-xl border border-border bg-white shadow-inner"
                style={{
                  aspectRatio: `${design.widthPx} / ${design.heightPx}`,
                  ...(transparentBg ? CHECKERBOARD_STYLE : {}),
                }}
              >
                {starterKey ? (
                  <StarterPreviewImage
                    orgId={orgId}
                    workspaceId={workspaceId}
                    starterKey={starterKey}
                    tintMode={tintMode}
                    accentColorHex={accentColorHex}
                    transparentBg={false}
                    alt="Starter design artwork"
                    className="pointer-events-none absolute inset-0 h-full w-full"
                    imgClassName="h-full w-full object-contain"
                  />
                ) : safeBgUrl ? (
                  <img
                    src={safeBgUrl}
                    alt="Design background"
                    className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                  />
                ) : null}

                {elements.map((el) => {
                  const isSelected = el.id === selectedId;
                  const width = el.type === "qr" ? el.size : el.width;
                  const height = el.type === "qr" ? el.size : el.height;
                  const leftPct = (el.x / design.widthPx) * 100;
                  const topPct = (el.y / design.heightPx) * 100;
                  const widthPct = (width / design.widthPx) * 100;
                  const heightPct = (height / design.heightPx) * 100;
                  const layerVisibleText =
                    el.type === "text"
                      ? el.binding
                      : el.type === "qr"
                        ? "QR"
                        : el.type === "logo"
                          ? "Org Logo"
                          : "Image";
                  const imageOverlayUrl =
                    el.type === "image" && el.storageKey
                      ? resolveOverlayAssetUrl(el.storageKey, apiBaseUrl, allowLoopbackHttp)
                      : null;

                  return (
                    <div
                      key={el.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`${layerVisibleText} — Select ${el.type} layer ${el.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedId(el.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setSelectedId(el.id);
                        }
                      }}
                      onPointerDown={(e) => startDrag(e, el, "move")}
                      className={`absolute flex items-center justify-center rounded border px-1 text-center text-xs transition-shadow ${
                        isSelected
                          ? "border-brand bg-brand/15 ring-2 ring-brand cursor-move"
                          : "border-dashed border-slate-500/70 bg-white/40 hover:border-brand cursor-move"
                      }`}
                      style={{
                        left: `${leftPct}%`,
                        top: `${topPct}%`,
                        width: `${widthPct}%`,
                        height: `${heightPct}%`,
                      }}
                    >
                      {el.type === "text" && (
                        <span
                          className="w-full truncate font-medium"
                          style={{
                            color: el.color,
                            textAlign: el.align,
                            fontWeight: el.fontWeight,
                          }}
                        >
                          {el.binding}
                        </span>
                      )}
                      {el.type === "qr" && (
                        <span className="inline-flex flex-col items-center gap-0.5 text-[10px] font-semibold text-slate-700">
                          <QrCode className="h-4 w-4" aria-hidden="true" />
                          QR
                        </span>
                      )}
                      {el.type === "logo" && (
                        <span className="inline-flex flex-col items-center gap-0.5 text-[10px] font-semibold text-brand">
                          <Building2 className="h-4 w-4" aria-hidden="true" />
                          Org Logo
                        </span>
                      )}
                      {el.type === "image" &&
                        (imageOverlayUrl ? (
                          <img
                            src={imageOverlayUrl}
                            alt={`Overlay asset ${el.id}`}
                            data-testid={`canvas-image-layer-${el.id}`}
                            className={`pointer-events-none h-full w-full ${
                              el.objectFit === "cover" ? "object-cover" : "object-contain"
                            }`}
                          />
                        ) : (
                          <span className="inline-flex flex-col items-center gap-0.5 text-[10px] font-semibold text-slate-700">
                            <ImageIcon className="h-4 w-4" aria-hidden="true" />
                            Image
                          </span>
                        ))}

                      {canManage && isSelected && (
                        <div
                          onPointerDown={(e) => startDrag(e, el, "resize")}
                          title="Drag to resize"
                          className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border border-white bg-brand shadow"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Badge Studio Multi-Size Legibility Strip (64px / 160px / 512px) */}
          {isBadge && (
            <section
              data-testid="badge-legibility-strip"
              className="rounded-2xl border border-border bg-surface p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-fg">
                    Multi-Size Badge Legibility Preview
                  </h2>
                  <p className="text-xs text-muted">
                    Verify crisp transparency and contrast at email signature (64px), portfolio card
                    (160px), and high-DPI (512px) sizes.
                  </p>
                </div>
                <Badge variant="brand">Transparent PNG</Badge>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                {[
                  { size: 64, label: "64px · Email & Lists", boxClass: "h-16 w-16" },
                  { size: 160, label: "160px · LinkedIn & Cards", boxClass: "h-36 w-36" },
                  { size: 512, label: "512px · OB 3.0 Emblem", boxClass: "h-44 w-44" },
                ].map((tier) => (
                  <div
                    key={tier.size}
                    className="flex flex-col items-center justify-between gap-3 rounded-xl border border-border bg-surface-elevated/40 p-4"
                  >
                    <div
                      className="flex min-h-[180px] w-full items-center justify-center rounded-lg border border-border/60 p-3"
                      style={CHECKERBOARD_STYLE}
                    >
                      <div className={`${tier.boxClass} flex items-center justify-center`}>
                        {badgePreviewSrc ? (
                          <img
                            src={badgePreviewSrc}
                            alt={`Badge at ${tier.size}px`}
                            className="h-full w-full object-contain"
                          />
                        ) : starterKey ? (
                          <StarterPreviewImage
                            orgId={orgId}
                            workspaceId={workspaceId}
                            starterKey={starterKey}
                            tintMode={tintMode}
                            accentColorHex={accentColorHex}
                            transparentBg={false}
                            alt={`Starter badge at ${tier.size}px`}
                            className="h-full w-full"
                          />
                        ) : safeBgUrl ? (
                          <img
                            src={safeBgUrl}
                            alt={`Badge at ${tier.size}px`}
                            className="h-full w-full object-contain"
                          />
                        ) : (
                          <Award className="h-8 w-8 text-brand/60" aria-hidden="true" />
                        )}
                      </div>
                    </div>
                    <span className="text-xs font-medium text-muted">{tier.label}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Deterministic Server Render Preview */}
          <section className="rounded-2xl border border-border bg-surface p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-fg">Deterministic Render Preview</h2>
                <p className="text-xs text-muted">
                  Rendered server-side with your brand tint, org logo, and sample recipient data.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                {(isBadge ? (["png", "svg"] as const) : (["png", "svg", "pdf"] as const)).map(
                  (fmt) => (
                    <Button
                      key={fmt}
                      size="sm"
                      variant={previewFormat === fmt && previewResult ? "primary" : "secondary"}
                      loading={previewing && previewFormat === fmt}
                      onClick={() => handlePreview(fmt)}
                    >
                      Render {fmt.toUpperCase()}
                    </Button>
                  ),
                )}
              </div>
            </div>

            {previewResult ? (
              <div data-testid="design-preview-output" className="space-y-3">
                {previewResult.warnings.length > 0 && (
                  <div className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-warning">
                    <strong>Overflow warnings:</strong>{" "}
                    {previewResult.warnings
                      .map((w) => `${w.binding} (${w.reason}, ${w.fittedFontSize}px)`)
                      .join(", ")}
                  </div>
                )}

                {previewResult.contentType.startsWith("image/png") && (
                  <div
                    className="flex justify-center rounded-xl border border-border p-4"
                    style={transparentBg ? CHECKERBOARD_STYLE : undefined}
                  >
                    <img
                      src={previewResult.dataUrlOrSvg}
                      alt="Rendered PNG preview"
                      className="max-h-[460px] object-contain"
                    />
                  </div>
                )}

                {previewResult.contentType.startsWith("image/svg") && (
                  <div
                    className="flex justify-center rounded-xl border border-border p-4"
                    style={transparentBg ? CHECKERBOARD_STYLE : undefined}
                  >
                    <img
                      src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewResult.dataUrlOrSvg)}`}
                      alt="Rendered SVG preview"
                      className="max-h-[460px] object-contain"
                    />
                  </div>
                )}

                {previewResult.contentType === "application/pdf" && (
                  <div className="flex items-center justify-between rounded-xl border border-border bg-bg p-4">
                    <span className="text-sm text-fg">
                      Deterministic PDF certificate generated cleanly.
                    </span>
                    <a
                      href={previewResult.dataUrlOrSvg}
                      download={`${design.name}.pdf`}
                      className="inline-flex h-9 items-center rounded-lg bg-brand px-3 text-xs font-medium text-white hover:bg-brand/90"
                    >
                      Download Preview PDF
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-muted">
                Click <strong>Preview</strong> or <strong>Render PNG</strong> to see the exact
                server-rendered output with your organization&apos;s logo and brand tint.
              </p>
            )}
          </section>
        </div>

        {/* Right: Design Properties, Brand Tint & Layer Inspector */}
        <aside className="lg:col-span-4 space-y-5">
          {/* General Settings */}
          <div className="rounded-2xl border border-border bg-surface p-5 space-y-4">
            <h2 className="text-sm font-semibold text-fg">Design Settings</h2>
            <Input
              label="Design name"
              disabled={!canManage}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Input
              label="Description"
              disabled={!canManage}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional description"
            />
            {isBadge && (
              <label className="flex items-center gap-2 text-xs text-fg cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canManage}
                  checked={transparentBg}
                  onChange={(e) => setTransparentBg(e.target.checked)}
                  className="h-4 w-4 rounded border-border accent-brand"
                />
                <span>Preserve transparent PNG/SVG background</span>
              </label>
            )}
          </div>

          {/* Artwork & Brand Tint Panel */}
          <div className="rounded-2xl border border-border bg-surface p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Palette className="h-4 w-4 text-brand" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-fg">Artwork &amp; Brand Tint</h2>
            </div>

            {starterKey && (
              <div className="space-y-3">
                <p className="text-xs font-medium text-muted">Brand Tint Mode</p>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { value: "ORG_BRAND", label: "Org Brand" },
                      { value: "CUSTOM", label: "Custom" },
                      { value: "ORIGINAL", label: "Original" },
                    ] as const
                  ).map((mode) => (
                    <button
                      key={mode.value}
                      type="button"
                      disabled={!canManage}
                      data-testid={`tint-mode-${mode.value.toLowerCase()}`}
                      onClick={() => setTintMode(mode.value)}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        tintMode === mode.value
                          ? "border-brand bg-brand/10 text-brand"
                          : "border-border bg-bg text-muted hover:text-fg"
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>

                {tintMode === "CUSTOM" && (
                  <div className="flex items-end gap-2">
                    <input
                      type="color"
                      aria-label="Custom tint color"
                      disabled={!canManage}
                      value={
                        BRAND_HEX_COLOR_REGEX.test(accentColorHex) ? accentColorHex : "#0F766E"
                      }
                      onChange={(e) => setAccentColorHex(e.target.value.toUpperCase())}
                      className="h-10 w-12 cursor-pointer rounded-lg border border-border bg-surface p-1"
                    />
                    <div className="flex-1">
                      <Input
                        label="Custom Hex"
                        disabled={!canManage}
                        value={accentColorHex}
                        onChange={(e) => setAccentColorHex(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {canManage && sameKindStarters.length > 0 && (
              <Select
                label="Curated starter artwork"
                value={starterKey ?? ""}
                onChange={(e) => {
                  const val = e.target.value as DesignStarterKey | "";
                  setStarterKey(val || null);
                }}
                options={[
                  { value: "", label: "Custom / Uploaded artwork" },
                  ...sameKindStarters.map((s) => ({ value: s.key, label: s.name })),
                ]}
              />
            )}

            {canManage && (
              <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-bg px-3 py-2.5 text-xs font-medium text-fg transition-colors hover:border-brand hover:text-brand">
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{uploadingBg ? "Uploading…" : "Upload Custom SVG / PNG"}</span>
                <input
                  type="file"
                  accept="image/svg+xml,image/png,.svg,.png"
                  className="sr-only"
                  disabled={uploadingBg}
                  onChange={handleUploadBackground}
                />
              </label>
            )}
          </div>

          {/* Layer List + Inspector */}
          <div className="rounded-2xl border border-border bg-surface p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-fg">Overlay Layers ({elements.length})</h2>
            </div>

            {elements.length === 0 ? (
              <p className="text-xs text-muted">
                No dynamic overlay layers.{" "}
                {isBadge
                  ? "Pure artwork badges render cleanly without extra text."
                  : "Add Text, Org Logo, or QR layers above."}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {elements.map((el) => {
                  const active = el.id === selectedId;
                  return (
                    <li
                      key={el.id}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                        active
                          ? "border-brand bg-brand/10 text-fg"
                          : "border-border bg-bg text-muted"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedId(el.id)}
                        className="min-w-0 flex-1 truncate text-left font-medium cursor-pointer"
                      >
                        <span className="uppercase text-[10px] text-brand mr-1.5">{el.type}</span>
                        {el.type === "text"
                          ? el.binding
                          : el.type === "logo"
                            ? "Organization Logo"
                            : el.id}
                      </button>
                      {canManage && (
                        <button
                          type="button"
                          aria-label={`Remove layer ${el.id}`}
                          onClick={() => removeElement(el.id)}
                          className="text-danger hover:opacity-80 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {/* Selected Layer Properties */}
            {selectedElement && (
              <div className="space-y-3 border-t border-border pt-4">
                <p className="text-xs font-semibold text-fg">
                  Selected Layer ({selectedElement.type.toUpperCase()})
                </p>

                {selectedElement.type === "text" && (
                  <>
                    <div className="flex flex-wrap gap-1">
                      {QUICK_BINDINGS.map((chip) => (
                        <button
                          key={chip.value}
                          type="button"
                          disabled={!canManage}
                          onClick={() =>
                            updateElement(selectedElement.id, (el) =>
                              el.type === "text" ? { ...el, binding: chip.value } : el,
                            )
                          }
                          className="rounded-md border border-border bg-bg px-2 py-0.5 text-[11px] text-muted hover:border-brand hover:text-brand cursor-pointer"
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>
                    <Input
                      label="Binding / static text"
                      disabled={!canManage}
                      value={selectedElement.binding}
                      onChange={(e) =>
                        updateElement(selectedElement.id, (el) =>
                          el.type === "text" ? { ...el, binding: e.target.value } : el,
                        )
                      }
                    />
                    <Select
                      label="Font family"
                      disabled={!canManage}
                      value={selectedElement.fontFamily}
                      onChange={(e) =>
                        updateElement(selectedElement.id, (el) =>
                          el.type === "text"
                            ? { ...el, fontFamily: e.target.value as DesignFontFamily }
                            : el,
                        )
                      }
                      options={FONT_OPTIONS}
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        label="Min font (px)"
                        type="number"
                        disabled={!canManage}
                        value={String(selectedElement.minFontSize)}
                        onChange={(e) =>
                          updateElement(selectedElement.id, (el) =>
                            el.type === "text"
                              ? { ...el, minFontSize: Number(e.target.value) || 10 }
                              : el,
                          )
                        }
                      />
                      <Input
                        label="Max font (px)"
                        type="number"
                        disabled={!canManage}
                        value={String(selectedElement.maxFontSize)}
                        onChange={(e) =>
                          updateElement(selectedElement.id, (el) =>
                            el.type === "text"
                              ? { ...el, maxFontSize: Number(e.target.value) || 32 }
                              : el,
                          )
                        }
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Select
                        label="Font weight"
                        disabled={!canManage}
                        value={String(selectedElement.fontWeight)}
                        onChange={(e) =>
                          updateElement(selectedElement.id, (el) =>
                            el.type === "text"
                              ? { ...el, fontWeight: Number(e.target.value) === 700 ? 700 : 400 }
                              : el,
                          )
                        }
                        options={FONT_WEIGHT_OPTIONS}
                      />
                      <Select
                        label="Alignment"
                        disabled={!canManage}
                        value={selectedElement.align}
                        onChange={(e) =>
                          updateElement(selectedElement.id, (el) =>
                            el.type === "text"
                              ? { ...el, align: e.target.value as DesignElementAlign }
                              : el,
                          )
                        }
                        options={ALIGN_OPTIONS}
                      />
                    </div>
                    <div className="flex items-end gap-2">
                      <input
                        type="color"
                        aria-label="Text color picker"
                        disabled={!canManage}
                        value={
                          BRAND_HEX_COLOR_REGEX.test(selectedElement.color)
                            ? selectedElement.color
                            : "#0F172A"
                        }
                        onChange={(e) =>
                          updateElement(selectedElement.id, (el) =>
                            el.type === "text"
                              ? { ...el, color: e.target.value.toUpperCase() }
                              : el,
                          )
                        }
                        className="h-10 w-12 cursor-pointer rounded-lg border border-border bg-surface p-1"
                      />
                      <div className="flex-1">
                        <Input
                          label="Color"
                          disabled={!canManage}
                          value={selectedElement.color}
                          onChange={(e) =>
                            updateElement(selectedElement.id, (el) =>
                              el.type === "text" ? { ...el, color: e.target.value } : el,
                            )
                          }
                        />
                      </div>
                    </div>
                  </>
                )}

                {selectedElement.type === "logo" && (
                  <div className="space-y-2">
                    <p className="rounded-lg border border-border bg-bg p-2.5 text-xs text-muted">
                      <Sparkles className="mr-1 inline h-3.5 w-3.5 text-brand" aria-hidden="true" />
                      Automatically renders your Organization Logo from{" "}
                      <Link href="/settings#brand" className="text-brand underline">
                        Brand &amp; Settings
                      </Link>
                      . Skipped gracefully if no logo is set.
                    </p>
                    <Select
                      label="Object fit"
                      disabled={!canManage}
                      value={selectedElement.objectFit ?? "contain"}
                      onChange={(e) =>
                        updateElement(selectedElement.id, (el) =>
                          el.type === "logo"
                            ? { ...el, objectFit: e.target.value as "contain" | "cover" }
                            : el,
                        )
                      }
                      options={[
                        { value: "contain", label: "Contain (preserve aspect ratio)" },
                        { value: "cover", label: "Cover (fill box)" },
                      ]}
                    />
                  </div>
                )}

                {selectedElement.type === "image" && (
                  <div className="space-y-3">
                    {canManage ? (
                      <>
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={uploadingAsset}
                          data-testid="replace-image-layer-button"
                          onClick={() => replaceAssetInputRef.current?.click()}
                          className="w-full"
                        >
                          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                          {uploadingAsset ? "Uploading…" : "Replace Image / Signature"}
                        </Button>
                        <input
                          ref={replaceAssetInputRef}
                          data-testid="replace-image-layer-input"
                          aria-label="Replace image or signature overlay"
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg"
                          className="sr-only"
                          disabled={uploadingAsset}
                          onChange={(e) => void handleUploadOverlayAsset(e, selectedElement.id)}
                        />
                      </>
                    ) : null}
                    <Select
                      label="Object fit"
                      disabled={!canManage}
                      value={selectedElement.objectFit ?? "contain"}
                      onChange={(e) =>
                        updateElement(selectedElement.id, (el) =>
                          el.type === "image"
                            ? { ...el, objectFit: e.target.value as "contain" | "cover" }
                            : el,
                        )
                      }
                      options={[
                        { value: "contain", label: "Contain (preserve aspect ratio)" },
                        { value: "cover", label: "Cover (fill box)" },
                      ]}
                    />
                    <Input
                      label="Storage key"
                      disabled={!canManage}
                      value={selectedElement.storageKey}
                      onChange={(e) =>
                        updateElement(selectedElement.id, (el) =>
                          el.type === "image" ? { ...el, storageKey: e.target.value } : el,
                        )
                      }
                    />
                  </div>
                )}

                {/* Coordinates */}
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    label="X (px)"
                    type="number"
                    disabled={!canManage}
                    value={String(selectedElement.x)}
                    onChange={(e) =>
                      updateElement(selectedElement.id, (el) => ({
                        ...el,
                        x: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                  />
                  <Input
                    label="Y (px)"
                    type="number"
                    disabled={!canManage}
                    value={String(selectedElement.y)}
                    onChange={(e) =>
                      updateElement(selectedElement.id, (el) => ({
                        ...el,
                        y: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                  />
                  {selectedElement.type === "qr" ? (
                    <Input
                      label="Size (px)"
                      type="number"
                      disabled={!canManage}
                      value={String(selectedElement.size)}
                      onChange={(e) =>
                        updateElement(selectedElement.id, (el) =>
                          el.type === "qr"
                            ? { ...el, size: Math.max(24, Number(e.target.value) || 120) }
                            : el,
                        )
                      }
                    />
                  ) : (
                    <>
                      <Input
                        label="Width (px)"
                        type="number"
                        disabled={!canManage}
                        value={String(selectedElement.width)}
                        onChange={(e) =>
                          updateElement(selectedElement.id, (el) =>
                            el.type !== "qr"
                              ? { ...el, width: Math.max(24, Number(e.target.value) || 200) }
                              : el,
                          )
                        }
                      />
                      <Input
                        label="Height (px)"
                        type="number"
                        disabled={!canManage}
                        value={String(selectedElement.height)}
                        onChange={(e) =>
                          updateElement(selectedElement.id, (el) =>
                            el.type !== "qr"
                              ? { ...el, height: Math.max(16, Number(e.target.value) || 80) }
                              : el,
                          )
                        }
                      />
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
