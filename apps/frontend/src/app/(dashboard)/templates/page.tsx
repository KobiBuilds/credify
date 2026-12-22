"use client";

import { useState, type ChangeEvent, type FormEvent } from "react";
import Link from "next/link";
import { Layers, Plus, Trash2, Upload } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  Dialog,
  EmptyState,
  Input,
  Select,
  createTemplate,
  deleteTemplate,
  useTemplates,
  useToast,
  useVariables,
  type CredentialTemplateDto,
  type TemplateFormatValue,
} from "@credify/react-shared";
import { useTenant } from "../../../context/tenant-context";

const FORMAT_OPTIONS: { value: TemplateFormatValue; label: string }[] = [
  { value: "CERTIFICATE_A4_LANDSCAPE", label: "Certificate · A4 Landscape (1684×1191)" },
  { value: "CERTIFICATE_LETTER_LANDSCAPE", label: "Certificate · US Letter (1584×1224)" },
  { value: "BADGE_SQUARE", label: "Digital Badge · Square (1024×1024)" },
  { value: "CUSTOM_SVG", label: "Custom SVG Background (Figma / Illustrator)" },
  { value: "CUSTOM_PNG", label: "Custom PNG Background" },
];

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function formatLabel(format: TemplateFormatValue): string {
  switch (format) {
    case "CERTIFICATE_A4_LANDSCAPE":
      return "A4 Landscape";
    case "CERTIFICATE_LETTER_LANDSCAPE":
      return "US Letter";
    case "BADGE_SQUARE":
      return "Square Badge";
    case "CUSTOM_SVG":
      return "Custom SVG";
    case "CUSTOM_PNG":
      return "Custom PNG";
  }
}

export default function TemplatesPage() {
  const { activeOrg, activeWorkspace } = useTenant();
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();

  const orgId = activeOrg?.id;
  const workspaceId = activeWorkspace?.id;
  const effectiveRole = activeWorkspace?.role ?? activeOrg?.role ?? "VIEWER";
  const canManage =
    effectiveRole === "OWNER" || effectiveRole === "ADMIN" || effectiveRole === "MEMBER";

  const templatesQuery = useTemplates(orgId, workspaceId);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [format, setFormat] = useState<TemplateFormatValue>("CERTIFICATE_A4_LANDSCAPE");
  const [defaultAchievementName, setDefaultAchievementName] = useState("");
  const [defaultAchievementDescription, setDefaultAchievementDescription] = useState("");
  const [defaultCriteriaNarrative, setDefaultCriteriaNarrative] = useState("");
  const [backgroundSvg, setBackgroundSvg] = useState<string | undefined>(undefined);
  const [backgroundPngBase64, setBackgroundPngBase64] = useState<string | undefined>(undefined);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<CredentialTemplateDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  function resetCreateForm() {
    setName("");
    setDescription("");
    setFormat("CERTIFICATE_A4_LANDSCAPE");
    setDefaultAchievementName("");
    setDefaultAchievementDescription("");
    setDefaultCriteriaNarrative("");
    setBackgroundSvg(undefined);
    setBackgroundPngBase64(undefined);
    setUploadedFileName(null);
  }

  async function handleFileSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      toast({
        variant: "error",
        title: "File exceeds 5 MB limit",
        description: "Template background files must be 5 MB or smaller.",
      });
      return;
    }

    const lower = file.name.toLowerCase();
    if (lower.endsWith(".svg") || file.type === "image/svg+xml") {
      const text = await file.text();
      setBackgroundSvg(text);
      setBackgroundPngBase64(undefined);
      setFormat("CUSTOM_SVG");
      setUploadedFileName(file.name);
      return;
    }

    if (lower.endsWith(".png") || file.type === "image/png") {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 1) {
        binary += String.fromCharCode(bytes[i]!);
      }
      setBackgroundPngBase64(btoa(binary));
      setBackgroundSvg(undefined);
      setFormat("CUSTOM_PNG");
      setUploadedFileName(file.name);
      return;
    }

    toast({
      variant: "error",
      title: "Unsupported file format",
      description: "Upload an .svg or .png artwork background.",
    });
  }

  async function handleCreateSubmit(event: FormEvent) {
    event.preventDefault();
    if (!orgId || !workspaceId) return;
    setSubmitting(true);
    try {
      await createTemplate(
        orgId,
        workspaceId,
        {
          name: name.trim(),
          description: description.trim() || undefined,
          format,
          backgroundSvg,
          backgroundPngBase64,
          defaultAchievementName: defaultAchievementName.trim(),
          defaultAchievementDescription: defaultAchievementDescription.trim(),
          defaultCriteriaNarrative: defaultCriteriaNarrative.trim() || undefined,
        },
        apiBaseUrl,
      );
      await templatesQuery.mutate();
      toast({ variant: "success", title: "Template created" });
      resetCreateForm();
      setCreateOpen(false);
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to create template",
        description: err instanceof ApiError ? err.message : "Unexpected error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDelete() {
    if (!orgId || !workspaceId || !deleteTarget) return;
    setDeleting(true);
    try {
      await deleteTemplate(orgId, workspaceId, deleteTarget.id, apiBaseUrl);
      await templatesQuery.mutate();
      toast({ variant: "success", title: "Template deleted" });
      setDeleteTarget(null);
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to delete template",
        description: err instanceof ApiError ? err.message : "Unexpected error",
        referenceId: err instanceof ApiError ? err.requestId : undefined,
      });
    } finally {
      setDeleting(false);
    }
  }

  const templates = templatesQuery.data?.items ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Credential Templates</h1>
          <p className="mt-1 text-sm text-muted">
            Design deterministic vector certificates and badges with zero headless Chromium
            overhead.
          </p>
        </div>

        {canManage && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New Template
          </Button>
        )}
      </div>

      {templatesQuery.isLoading ? (
        <p className="text-sm text-muted">Loading templates…</p>
      ) : templatesQuery.error ? (
        <div
          role="alert"
          className="rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm text-danger"
        >
          {templatesQuery.error.message}
        </div>
      ) : templates.length === 0 ? (
        <EmptyState
          icon={<Layers className="h-6 w-6" aria-hidden="true" />}
          title="No credential templates yet"
          description="Create a preset certificate or upload a Figma/Illustrator SVG or PNG background to position dynamic recipient text fields and verification QR codes."
          action={
            canManage ? (
              <Button onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Create your first template
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {templates.map((tpl) => (
            <article
              key={tpl.id}
              data-testid={`template-card-${tpl.id}`}
              className="flex flex-col justify-between rounded-2xl border border-border bg-surface p-5 space-y-4"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <h2 className="text-base font-semibold text-fg">{tpl.name}</h2>
                  <Badge variant="neutral">{formatLabel(tpl.format)}</Badge>
                </div>
                {tpl.description && (
                  <p className="text-xs text-muted line-clamp-2">{tpl.description}</p>
                )}
                <dl className="grid grid-cols-2 gap-2 pt-2 text-xs text-muted">
                  <div>
                    <dt className="font-medium text-fg">Canvas</dt>
                    <dd>
                      {tpl.widthPx} × {tpl.heightPx} px
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium text-fg">Overlay Fields</dt>
                    <dd>{tpl.elements.length}</dd>
                  </div>
                </dl>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                <Link
                  href={`/templates/${tpl.id}`}
                  className="inline-flex items-center justify-center rounded-xl bg-brand px-3 py-1.5 text-xs font-medium text-brand-fg hover:opacity-90"
                >
                  Open Studio
                </Link>
                {canManage && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete ${tpl.name}`}
                    onClick={() => setDeleteTarget(tpl)}
                  >
                    <Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />
                  </Button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New Credential Template"
        description="Start from a standard certificate/badge canvas or upload a sanitized SVG/PNG background."
      >
        <form onSubmit={handleCreateSubmit} className="space-y-4">
          <Input
            label="Template name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Cloud Architecture Honors"
          />
          <Input
            label="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Awarded to graduates of the Cloud Architecture track."
          />
          <Select
            label="Canvas format"
            value={format}
            onChange={(e) => setFormat(e.target.value as TemplateFormatValue)}
            options={FORMAT_OPTIONS}
          />

          <div className="space-y-1.5">
            <label htmlFor="template-bg-upload" className="block text-sm font-medium text-fg">
              Background artwork (optional SVG or PNG, max 5 MB)
            </label>
            <label
              htmlFor="template-bg-upload"
              className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-bg px-4 py-3 text-xs text-muted hover:border-brand"
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>{uploadedFileName ?? "Choose SVG or PNG file"}</span>
              <input
                id="template-bg-upload"
                type="file"
                accept=".svg,.png,image/svg+xml,image/png"
                className="sr-only"
                onChange={handleFileSelect}
              />
            </label>
          </div>

          <Input
            label="Default achievement name"
            required
            value={defaultAchievementName}
            onChange={(e) => setDefaultAchievementName(e.target.value)}
            placeholder="Certified Cloud Architect"
          />
          <Input
            label="Default achievement description"
            required
            value={defaultAchievementDescription}
            onChange={(e) => setDefaultAchievementDescription(e.target.value)}
            placeholder="Demonstrated mastery of distributed systems and cloud security."
          />
          <Input
            label="Criteria narrative (optional)"
            value={defaultCriteriaNarrative}
            onChange={(e) => setDefaultCriteriaNarrative(e.target.value)}
            placeholder="Completed capstone exam with score >= 85%."
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              Create template
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="Delete template"
        description={
          deleteTarget
            ? `Permanently delete "${deleteTarget.name}"? Existing issued credentials remain intact.`
            : undefined
        }
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={() => setDeleteTarget(null)}>
            Cancel
          </Button>
          <Button variant="danger" loading={deleting} onClick={handleConfirmDelete}>
            Delete template
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
