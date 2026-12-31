"use client";

import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Award, Eye, Save, X } from "lucide-react";
import {
  ApiError,
  BRAND_HEX_COLOR_REGEX,
  Button,
  DESIGN_PRESET_DIMENSIONS,
  updateDesign,
  uploadDesignAsset,
  useDesign,
  useDesignStarters,
  useOrgBranding,
  useToast,
  useVariables,
  type DesignFontFamily,
  type DesignImageElement,
  type DesignLogoElement,
  type DesignOverlayElement,
  type DesignPresetValue,
  type DesignQrElement,
  type DesignStarterCatalogItemDto,
  type DesignStarterKey,
  type DesignTextElement,
  type DesignTintModeValue,
  type PreviewDesignDraftInput,
} from "@credify/react-shared";
import { LivePreviewDialog } from "../../../../components/design-studio/live-preview-dialog";
import { StudioBuilderRail } from "../../../../components/design-studio/studio-builder-rail";
import { StudioCanvasStage } from "../../../../components/design-studio/studio-canvas-stage";
import { StudioFormattingBar } from "../../../../components/design-studio/studio-formatting-bar";
import {
  DEFAULT_STUDIO_SAMPLE_DATA,
  MAX_OVERLAY_ASSET_BYTES,
  MAX_UNDO_HISTORY,
  buildNormalizedDirtySnapshot,
  clampElementsToCanvas,
  findNonOverlappingPosition,
  hasDateBinding,
  readFileAsBase64,
  resolveOverlayAssetMimeType,
  type BuilderRailTab,
  type StudioHistorySnapshot,
  type StudioPopoverId,
  type StudioSampleData,
} from "../../../../components/design-studio/studio-types";
import { useTenant } from "../../../../context/tenant-context";
import { isLoopbackOriginUrl, sanitizeExternalUrl } from "../../../../lib/navigation";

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

  // Persisted design draft state
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [preset, setPreset] = useState<DesignPresetValue>("A4_LANDSCAPE");
  const [widthPx, setWidthPx] = useState(1684);
  const [heightPx, setHeightPx] = useState(1191);
  const [transparentBg, setTransparentBg] = useState(false);
  const [starterKey, setStarterKey] = useState<DesignStarterKey | null>(null);
  const [tintMode, setTintMode] = useState<DesignTintModeValue>("ORG_BRAND");
  const [accentColorHex, setAccentColorHex] = useState("#0F766E");
  const [elements, setElements] = useState<DesignOverlayElement[]>([]);
  const [serverBgUrl, setServerBgUrl] = useState<string | null>(null);
  const [hasServerCustomBg, setHasServerCustomBg] = useState(false);

  // Saved baseline for normalized dirty guard
  const [savedSnapshot, setSavedSnapshot] = useState("");
  const [hydratedDesignId, setHydratedDesignId] = useState<string | null>(null);
  const hydratedDesignKeyRef = useRef<string | null>(null);

  // Editor ephemeral UI state (never persisted & never flips isDirty)
  const [activeRail, setActiveRail] = useState<BuilderRailTab>("templates");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [openPopover, setOpenPopover] = useState<StudioPopoverId>(null);
  const [canvasMode, setCanvasMode] = useState<"sample" | "tags">("sample");
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [zoomPct, setZoomPct] = useState(100);
  const [lockedIds, setLockedIds] = useState<Set<string>>(() => new Set());
  const [undoStack, setUndoStack] = useState<StudioHistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<StudioHistorySnapshot[]>([]);

  const [saving, setSaving] = useState(false);
  const [uploadingBg, setUploadingBg] = useState(false);
  const [uploadingAsset, setUploadingAsset] = useState(false);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [mobileTipDismissed, setMobileTipDismissed] = useState(false);

  const overlayAssetInputRef = useRef<HTMLInputElement | null>(null);
  const replaceAssetInputRef = useRef<HTMLInputElement | null>(null);
  const bgUploadInputRef = useRef<HTMLInputElement | null>(null);
  const popoverTriggerRef = useRef<HTMLElement | null>(null);

  const handleTogglePopover = useCallback((next: StudioPopoverId) => {
    if (next !== null && document.activeElement instanceof HTMLElement) {
      popoverTriggerRef.current = document.activeElement;
    }
    setOpenPopover(next);
  }, []);

  const currentSnapshot = useMemo(
    () =>
      buildNormalizedDirtySnapshot({
        name,
        description,
        preset,
        widthPx,
        heightPx,
        transparentBg,
        starterKey,
        tintMode,
        accentColorHex,
        elements,
      }),
    [
      name,
      description,
      preset,
      widthPx,
      heightPx,
      transparentBg,
      starterKey,
      tintMode,
      accentColorHex,
      elements,
    ],
  );

  const isDirty = savedSnapshot.length > 0 && currentSnapshot !== savedSnapshot;

  // SWR-safe hydration: hydrate only when design.id or design.updatedAt changes (and never clobber unsaved edits)
  useEffect(() => {
    if (!design) return;
    const key = `${design.id}:${design.updatedAt}`;
    if (hydratedDesignKeyRef.current === key) return;
    const isSameDesign = hydratedDesignKeyRef.current?.startsWith(`${design.id}:`) ?? false;
    if (isSameDesign && isDirty) return;

    hydratedDesignKeyRef.current = key;
    const initialAccent =
      design.accentColorHex ?? brandingQuery.data?.branding?.brandPrimaryColor ?? "#4338ca";
    setName(design.name);
    setDescription(design.description ?? "");
    setPreset(design.preset);
    setWidthPx(design.widthPx);
    setHeightPx(design.heightPx);
    setTransparentBg(design.transparentBg);
    setStarterKey(design.starterKey);
    setTintMode(design.tintMode);
    setAccentColorHex(initialAccent);
    setElements(design.elements);
    setServerBgUrl(design.backgroundUrl);
    setHasServerCustomBg(Boolean(design.backgroundStorageKey));
    setSelectedId(null);
    setOpenPopover(null);
    setUndoStack([]);
    setRedoStack([]);
    if (!isSameDesign) {
      const isDesktopViewport =
        typeof window !== "undefined" && typeof window.matchMedia === "function"
          ? window.matchMedia("(min-width: 1024px)").matches
          : true;
      const isBlankDesign = !design.starterKey && !design.backgroundStorageKey;
      setDrawerOpen(isBlankDesign && isDesktopViewport);
      if (isBlankDesign) {
        setActiveRail("templates");
      }
    }
    setHydratedDesignId(design.id);
    setSavedSnapshot(
      buildNormalizedDirtySnapshot({
        name: design.name,
        description: design.description ?? "",
        preset: design.preset,
        widthPx: design.widthPx,
        heightPx: design.heightPx,
        transparentBg: design.transparentBg,
        starterKey: design.starterKey,
        tintMode: design.tintMode,
        accentColorHex: initialAccent,
        elements: design.elements,
      }),
    );
  }, [design, brandingQuery.data?.branding?.brandPrimaryColor, isDirty]);

  // Native beforeunload guard when unsaved changes exist
  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  // Close open popovers on outside click
  useEffect(() => {
    if (!openPopover) return;
    const onDocClick = () => setOpenPopover(null);
    window.addEventListener("click", onDocClick);
    return () => window.removeEventListener("click", onDocClick);
  }, [openPopover]);

  const captureSnapshot = useCallback(
    (): StudioHistorySnapshot => ({
      starterKey,
      preset,
      widthPx,
      heightPx,
      transparentBg,
      elements: structuredClone(elements),
    }),
    [elements, heightPx, preset, starterKey, transparentBg, widthPx],
  );

  const pushUndoSnapshot = useCallback(() => {
    const snap = captureSnapshot();
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_HISTORY - 1)), snap]);
    setRedoStack([]);
  }, [captureSnapshot]);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const last = undoStack[undoStack.length - 1]!;
    const cur = captureSnapshot();
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((r) => [...r.slice(-(MAX_UNDO_HISTORY - 1)), cur]);
    setStarterKey(last.starterKey);
    setPreset(last.preset);
    setWidthPx(last.widthPx);
    setHeightPx(last.heightPx);
    setTransparentBg(last.transparentBg);
    setElements(last.elements);
    setSelectedId((prev) => (prev && last.elements.some((e) => e.id === prev) ? prev : null));
    setOpenPopover(null);
  }, [captureSnapshot, undoStack]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1]!;
    const cur = captureSnapshot();
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((u) => [...u.slice(-(MAX_UNDO_HISTORY - 1)), cur]);
    setStarterKey(next.starterKey);
    setPreset(next.preset);
    setWidthPx(next.widthPx);
    setHeightPx(next.heightPx);
    setTransparentBg(next.transparentBg);
    setElements(next.elements);
    setSelectedId((prev) => (prev && next.elements.some((e) => e.id === prev) ? prev : null));
    setOpenPopover(null);
  }, [captureSnapshot, redoStack]);

  const updateElement = useCallback(
    (
      id: string,
      updater: (el: DesignOverlayElement) => DesignOverlayElement,
      recordUndo = true,
    ) => {
      if (recordUndo) {
        pushUndoSnapshot();
      }
      setElements((prev) => prev.map((el) => (el.id === id ? updater(el) : el)));
    },
    [pushUndoSnapshot],
  );

  const updateElementLive = useCallback(
    (id: string, updater: (el: DesignOverlayElement) => DesignOverlayElement) => {
      setElements((prev) => prev.map((el) => (el.id === id ? updater(el) : el)));
    },
    [],
  );

  const handleDuplicateLayer = useCallback(
    (id: string) => {
      const source = elements.find((el) => el.id === id);
      if (!source || !canManage) return;
      pushUndoSnapshot();
      const copyId = `${source.type}_${Date.now().toString(36)}`;
      const ew = source.type === "qr" ? source.size : source.width;
      const eh = source.type === "qr" ? source.size : source.height;
      const copy: DesignOverlayElement = {
        ...structuredClone(source),
        id: copyId,
        x: Math.min(Math.max(0, widthPx - ew), source.x + 28),
        y: Math.min(Math.max(0, heightPx - eh), source.y + 28),
      };
      setElements((prev) => [...prev, copy]);
      setSelectedId(copyId);
      setOpenPopover(null);
    },
    [canManage, elements, heightPx, pushUndoSnapshot, widthPx],
  );

  const handleDeleteLayer = useCallback(
    (id: string) => {
      if (!canManage || lockedIds.has(id)) return;
      pushUndoSnapshot();
      setElements((prev) => prev.filter((el) => el.id !== id));
      setSelectedId((prev) => (prev === id ? null : prev));
      setOpenPopover(null);
    },
    [canManage, lockedIds, pushUndoSnapshot],
  );

  // Keyboard shortcuts (strictly suppressed in inputs & whenever any <dialog open> is active)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;

      const target = e.target as HTMLElement | null;
      const inEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);

      if (e.key === "Escape") {
        if (openPopover) {
          e.preventDefault();
          setOpenPopover(null);
          const trigger = popoverTriggerRef.current;
          if (trigger && trigger.isConnected) {
            queueMicrotask(() => trigger.focus());
          }
          return;
        }
        if (!inEditable && selectedId) {
          e.preventDefault();
          setSelectedId(null);
        }
        return;
      }

      if (inEditable || !canManage) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      if (!selectedId) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        handleDuplicateLayer(selectedId);
        return;
      }

      if (lockedIds.has(selectedId)) return;

      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        handleDeleteLayer(selectedId);
        return;
      }

      const step = e.shiftKey ? 10 : 1;
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        pushUndoSnapshot();
        setElements((prev) =>
          prev.map((el) => {
            if (el.id !== selectedId) return el;
            const ew = el.type === "qr" ? el.size : el.width;
            const eh = el.type === "qr" ? el.size : el.height;
            if (e.key === "ArrowUp") return { ...el, y: Math.max(0, el.y - step) };
            if (e.key === "ArrowDown") return { ...el, y: Math.min(heightPx - eh, el.y + step) };
            if (e.key === "ArrowLeft") return { ...el, x: Math.max(0, el.x - step) };
            return { ...el, x: Math.min(widthPx - ew, el.x + step) };
          }),
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    canManage,
    handleDeleteLayer,
    handleDuplicateLayer,
    handleRedo,
    handleUndo,
    heightPx,
    lockedIds,
    openPopover,
    pushUndoSnapshot,
    selectedId,
    widthPx,
  ]);

  const selectedElement = elements.find((el) => el.id === selectedId) ?? null;
  const allowLoopbackHttp = isLoopbackOriginUrl(mainUrl) || isLoopbackOriginUrl(apiBaseUrl);
  const safeBgUrl = sanitizeExternalUrl(serverBgUrl, {
    allowRelativePaths: ["/api/public/", "/api/storage/public/"],
    allowLoopbackHttp,
  });
  const orgLogoUrl = sanitizeExternalUrl(brandingQuery.data?.branding?.logoUrl, {
    allowRelativePaths: ["/api/public/", "/api/storage/public/"],
    allowLoopbackHttp,
  });
  const orgBrandColor = brandingQuery.data?.branding?.brandPrimaryColor ?? "#4338ca";

  const sampleData = useMemo<StudioSampleData>(
    () => ({
      ...DEFAULT_STUDIO_SAMPLE_DATA,
      achievementName: name.trim() || DEFAULT_STUDIO_SAMPLE_DATA.achievementName,
      achievementDescription:
        description.trim() || DEFAULT_STUDIO_SAMPLE_DATA.achievementDescription,
      issuerName: activeOrg?.name || DEFAULT_STUDIO_SAMPLE_DATA.issuerName,
    }),
    [activeOrg?.name, description, name],
  );

  function buildSavePayload() {
    return {
      name: name.trim() || design?.name || "Untitled Design",
      description: description.trim() ? description.trim() : null,
      preset,
      widthPx,
      heightPx,
      transparentBg,
      starterKey,
      tintMode,
      accentColorHex:
        tintMode === "CUSTOM" && BRAND_HEX_COLOR_REGEX.test(accentColorHex.trim())
          ? accentColorHex.trim()
          : null,
      elements,
    };
  }

  const buildDraftPayload = useCallback(
    (): PreviewDesignDraftInput => ({
      name: name.trim() || design?.name,
      widthPx,
      heightPx,
      transparentBg,
      starterKey,
      tintMode,
      accentColorHex:
        tintMode === "CUSTOM" && BRAND_HEX_COLOR_REGEX.test(accentColorHex.trim())
          ? accentColorHex.trim()
          : null,
      elements,
    }),
    [
      accentColorHex,
      design?.name,
      elements,
      heightPx,
      name,
      starterKey,
      tintMode,
      transparentBg,
      widthPx,
    ],
  );

  async function handleSave() {
    if (!orgId || !workspaceId || !design || !canManage) return;
    setSaving(true);
    try {
      const payload = buildSavePayload();
      const updated = await updateDesign(orgId, workspaceId, design.id, payload, apiBaseUrl);
      hydratedDesignKeyRef.current = `${updated.id}:${updated.updatedAt}`;
      const syncedAccent = updated.accentColorHex ?? accentColorHex;
      setName(updated.name);
      setDescription(updated.description ?? "");
      setServerBgUrl(updated.backgroundUrl);
      setHasServerCustomBg(Boolean(updated.backgroundStorageKey));
      setSavedSnapshot(
        buildNormalizedDirtySnapshot({
          name: updated.name,
          description: updated.description ?? "",
          preset: updated.preset,
          widthPx: updated.widthPx,
          heightPx: updated.heightPx,
          transparentBg: updated.transparentBg,
          starterKey: updated.starterKey,
          tintMode: updated.tintMode,
          accentColorHex: syncedAccent,
          elements: updated.elements,
        }),
      );
      await designQuery.mutate(updated, { revalidate: false });
      toast({ variant: "success", title: "Design saved" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Save failed",
        description: err instanceof ApiError ? err.message : "Could not save design.",
      });
    } finally {
      setSaving(false);
    }
  }

  // Immediate Background Upload & Clear BG persistence (re-baselining only bg/starter fields in dirty snapshot!)
  async function handleUploadBackground(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !orgId || !workspaceId || !design || !canManage) return;
    const lower = file.name.toLowerCase();
    const isSvg = file.type === "image/svg+xml" || lower.endsWith(".svg");
    const isPng = file.type === "image/png" || lower.endsWith(".png");
    if (!isSvg && !isPng) {
      toast({ variant: "error", title: "Background must be an SVG or PNG file." });
      return;
    }

    setUploadingBg(true);
    try {
      const payload = isSvg
        ? { backgroundSvg: await file.text() }
        : { backgroundPngBase64: await readFileAsBase64(file) };
      const updated = await updateDesign(orgId, workspaceId, design.id, payload, apiBaseUrl);
      hydratedDesignKeyRef.current = `${updated.id}:${updated.updatedAt}`;
      setStarterKey(null);
      setServerBgUrl(updated.backgroundUrl);
      setHasServerCustomBg(Boolean(updated.backgroundStorageKey));
      setSavedSnapshot((prev) => {
        if (!prev) return prev;
        try {
          const parsed = JSON.parse(prev) as Record<string, unknown>;
          return JSON.stringify({ ...parsed, starterKey: null });
        } catch {
          return prev;
        }
      });
      await designQuery.mutate(updated, { revalidate: false });
      toast({ variant: "success", title: "Custom background uploaded" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Background upload failed",
        description: err instanceof ApiError ? err.message : "Upload rejected.",
      });
    } finally {
      setUploadingBg(false);
    }
  }

  async function handleClearBackground() {
    if (!orgId || !workspaceId || !design || !canManage) return;
    setUploadingBg(true);
    try {
      const updated = await updateDesign(
        orgId,
        workspaceId,
        design.id,
        { starterKey: null, backgroundStorageKey: null },
        apiBaseUrl,
      );
      hydratedDesignKeyRef.current = `${updated.id}:${updated.updatedAt}`;
      setStarterKey(null);
      setServerBgUrl(null);
      setHasServerCustomBg(false);
      setSavedSnapshot((prev) => {
        if (!prev) return prev;
        try {
          const parsed = JSON.parse(prev) as Record<string, unknown>;
          return JSON.stringify({ ...parsed, starterKey: null });
        } catch {
          return prev;
        }
      });
      await designQuery.mutate(updated, { revalidate: false });
      toast({ variant: "success", title: "Background cleared" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Could not clear background",
        description: err instanceof ApiError ? err.message : "Request failed.",
      });
    } finally {
      setUploadingBg(false);
    }
  }

  async function handleUploadOverlayAsset(
    event: ChangeEvent<HTMLInputElement>,
    replaceElementId?: string,
  ) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !orgId || !workspaceId || !design || !canManage) return;
    if (file.size > MAX_OVERLAY_ASSET_BYTES) {
      toast({ variant: "error", title: "Overlay image must be at most 3 MB." });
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
      const dataBase64 = await readFileAsBase64(file);
      const uploaded = await uploadDesignAsset(
        orgId,
        workspaceId,
        { fileName: file.name, mimeType, dataBase64 },
        apiBaseUrl,
      );
      pushUndoSnapshot();
      if (replaceElementId) {
        setElements((prev) =>
          prev.map((el) =>
            el.id === replaceElementId && el.type === "image"
              ? { ...el, storageKey: uploaded.storageKey }
              : el,
          ),
        );
        toast({ variant: "success", title: "Image layer replaced" });
      } else {
        const isBadge = design.kind === "BADGE";
        const w = Math.round(widthPx * (isBadge ? 0.3 : 0.22));
        const h = Math.round(heightPx * (isBadge ? 0.22 : 0.16));
        const pos = findNonOverlappingPosition(
          elements,
          {
            x: Math.round((widthPx - w) / 2),
            y: Math.round(heightPx * (isBadge ? 0.56 : 0.7)),
            width: w,
            height: h,
          },
          { widthPx, heightPx },
        );
        const newEl: DesignImageElement = {
          id: `image_${Date.now().toString(36)}`,
          type: "image",
          storageKey: uploaded.storageKey,
          x: pos.x,
          y: pos.y,
          width: w,
          height: h,
          objectFit: "contain",
        };
        setElements((prev) => [...prev, newEl]);
        setSelectedId(newEl.id);
        toast({ variant: "success", title: "Image layer added" });
      }
    } catch (err) {
      toast({
        variant: "error",
        title: "Image upload failed",
        description: err instanceof ApiError ? err.message : "Upload rejected.",
      });
    } finally {
      setUploadingAsset(false);
    }
  }

  async function handleInsertDrawnSignatureSvg(svgMarkup: string): Promise<boolean> {
    if (!orgId || !workspaceId || !design || !canManage) return false;
    try {
      const bytes = new TextEncoder().encode(svgMarkup);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]!);
      }
      const uploaded = await uploadDesignAsset(
        orgId,
        workspaceId,
        {
          fileName: `signature-${Date.now()}.svg`,
          mimeType: "image/svg+xml",
          dataBase64: btoa(binary),
        },
        apiBaseUrl,
      );
      pushUndoSnapshot();
      const w = Math.round(widthPx * 0.24);
      const h = Math.round(heightPx * 0.12);
      const pos = findNonOverlappingPosition(
        elements,
        {
          x: Math.round((widthPx - w) / 2),
          y: Math.round(heightPx * 0.72),
          width: w,
          height: h,
        },
        { widthPx, heightPx },
      );
      const newEl: DesignImageElement = {
        id: `sig_draw_${Date.now().toString(36)}`,
        type: "image",
        storageKey: uploaded.storageKey,
        x: pos.x,
        y: pos.y,
        width: w,
        height: h,
        objectFit: "contain",
      };
      setElements((prev) => [...prev, newEl]);
      setSelectedId(newEl.id);
      toast({ variant: "success", title: "Drawn SVG signature added" });
      return true;
    } catch (err) {
      toast({
        variant: "error",
        title: "Signature upload failed",
        description: err instanceof ApiError ? err.message : "Upload rejected.",
      });
      return false;
    }
  }

  function handleInsertTypedSignature(
    signerName: string,
    fontFamily: DesignFontFamily,
    color: string,
  ) {
    if (!design || !canManage) return;
    pushUndoSnapshot();
    const w = Math.round(widthPx * 0.34);
    const h = Math.round(heightPx * 0.1);
    const pos = findNonOverlappingPosition(
      elements,
      {
        x: Math.round((widthPx - w) / 2),
        y: Math.round(heightPx * 0.72),
        width: w,
        height: h,
      },
      { widthPx, heightPx },
    );
    const newEl: DesignTextElement = {
      id: `sig_text_${Date.now().toString(36)}`,
      type: "text",
      binding: signerName,
      x: pos.x,
      y: pos.y,
      width: w,
      height: h,
      fontFamily,
      minFontSize: 28,
      maxFontSize: 60,
      fontWeight: 400,
      color,
      align: "center",
      direction: "auto",
      maxLines: 1,
    };
    setElements((prev) => [...prev, newEl]);
    setSelectedId(newEl.id);
    toast({ variant: "success", title: "Typed signature inserted" });
  }

  function handleAddTextPreset(kind: "heading" | "subheading" | "body") {
    if (!design || !canManage) return;
    pushUndoSnapshot();
    const isBadge = design.kind === "BADGE";
    const config =
      kind === "heading"
        ? {
            binding: isBadge ? "{{achievement_name}}" : "Certificate of Excellence",
            fontFamily: "NotoSerif" as DesignFontFamily,
            minFontSize: 24,
            maxFontSize: isBadge ? 44 : 58,
            fontWeight: 700 as const,
            color: "#0f172a",
            maxLines: 2,
          }
        : kind === "subheading"
          ? {
              binding: "Presented in recognition of",
              fontFamily: "NotoSans" as DesignFontFamily,
              minFontSize: 18,
              maxFontSize: 32,
              fontWeight: 400 as const,
              color: "#334155",
              maxLines: 2,
            }
          : {
              binding: "{{achievement_description}}",
              fontFamily: "NotoSans" as DesignFontFamily,
              minFontSize: 14,
              maxFontSize: 24,
              fontWeight: 400 as const,
              color: "#475569",
              maxLines: 3,
            };
    const w = Math.round(widthPx * 0.72);
    const h = Math.round(heightPx * 0.12);
    const pos = findNonOverlappingPosition(
      elements,
      {
        x: Math.round(widthPx * 0.14),
        y: Math.round(heightPx * (isBadge ? 0.58 : 0.42)),
        width: w,
        height: h,
      },
      { widthPx, heightPx },
    );
    const newEl: DesignTextElement = {
      id: `text_${Date.now().toString(36)}`,
      type: "text",
      x: pos.x,
      y: pos.y,
      width: w,
      height: h,
      align: "center",
      direction: "auto",
      ...config,
    };
    setElements((prev) => [...prev, newEl]);
    setSelectedId(newEl.id);
  }

  function handleInsertBinding(_label: string, binding: string) {
    if (!design || !canManage) return;
    pushUndoSnapshot();
    const sel = elements.find((el) => el.id === selectedId && el.type === "text");
    if (sel && sel.type === "text") {
      setElements((prev) =>
        prev.map((el) =>
          el.id === sel.id && el.type === "text"
            ? {
                ...el,
                binding: el.binding ? `${el.binding} ${binding}` : binding,
                ...(hasDateBinding(binding) && !el.dateFormat ? { dateFormat: "long" } : {}),
              }
            : el,
        ),
      );
      return;
    }
    const w = Math.round(widthPx * 0.68);
    const h = Math.round(heightPx * 0.09);
    const pos = findNonOverlappingPosition(
      elements,
      {
        x: Math.round(widthPx * 0.16),
        y: Math.round(heightPx * 0.62),
        width: w,
        height: h,
      },
      { widthPx, heightPx },
    );
    const newEl: DesignTextElement = {
      id: `attr_${Date.now().toString(36)}`,
      type: "text",
      binding,
      ...(hasDateBinding(binding) ? { dateFormat: "long" as const } : {}),
      x: pos.x,
      y: pos.y,
      width: w,
      height: h,
      fontFamily: "NotoSans",
      minFontSize: 16,
      maxFontSize: 34,
      fontWeight: 700,
      color: "#0f172a",
      align: "center",
      direction: "auto",
      maxLines: 1,
    };
    setElements((prev) => [...prev, newEl]);
    setSelectedId(newEl.id);
  }

  function handleAddQr() {
    if (!design || !canManage) return;
    const existingQrCount = elements.filter((el) => el.type === "qr").length;
    pushUndoSnapshot();
    const size = Math.min(200, Math.round(Math.min(widthPx, heightPx) * 0.16));
    const pos = findNonOverlappingPosition(
      elements,
      {
        x: Math.max(0, widthPx - size - 80),
        y: Math.max(0, heightPx - size - 80),
        width: size,
        height: size,
      },
      { widthPx, heightPx },
    );
    const newEl: DesignQrElement = {
      id: `qr_${Date.now().toString(36)}`,
      type: "qr",
      x: pos.x,
      y: pos.y,
      size,
      foregroundColor: "#0f172a",
      backgroundColor: "#ffffff",
    };
    setElements((prev) => [...prev, newEl]);
    setSelectedId(newEl.id);
    if (existingQrCount > 0) {
      toast({
        variant: "info",
        title: "Additional QR code added",
        description:
          "This design already includes a QR code. All QR codes link to the same verification page.",
      });
    }
  }

  function handleAddLogo() {
    if (!design || !canManage) return;
    pushUndoSnapshot();
    const isBadge = design.kind === "BADGE";
    const w = Math.round(widthPx * (isBadge ? 0.24 : 0.16));
    const h = Math.round(heightPx * (isBadge ? 0.24 : 0.14));
    const pos = findNonOverlappingPosition(
      elements,
      {
        x: Math.round((widthPx - w) / 2),
        y: Math.round(heightPx * (isBadge ? 0.22 : 0.08)),
        width: w,
        height: h,
      },
      { widthPx, heightPx },
    );
    const newEl: DesignLogoElement = {
      id: `logo_${Date.now().toString(36)}`,
      type: "logo",
      x: pos.x,
      y: pos.y,
      width: w,
      height: h,
      objectFit: "contain",
    };
    setElements((prev) => [...prev, newEl]);
    setSelectedId(newEl.id);
  }

  function handleApplyStarter(starter: DesignStarterCatalogItemDto) {
    if (!design || !canManage || starter.kind !== design.kind) return;
    pushUndoSnapshot();
    setStarterKey(starter.key);
    setPreset(starter.preset);
    setWidthPx(starter.widthPx);
    setHeightPx(starter.heightPx);
    setTransparentBg(starter.transparentBg);
    setElements((prev) => clampElementsToCanvas(prev, starter.widthPx, starter.heightPx));
    toast({ variant: "success", title: `Applied starter "${starter.name}"` });
  }

  function handleResetToStarterDefaults() {
    if (!starterKey || !canManage) return;
    const match = (startersQuery.data?.items ?? []).find((s) => s.key === starterKey);
    if (!match) return;
    pushUndoSnapshot();
    setElements(structuredClone(match.defaultElements));
    setSelectedId(null);
    toast({ variant: "success", title: "Reset layout to starter defaults" });
  }

  function handleChangePaperPreset(
    nextPreset: Exclude<DesignPresetValue, "CUSTOM" | "BADGE_SQUARE">,
  ) {
    if (!canManage || design?.kind === "BADGE") return;
    const dims = DESIGN_PRESET_DIMENSIONS[nextPreset];
    pushUndoSnapshot();
    setPreset(nextPreset);
    setWidthPx(dims.widthPx);
    setHeightPx(dims.heightPx);
    setElements((prev) => clampElementsToCanvas(prev, dims.widthPx, dims.heightPx));
  }

  function handleMoveLayer(id: string, delta: 1 | -1) {
    if (!canManage) return;
    const idx = elements.findIndex((el) => el.id === id);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= elements.length) return;
    pushUndoSnapshot();
    setElements((prev) => {
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(nextIdx, 0, item!);
      return next;
    });
    setOpenPopover(null);
  }

  function handleCenterHorizontal(id: string) {
    if (!canManage || lockedIds.has(id)) return;
    updateElement(id, (el) => {
      const ew = el.type === "qr" ? el.size : el.width;
      return { ...el, x: Math.round((widthPx - ew) / 2) };
    });
    setOpenPopover(null);
  }

  function handleToggleLock(id: string) {
    setLockedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setOpenPopover(null);
  }

  if (designQuery.isLoading) {
    return (
      <div className="p-6">
        <h1 className="text-lg font-semibold text-fg">Design Studio</h1>
        <p className="mt-2 text-sm text-muted">Loading design template…</p>
      </div>
    );
  }

  if (designQuery.error || !design) {
    return (
      <div className="space-y-3 p-6">
        <h1 className="text-lg font-semibold text-fg">Design not found</h1>
        <p className="text-sm text-muted">
          {designQuery.error instanceof ApiError
            ? designQuery.error.message
            : "This design could not be loaded in the active workspace."}
        </p>
        <Link href="/designs" className="text-sm font-medium text-brand hover:underline">
          ← Back to Designs
        </Link>
      </div>
    );
  }

  const isHydrated = hydratedDesignId === design.id;
  const effectiveStarterKey = isHydrated ? starterKey : design.starterKey;
  const effectiveTintMode = isHydrated ? tintMode : design.tintMode;
  const effectiveAccentColorHex = isHydrated
    ? accentColorHex
    : (design.accentColorHex ?? orgBrandColor);
  const newCredentialHref =
    design.kind === "BADGE"
      ? `/credentials?new=1&badgeDesignId=${encodeURIComponent(design.id)}`
      : `/credentials?new=1&certificateDesignId=${encodeURIComponent(design.id)}`;

  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] flex-col bg-bg">
      {/* Row 1: Consolidated Studio Header (Back / Title / Status left · Name / Use / Preview / Save right) */}
      <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <Link
            href="/designs"
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-muted hover:bg-surface-elevated hover:text-fg"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back</span>
          </Link>
          <span className="text-muted/50" aria-hidden="true">
            /
          </span>
          <h1 className="truncate text-sm font-semibold text-fg">Design Studio</h1>
          <span
            data-testid="studio-dirty-indicator"
            className="hidden items-center gap-1.5 pl-1 text-xs text-muted md:inline-flex"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${isDirty ? "bg-warning" : "bg-success"}`}
              aria-hidden="true"
            />
            <span>{isDirty ? "Unsaved" : "Saved"}</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            aria-label="Design name"
            type="text"
            disabled={!canManage}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-36 truncate rounded-lg border border-border bg-bg px-2.5 py-1.5 text-xs font-medium text-fg focus:border-brand focus:outline-none disabled:opacity-60 sm:w-52"
          />
          <Link
            href={newCredentialHref}
            data-testid="use-in-new-credential-link"
            title="Use this design in a new credential"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-bg px-2.5 text-xs font-medium text-fg hover:bg-surface-elevated"
          >
            <Award className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
            <span className="hidden xl:inline">Use in New Credential</span>
            <span className="xl:hidden">Use</span>
          </Link>
          <button
            type="button"
            data-testid="render-design-preview-button"
            onClick={() => {
              setOpenPopover(null);
              setPreviewModalOpen(true);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-bg px-2.5 text-xs font-semibold text-fg hover:bg-surface-elevated cursor-pointer"
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Preview</span>
          </button>
          {canManage && (
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={saving}
              data-testid="save-design-button"
              onClick={() => void handleSave()}
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              Save Design
            </Button>
          )}
        </div>
      </div>

      {/* Compact Mobile Tip Banner (< lg only, dismissible) */}
      {!mobileTipDismissed && (
        <div
          data-testid="studio-mobile-tip"
          className="flex items-center justify-between gap-2 border-b border-border bg-surface-elevated/60 px-3 py-1.5 text-xs text-muted lg:hidden"
        >
          <span>Best experienced on desktop — tap a tool below to edit.</span>
          <button
            type="button"
            aria-label="Dismiss desktop tip"
            onClick={() => setMobileTipDismissed(true)}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted hover:bg-surface hover:text-fg cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Canvas-First 2-Zone Body (Zero Permanent Right Inspector!) */}
      <div className="flex min-w-0 flex-1 flex-col lg:flex-row">
        <StudioBuilderRail
          orgId={orgId}
          workspaceId={workspaceId}
          designKind={design.kind}
          canManage={canManage}
          activeRail={activeRail}
          drawerOpen={drawerOpen}
          onSelectRail={(tab) => {
            if (activeRail === tab && drawerOpen) {
              setDrawerOpen(false);
            } else {
              setActiveRail(tab);
              setDrawerOpen(true);
            }
          }}
          onCloseDrawer={() => setDrawerOpen(false)}
          starters={startersQuery.data?.items ?? []}
          activeStarterKey={effectiveStarterKey}
          tintMode={effectiveTintMode}
          accentColorHex={effectiveAccentColorHex}
          onTintModeChange={setTintMode}
          onAccentHexChange={setAccentColorHex}
          onApplyStarter={handleApplyStarter}
          onResetToStarterDefaults={handleResetToStarterDefaults}
          uploadingAsset={uploadingAsset}
          uploadingBg={uploadingBg}
          overlayAssetInputRef={overlayAssetInputRef}
          bgUploadInputRef={bgUploadInputRef}
          onAddLogo={handleAddLogo}
          onUploadOverlayAsset={(e) => void handleUploadOverlayAsset(e)}
          onUploadBackground={(e) => void handleUploadBackground(e)}
          onInsertTypedSignature={handleInsertTypedSignature}
          onInsertDrawnSignatureSvg={handleInsertDrawnSignatureSvg}
          onAddTextPreset={handleAddTextPreset}
          onInsertBinding={handleInsertBinding}
          onAddQr={handleAddQr}
          elements={elements}
          selectedId={selectedId}
          lockedIds={lockedIds}
          onSelectLayer={(id) => {
            setSelectedId(id);
            setOpenPopover(null);
          }}
          onMoveLayer={handleMoveLayer}
          onToggleLock={handleToggleLock}
          onDuplicateLayer={handleDuplicateLayer}
          onDeleteLayer={handleDeleteLayer}
        />

        {/* Right Canvas Workspace (~74–90% viewport!) */}
        <div className="flex min-w-0 flex-1 flex-col bg-bg">
          <StudioFormattingBar
            designKind={design.kind}
            canManage={canManage}
            description={description}
            preset={preset}
            widthPx={widthPx}
            heightPx={heightPx}
            transparentBg={transparentBg}
            tintMode={effectiveTintMode}
            accentColorHex={effectiveAccentColorHex}
            orgBrandColor={orgBrandColor}
            hasOrgLogo={Boolean(orgLogoUrl)}
            hasCustomBackground={hasServerCustomBg}
            uploadingBg={uploadingBg}
            uploadingAsset={uploadingAsset}
            selectedElement={selectedElement}
            openPopover={openPopover}
            onTogglePopover={handleTogglePopover}
            onDeselectToCanvas={() => {
              setSelectedId(null);
              setOpenPopover(null);
            }}
            onDescriptionChange={setDescription}
            onTransparentBgChange={setTransparentBg}
            onTintModeChange={setTintMode}
            onAccentHexChange={setAccentColorHex}
            onTriggerBgUpload={() => bgUploadInputRef.current?.click()}
            onClearBackground={() => void handleClearBackground()}
            onChangePaperPreset={handleChangePaperPreset}
            onUpdateElement={updateElement}
            replaceAssetInputRef={replaceAssetInputRef}
            onReplaceImageFile={(e, elementId) => void handleUploadOverlayAsset(e, elementId)}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            onUndo={handleUndo}
            onRedo={handleRedo}
            canvasMode={canvasMode}
            onCanvasModeChange={setCanvasMode}
            snapEnabled={snapEnabled}
            onToggleSnap={() => setSnapEnabled((s) => !s)}
          />

          <StudioCanvasStage
            orgId={orgId}
            workspaceId={workspaceId}
            apiBaseUrl={apiBaseUrl}
            allowLoopbackHttp={allowLoopbackHttp}
            canManage={canManage}
            designKind={design.kind}
            widthPx={widthPx}
            heightPx={heightPx}
            transparentBg={transparentBg}
            starterKey={effectiveStarterKey}
            tintMode={effectiveTintMode}
            accentColorHex={effectiveAccentColorHex}
            safeBgUrl={safeBgUrl}
            orgLogoUrl={orgLogoUrl}
            elements={elements}
            selectedId={selectedId}
            lockedIds={lockedIds}
            canvasMode={canvasMode}
            snapEnabled={snapEnabled}
            zoomPct={zoomPct}
            sampleData={sampleData}
            openPopover={openPopover}
            onSelectElement={(id) => {
              setSelectedId(id);
              setOpenPopover(null);
            }}
            onDoubleClickText={(id) => {
              setSelectedId(id);
              handleTogglePopover("textedit");
            }}
            onTogglePopover={handleTogglePopover}
            onZoomChange={setZoomPct}
            onPushUndoSnapshot={pushUndoSnapshot}
            onUpdateElementLive={updateElementLive}
            onInsertInlineAttribute={(elementId, binding) => {
              updateElement(elementId, (el) =>
                el.type === "text"
                  ? { ...el, binding: el.binding ? `${el.binding} ${binding}` : binding }
                  : el,
              );
              setOpenPopover(null);
            }}
            onCenterHorizontal={handleCenterHorizontal}
            onMoveLayer={handleMoveLayer}
            onToggleLock={handleToggleLock}
            onDuplicateLayer={handleDuplicateLayer}
            onDeleteLayer={handleDeleteLayer}
          />
        </div>
      </div>

      {/* Editable Live Sample-Data Preview Dialog */}
      <LivePreviewDialog
        open={previewModalOpen}
        onClose={() => setPreviewModalOpen(false)}
        orgId={orgId}
        workspaceId={workspaceId}
        designId={design.id}
        kind={design.kind}
        transparentBg={transparentBg}
        defaultSampleData={sampleData}
        buildDraftPayload={buildDraftPayload}
      />
    </div>
  );
}
