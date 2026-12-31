"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  Dialog,
  Input,
  previewDesign,
  useToast,
  useVariables,
  type DesignKindValue,
  type DesignPreviewResponseDto,
  type PreviewDesignDraftInput,
} from "@credify/react-shared";
import { CHECKERBOARD_STYLE, type StudioSampleData } from "./studio-types";

export interface LivePreviewDialogProps {
  open: boolean;
  onClose: () => void;
  orgId: string | undefined;
  workspaceId: string | undefined;
  designId: string | undefined;
  kind: DesignKindValue;
  transparentBg: boolean;
  defaultSampleData: StudioSampleData;
  buildDraftPayload: () => PreviewDesignDraftInput;
}

export function LivePreviewDialog({
  open,
  onClose,
  orgId,
  workspaceId,
  designId,
  kind,
  transparentBg,
  defaultSampleData,
  buildDraftPayload,
}: LivePreviewDialogProps) {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const isBadge = kind === "BADGE";
  const [format, setFormat] = useState<"png" | "svg" | "pdf">("png");
  const [sample, setSample] = useState<StudioSampleData>(defaultSampleData);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<DesignPreviewResponseDto | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    if (isBadge && format === "pdf") {
      setFormat("png");
    }
  }, [isBadge, format]);

  const runPreview = useCallback(
    async (nextFormat: "png" | "svg" | "pdf", nextSample: StudioSampleData) => {
      if (!orgId || !workspaceId || !designId) return;
      const reqId = ++requestSeqRef.current;
      const effectiveFormat = isBadge && nextFormat === "pdf" ? "png" : nextFormat;
      setLoading(true);
      setErrorMessage(null);
      try {
        const cleanSample: Record<string, unknown> = {};
        if (nextSample.recipientName.trim())
          cleanSample.recipientName = nextSample.recipientName.trim();
        if (nextSample.achievementName.trim())
          cleanSample.achievementName = nextSample.achievementName.trim();
        if (nextSample.achievementDescription.trim()) {
          cleanSample.achievementDescription = nextSample.achievementDescription.trim();
        }
        if (nextSample.issuerName.trim()) cleanSample.issuerName = nextSample.issuerName.trim();
        if (nextSample.issuedAt.trim()) cleanSample.issuedAt = nextSample.issuedAt.trim();
        if (nextSample.publicCode.trim()) cleanSample.publicCode = nextSample.publicCode.trim();
        if (nextSample.validFrom.trim()) cleanSample.validFrom = nextSample.validFrom.trim();
        if (nextSample.expiresAt.trim()) cleanSample.expiresAt = nextSample.expiresAt.trim();
        if (nextSample.customCredits.trim()) {
          cleanSample.customFields = { credits: nextSample.customCredits.trim() };
        }

        const res = await previewDesign(
          orgId,
          workspaceId,
          designId,
          {
            format: effectiveFormat,
            draft: buildDraftPayload(),
            sampleData: cleanSample as never,
          },
          apiBaseUrl,
        );
        if (reqId !== requestSeqRef.current) return;
        setResult(res);
      } catch (err) {
        if (reqId !== requestSeqRef.current) return;
        const msg = err instanceof ApiError ? err.message : "Failed to render preview.";
        setErrorMessage(msg);
        toast({ variant: "error", title: "Preview failed", description: msg });
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [apiBaseUrl, buildDraftPayload, designId, isBadge, orgId, toast, workspaceId],
  );

  // Auto-render immediately when opened so data-testid="design-preview-output" becomes visible in 1 click
  useEffect(() => {
    if (!open) {
      requestSeqRef.current += 1;
      setLoading(false);
      return;
    }
    setResult(null);
    setErrorMessage(null);
    setSample(defaultSampleData);
    const initialFmt = isBadge && format === "pdf" ? "png" : format;
    void runPreview(initialFmt, defaultSampleData);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const formats: ReadonlyArray<"png" | "svg" | "pdf"> = isBadge
    ? ["png", "svg"]
    : ["png", "svg", "pdf"];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Live Design Preview"
      description={`Preview your draft with exact ${isBadge ? "badge" : "certificate"} typography before saving.`}
      maxWidthClass="max-w-5xl"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button
            type="button"
            variant="primary"
            loading={loading}
            onClick={() => void runPreview(format, sample)}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Update Preview
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Left: Editable Sample Data Controls */}
          <div className="space-y-3 lg:col-span-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-border bg-surface-elevated p-0.5 text-xs">
                {formats.map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => {
                      setFormat(f);
                      void runPreview(f, sample);
                    }}
                    className={`rounded-md px-2.5 py-1 font-medium uppercase cursor-pointer ${
                      format === f ? "bg-brand text-brand-fg" : "text-muted hover:text-fg"
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={loading}
                onClick={() => void runPreview(format, sample)}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Render
              </Button>
            </div>

            <Input
              label="Recipient name"
              value={sample.recipientName}
              onChange={(e) => setSample((s) => ({ ...s, recipientName: e.target.value }))}
            />

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  const next = {
                    ...sample,
                    recipientName: "Prof. Giorgi Aleksandre Kobiashvili-Tsereteli III",
                  };
                  setSample(next);
                  void runPreview(format, next);
                }}
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Stress-Test Long Name
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSample(defaultSampleData);
                  void runPreview(format, defaultSampleData);
                }}
              >
                Reset Defaults
              </Button>
            </div>

            <Input
              label="Achievement name"
              value={sample.achievementName}
              onChange={(e) => setSample((s) => ({ ...s, achievementName: e.target.value }))}
            />
            <Input
              label="Achievement description"
              value={sample.achievementDescription}
              onChange={(e) => setSample((s) => ({ ...s, achievementDescription: e.target.value }))}
            />
            <Input
              label="Issuer name"
              value={sample.issuerName}
              onChange={(e) => setSample((s) => ({ ...s, issuerName: e.target.value }))}
            />

            <div className="grid grid-cols-2 gap-2">
              <Input
                label="Issued date"
                type="date"
                value={sample.issuedAt}
                onChange={(e) => setSample((s) => ({ ...s, issuedAt: e.target.value }))}
              />
              <Input
                label="Public code"
                value={sample.publicCode}
                onChange={(e) => setSample((s) => ({ ...s, publicCode: e.target.value }))}
              />
              <Input
                label="Valid from"
                type="date"
                value={sample.validFrom}
                onChange={(e) => setSample((s) => ({ ...s, validFrom: e.target.value }))}
              />
              <Input
                label="Expires at"
                type="date"
                value={sample.expiresAt}
                onChange={(e) => setSample((s) => ({ ...s, expiresAt: e.target.value }))}
              />
            </div>
          </div>

          {/* Right: Live Rendered Output */}
          <div className="space-y-3 lg:col-span-8">
            {errorMessage && (
              <div
                role="alert"
                className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
              >
                {errorMessage}
              </div>
            )}

            <div
              className="flex min-h-[340px] items-center justify-center rounded-xl border border-border bg-surface-elevated p-4"
              style={transparentBg ? CHECKERBOARD_STYLE : undefined}
            >
              {loading && !result ? (
                <p className="text-sm text-muted">Rendering preview…</p>
              ) : result ? (
                <div data-testid="design-preview-output" className="w-full">
                  {result.contentType.includes("png") ? (
                    <img
                      src={result.dataUrlOrSvg}
                      alt="Rendered design preview"
                      className="mx-auto max-h-[56vh] w-auto max-w-full rounded border border-border shadow-sm"
                    />
                  ) : result.contentType.includes("svg") ? (
                    <img
                      src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.dataUrlOrSvg)}`}
                      alt="Rendered SVG design preview"
                      className="mx-auto max-h-[56vh] w-auto max-w-full rounded border border-border shadow-sm"
                    />
                  ) : (
                    <iframe
                      title="Rendered PDF design preview"
                      src={result.dataUrlOrSvg}
                      className="h-[56vh] w-full rounded border border-border bg-white"
                    />
                  )}
                </div>
              ) : (
                <p className="text-sm text-muted">Click Render to generate a live preview.</p>
              )}
            </div>

            {result && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-muted">Unsaved draft preview · {format.toUpperCase()}</span>
                {result.warnings.length === 0 ? (
                  <Badge variant="success">All text fits cleanly</Badge>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {result.warnings.map((w) => (
                      <Badge key={`${w.elementId}-${w.reason}`} variant="warning">
                        {w.elementId}: {w.reason} ({w.fittedFontSize}px)
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
