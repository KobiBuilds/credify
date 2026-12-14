"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Eye, Plus, QrCode, Save, Trash2, Type } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  Input,
  Select,
  previewTemplate,
  updateTemplate,
  useTemplate,
  useToast,
  useVariables,
  type AchievementMetadataDto,
  type CredentialCryptosuiteKey,
  type TemplateElementAlign,
  type TemplateFontFamily,
  type TemplateOverlayElement,
  type TemplatePreviewResponseDto,
  type TemplateQrElement,
  type TemplateTextElement,
} from "@credify/react-shared";
import { useTenant } from "../../../../context/tenant-context";
import { TemplateObv3Panel } from "../../../../components/template-obv3-panel";

const FONT_OPTIONS: { value: TemplateFontFamily; label: string }[] = [
  { value: "NotoSans", label: "Noto Sans (Latin / Cyrillic)" },
  { value: "NotoSansGeorgian", label: "Noto Sans Georgian (ქართული)" },
  { value: "NotoSansArabic", label: "Noto Sans Arabic (العربية RTL)" },
  { value: "NotoSansCJK", label: "Noto Sans CJK (中文)" },
];

const ALIGN_OPTIONS: { value: TemplateElementAlign; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "center", label: "Center" },
  { value: "right", label: "Right" },
];

const DIRECTION_OPTIONS: { value: "auto" | "ltr" | "rtl"; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "ltr", label: "LTR" },
  { value: "rtl", label: "RTL" },
];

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

export default function TemplateStudioPage() {
  const params = useParams<{ id: string }>();
  const templateId = params?.id ?? "";
  const { activeOrg, activeWorkspace } = useTenant();
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const orgId = activeOrg?.id;
  const workspaceId = activeWorkspace?.id;
  const effectiveRole = activeWorkspace?.role ?? activeOrg?.role ?? "VIEWER";
  const canManage =
    effectiveRole === "OWNER" || effectiveRole === "ADMIN" || effectiveRole === "MEMBER";

  const templateQuery = useTemplate(orgId, workspaceId, templateId);
  const template = templateQuery.data;

  const [name, setName] = useState("");
  const [elements, setElements] = useState<TemplateOverlayElement[]>([]);
  const [achievementType, setAchievementType] = useState("");
  const [achievementMetadata, setAchievementMetadata] = useState<AchievementMetadataDto>({});
  const [defaultCryptosuite, setDefaultCryptosuite] =
    useState<CredentialCryptosuiteKey>("eddsa-rdfc-2022");
  const [defaultMandatoryPointersText, setDefaultMandatoryPointersText] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [sampleRecipientName, setSampleRecipientName] = useState("Ada Lovelace");
  const [previewFormat, setPreviewFormat] = useState<"png" | "svg">("png");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewResult, setPreviewResult] = useState<TemplatePreviewResponseDto | null>(null);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  useEffect(() => {
    if (!template) return;
    setName(template.name);
    setElements(template.elements);
    setAchievementType(template.achievementType ?? "");
    setAchievementMetadata(template.achievementMetadata ?? {});
    setDefaultCryptosuite(
      template.defaultCryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : "eddsa-rdfc-2022",
    );
    setDefaultMandatoryPointersText((template.defaultMandatoryPointers ?? []).join("\n"));
    setSelectedId((prev) =>
      prev && template.elements.some((el) => el.id === prev)
        ? prev
        : (template.elements[0]?.id ?? null),
    );
  }, [template]);

  const selectedElement = elements.find((el) => el.id === selectedId) ?? null;

  function updateElement(
    id: string,
    updater: (el: TemplateOverlayElement) => TemplateOverlayElement,
  ) {
    setElements((prev) => prev.map((el) => (el.id === id ? updater(el) : el)));
  }

  function addTextElement() {
    if (!template) return;
    const newEl: TemplateTextElement = {
      id: `text_${Date.now()}`,
      type: "text",
      binding: "{{recipient_name}}",
      x: Math.round(template.widthPx * 0.15),
      y: Math.round(template.heightPx * 0.45),
      width: Math.round(template.widthPx * 0.7),
      height: 110,
      fontFamily: "NotoSans",
      minFontSize: 20,
      maxFontSize: 56,
      fontWeight: 700,
      color: "#0f172a",
      align: "center",
      direction: "auto",
      maxLines: 2,
    };
    setElements((prev) => [...prev, newEl]);
    setSelectedId(newEl.id);
  }

  function addQrElement() {
    if (!template) return;
    const size = Math.min(200, Math.round(Math.min(template.widthPx, template.heightPx) * 0.18));
    const newEl: TemplateQrElement = {
      id: `qr_${Date.now()}`,
      type: "qr",
      x: Math.max(0, template.widthPx - size - 80),
      y: Math.max(0, template.heightPx - size - 80),
      size,
      foregroundColor: "#0f172a",
      backgroundColor: "#ffffff",
    };
    setElements((prev) => [...prev, newEl]);
    setSelectedId(newEl.id);
  }

  function removeSelectedElement() {
    if (!selectedId) return;
    setElements((prev) => prev.filter((el) => el.id !== selectedId));
    setSelectedId(null);
  }

  function startPointerDrag(
    event: ReactPointerEvent<HTMLDivElement>,
    el: TemplateOverlayElement,
    mode: "move" | "resize",
  ) {
    if (!canManage) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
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
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const canvas = canvasRef.current;
    if (!drag || !canvas || !template) return;

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const scaleX = template.widthPx / rect.width;
    const scaleY = template.heightPx / rect.height;
    const dx = Math.round((event.clientX - drag.startClientX) * scaleX);
    const dy = Math.round((event.clientY - drag.startClientY) * scaleY);

    updateElement(drag.elementId, (el) => {
      if (drag.mode === "move") {
        const w = el.type === "qr" ? el.size : el.width;
        const h = el.type === "qr" ? el.size : el.height;
        return {
          ...el,
          x: Math.max(0, Math.min(template.widthPx - w, drag.originX + dx)),
          y: Math.max(0, Math.min(template.heightPx - h, drag.originY + dy)),
        };
      }

      if (el.type === "qr") {
        const nextSize = Math.max(48, Math.min(template.widthPx - el.x, drag.originWidth + dx));
        return { ...el, size: nextSize };
      }

      return {
        ...el,
        width: Math.max(40, Math.min(template.widthPx - el.x, drag.originWidth + dx)),
        height: Math.max(24, Math.min(template.heightPx - el.y, drag.originHeight + dy)),
      };
    });
  }

  function handlePointerUp() {
    dragRef.current = null;
  }

  function buildSavePayload() {
    const hasMeta = Object.keys(achievementMetadata).length > 0;
    const parsedPointers = defaultMandatoryPointersText
      .split(/[\r\n,]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    return {
      name: name.trim() || template!.name,
      elements,
      achievementType: achievementType.trim() ? achievementType.trim() : null,
      achievementMetadata: hasMeta ? achievementMetadata : null,
      defaultCryptosuite,
      defaultMandatoryPointers:
        defaultCryptosuite === "ecdsa-sd-2023" && parsedPointers.length > 0 ? parsedPointers : null,
    };
  }

  async function handleSave() {
    if (!orgId || !workspaceId || !template) return;
    setSaving(true);
    try {
      await updateTemplate(orgId, workspaceId, template.id, buildSavePayload(), apiBaseUrl);
      await templateQuery.mutate();
      toast({ variant: "success", title: "Template saved" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to save template",
        description: err instanceof ApiError ? err.message : "Unexpected error",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handlePreview() {
    if (!orgId || !workspaceId || !template) return;
    setPreviewLoading(true);
    try {
      if (canManage) {
        await updateTemplate(orgId, workspaceId, template.id, buildSavePayload(), apiBaseUrl);
      }
      const res = await previewTemplate(
        orgId,
        workspaceId,
        template.id,
        {
          format: previewFormat,
          sampleData: {
            recipientName: sampleRecipientName.trim() || "Ada Lovelace",
            achievementName: template.defaultAchievementName,
            issuerName: activeOrg?.name ?? "Credify",
          },
        },
        apiBaseUrl,
      );
      setPreviewResult(res);
    } catch (err) {
      toast({
        variant: "error",
        title: "Preview failed",
        description: err instanceof ApiError ? err.message : "Unexpected error",
      });
    } finally {
      setPreviewLoading(false);
    }
  }

  if (templateQuery.isLoading) {
    return <p className="text-sm text-muted">Loading template studio…</p>;
  }

  if (templateQuery.error || !template) {
    return (
      <div className="space-y-4">
        <Link href="/templates" className="inline-flex items-center gap-1.5 text-sm text-brand">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to Templates
        </Link>
        <div
          role="alert"
          className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger"
        >
          {templateQuery.error?.message ?? "Template not found."}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <Link
            href="/templates"
            className="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-fg"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            All Templates
          </Link>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-fg">{template.name}</h1>
            <Badge variant="neutral">
              {template.widthPx}×{template.heightPx}px
            </Badge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <>
              <Button variant="secondary" size="sm" onClick={addTextElement}>
                <Type className="h-4 w-4" aria-hidden="true" />
                Add Text Field
              </Button>
              <Button variant="secondary" size="sm" onClick={addQrElement}>
                <QrCode className="h-4 w-4" aria-hidden="true" />
                Add QR Code
              </Button>
              <Button size="sm" loading={saving} onClick={handleSave}>
                <Save className="h-4 w-4" aria-hidden="true" />
                Save Template
              </Button>
            </>
          )}
          <Button variant="secondary" size="sm" loading={previewLoading} onClick={handlePreview}>
            <Eye className="h-4 w-4" aria-hidden="true" />
            Preview Render
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-4">
          <div
            ref={canvasRef}
            data-testid="template-overlay-canvas"
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            style={{ aspectRatio: `${template.widthPx} / ${template.heightPx}` }}
            className="relative w-full overflow-hidden rounded-2xl border border-border bg-white shadow-sm select-none"
          >
            {template.backgroundUrl ? (
              <img
                src={template.backgroundUrl}
                alt="Template background"
                className="pointer-events-none h-full w-full object-cover"
              />
            ) : (
              <div className="pointer-events-none flex h-full w-full items-center justify-center border-8 border-double border-slate-200 bg-slate-50" />
            )}

            {elements.map((el) => {
              const isSelected = el.id === selectedId;
              const width = el.type === "qr" ? el.size : el.width;
              const height = el.type === "qr" ? el.size : el.height;
              const leftPct = (el.x / template.widthPx) * 100;
              const topPct = (el.y / template.heightPx) * 100;
              const widthPct = (width / template.widthPx) * 100;
              const heightPct = (height / template.heightPx) * 100;

              return (
                <div
                  key={el.id}
                  data-testid={`overlay-box-${el.id}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedId(el.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") setSelectedId(el.id);
                  }}
                  onPointerDown={(e) => startPointerDrag(e, el, "move")}
                  style={{
                    left: `${leftPct}%`,
                    top: `${topPct}%`,
                    width: `${widthPct}%`,
                    height: `${heightPct}%`,
                  }}
                  className={`absolute flex items-center justify-center rounded border-2 text-xs font-mono transition-colors ${
                    isSelected
                      ? "border-brand bg-brand/15 text-slate-900 shadow-sm"
                      : "border-slate-400/80 bg-slate-200/30 text-slate-800 hover:border-brand/70"
                  } ${canManage ? "cursor-move" : "cursor-pointer"}`}
                >
                  <span className="truncate px-1">
                    {el.type === "text" ? el.binding : el.type === "qr" ? "QR CODE" : "IMAGE"}
                  </span>
                  {canManage && isSelected && (
                    <div
                      onPointerDown={(e) => startPointerDrag(e, el, "resize")}
                      title="Drag to resize"
                      className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-sm border border-white bg-brand"
                    />
                  )}
                </div>
              );
            })}
          </div>

          <section className="rounded-2xl border border-border bg-surface p-5 space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex-1 min-w-[200px]">
                <Input
                  label="Sample recipient name (for preview & AutoShrinkText check)"
                  value={sampleRecipientName}
                  onChange={(e) => setSampleRecipientName(e.target.value)}
                />
              </div>
              <div className="w-36">
                <Select
                  label="Format"
                  value={previewFormat}
                  onChange={(e) => setPreviewFormat(e.target.value as "png" | "svg")}
                  options={[
                    { value: "png", label: "PNG" },
                    { value: "svg", label: "SVG" },
                  ]}
                />
              </div>
              <Button loading={previewLoading} onClick={handlePreview}>
                <Eye className="h-4 w-4" aria-hidden="true" />
                Render Preview
              </Button>
            </div>

            {previewResult && (
              <div data-testid="template-preview-output" className="space-y-3">
                {previewResult.warnings.length > 0 && (
                  <div
                    role="status"
                    className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs text-fg space-y-1"
                  >
                    <p className="font-semibold">AutoShrinkText Warnings</p>
                    {previewResult.warnings.map((w) => (
                      <p key={`${w.elementId}-${w.reason}`}>
                        Field <code>{w.binding}</code>: {w.reason} (fitted at {w.fittedFontSize}px)
                      </p>
                    ))}
                  </div>
                )}

                {previewResult.contentType === "image/png" ? (
                  <img
                    src={previewResult.dataUrlOrSvg}
                    alt="Rendered certificate preview"
                    className="w-full rounded-xl border border-border"
                  />
                ) : (
                  <img
                    src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewResult.dataUrlOrSvg)}`}
                    alt="Rendered SVG certificate preview"
                    className="w-full rounded-xl border border-border"
                  />
                )}
              </div>
            )}
          </section>

          <TemplateObv3Panel
            orgId={orgId}
            workspaceId={workspaceId}
            template={template}
            canManage={canManage}
            achievementType={achievementType}
            onAchievementTypeChange={setAchievementType}
            metadata={achievementMetadata}
            onMetadataChange={setAchievementMetadata}
            defaultCryptosuite={defaultCryptosuite}
            onDefaultCryptosuiteChange={setDefaultCryptosuite}
            defaultMandatoryPointersText={defaultMandatoryPointersText}
            onDefaultMandatoryPointersTextChange={setDefaultMandatoryPointersText}
            onEndorsementsMutated={() => templateQuery.mutate()}
          />
        </div>

        <aside className="rounded-2xl border border-border bg-surface p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-fg">Field Inspector</h2>
            {canManage && selectedElement && (
              <Button
                variant="ghost"
                size="sm"
                aria-label="Remove selected element"
                onClick={removeSelectedElement}
              >
                <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
              </Button>
            )}
          </div>

          <Input
            label="Template name"
            disabled={!canManage}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />

          {!selectedElement ? (
            <p className="text-xs text-muted">
              Select a field box on the canvas or add a new text or QR element.
            </p>
          ) : selectedElement.type === "text" ? (
            <div className="space-y-3">
              <Input
                label="Data binding"
                disabled={!canManage}
                value={selectedElement.binding}
                onChange={(e) =>
                  updateElement(selectedElement.id, (el) =>
                    el.type === "text" ? { ...el, binding: e.target.value } : el,
                  )
                }
                hint="e.g. {{recipient_name}}, {{achievement_name}}, {{issued_at}}, {{issuer_name}}, {{custom.course}}"
              />
              <div className="grid grid-cols-2 gap-2">
                <Input
                  label="X (px)"
                  type="number"
                  disabled={!canManage}
                  value={String(selectedElement.x)}
                  onChange={(e) =>
                    updateElement(selectedElement.id, (el) => ({
                      ...el,
                      x: Number(e.target.value) || 0,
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
                      y: Number(e.target.value) || 0,
                    }))
                  }
                />
                <Input
                  label="Width (px)"
                  type="number"
                  disabled={!canManage}
                  value={String(selectedElement.width)}
                  onChange={(e) =>
                    updateElement(selectedElement.id, (el) =>
                      el.type === "text"
                        ? { ...el, width: Math.max(40, Number(e.target.value) || 40) }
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
                      el.type === "text"
                        ? { ...el, height: Math.max(24, Number(e.target.value) || 24) }
                        : el,
                    )
                  }
                />
              </div>
              <Select
                label="Font family"
                disabled={!canManage}
                value={selectedElement.fontFamily}
                onChange={(e) =>
                  updateElement(selectedElement.id, (el) =>
                    el.type === "text"
                      ? { ...el, fontFamily: e.target.value as TemplateFontFamily }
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
                        ? { ...el, minFontSize: Math.max(8, Number(e.target.value) || 8) }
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
                        ? { ...el, maxFontSize: Math.max(8, Number(e.target.value) || 8) }
                        : el,
                    )
                  }
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Select
                  label="Alignment"
                  disabled={!canManage}
                  value={selectedElement.align}
                  onChange={(e) =>
                    updateElement(selectedElement.id, (el) =>
                      el.type === "text"
                        ? { ...el, align: e.target.value as TemplateElementAlign }
                        : el,
                    )
                  }
                  options={ALIGN_OPTIONS}
                />
                <Select
                  label="Direction"
                  disabled={!canManage}
                  value={selectedElement.direction ?? "auto"}
                  onChange={(e) =>
                    updateElement(selectedElement.id, (el) =>
                      el.type === "text"
                        ? { ...el, direction: e.target.value as "auto" | "ltr" | "rtl" }
                        : el,
                    )
                  }
                  options={DIRECTION_OPTIONS}
                />
              </div>
              <Input
                label="Text color"
                disabled={!canManage}
                value={selectedElement.color}
                onChange={(e) =>
                  updateElement(selectedElement.id, (el) =>
                    el.type === "text" ? { ...el, color: e.target.value } : el,
                  )
                }
              />
            </div>
          ) : selectedElement.type === "qr" ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <Input
                  label="X (px)"
                  type="number"
                  disabled={!canManage}
                  value={String(selectedElement.x)}
                  onChange={(e) =>
                    updateElement(selectedElement.id, (el) => ({
                      ...el,
                      x: Number(e.target.value) || 0,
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
                      y: Number(e.target.value) || 0,
                    }))
                  }
                />
              </div>
              <Input
                label="QR Size (px)"
                type="number"
                disabled={!canManage}
                value={String(selectedElement.size)}
                onChange={(e) =>
                  updateElement(selectedElement.id, (el) =>
                    el.type === "qr"
                      ? { ...el, size: Math.max(48, Number(e.target.value) || 48) }
                      : el,
                  )
                }
              />
            </div>
          ) : (
            <p className="text-xs text-muted">
              Image overlay element: {selectedElement.storageKey}
            </p>
          )}

          {canManage && (
            <div className="border-t border-border pt-3">
              <Button variant="secondary" size="sm" className="w-full" onClick={addTextElement}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Add another text box
              </Button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
