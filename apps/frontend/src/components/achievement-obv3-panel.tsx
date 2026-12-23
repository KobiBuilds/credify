"use client";

import { useState } from "react";
import { Award, ChevronDown, ChevronRight, Copy, Plus, ShieldCheck, Trash2 } from "lucide-react";
import {
  ApiError,
  Badge,
  Button,
  Input,
  OBV3_ACHIEVEMENT_TYPES,
  OBV3_ALIGNMENT_TARGET_TYPES,
  OBV3_RESULT_TYPES,
  Select,
  attachAchievementEndorsement,
  detachAchievementEndorsement,
  useToast,
  useVariables,
  type AchievementMetadataDto,
  type CredentialCryptosuiteKey,
  type AchievementDto,
  type Obv3AlignmentItem,
  type Obv3ResultDescriptionItem,
} from "@credify/react-shared";

const COMPACT_JWS_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export interface AchievementObv3PanelProps {
  orgId: string | undefined;
  workspaceId: string | undefined;
  achievement: AchievementDto;
  defaultExpanded?: boolean;
  canManage: boolean;
  achievementType: string;
  onAchievementTypeChange: (next: string) => void;
  metadata: AchievementMetadataDto;
  onMetadataChange: (next: AchievementMetadataDto) => void;
  defaultCryptosuite: CredentialCryptosuiteKey;
  onDefaultCryptosuiteChange: (next: CredentialCryptosuiteKey) => void;
  defaultMandatoryPointersText: string;
  onDefaultMandatoryPointersTextChange: (next: string) => void;
  onEndorsementsMutated: () => Promise<unknown>;
}

const ACHIEVEMENT_TYPE_OPTIONS = [
  { value: "", label: "Default (Achievement)" },
  ...OBV3_ACHIEVEMENT_TYPES.map((value) => ({ value, label: value })),
];

const ALIGNMENT_TARGET_TYPE_OPTIONS = [
  { value: "", label: "None / unspecified" },
  ...OBV3_ALIGNMENT_TARGET_TYPES.map((value) => ({ value, label: value })),
];

const RESULT_TYPE_OPTIONS = OBV3_RESULT_TYPES.map((value) => ({ value, label: value }));

export function AchievementObv3Panel({
  orgId,
  workspaceId,
  achievement,
  defaultExpanded = true,
  canManage,
  achievementType,
  onAchievementTypeChange,
  metadata,
  onMetadataChange,
  defaultCryptosuite,
  onDefaultCryptosuiteChange,
  defaultMandatoryPointersText,
  onDefaultMandatoryPointersTextChange,
  onEndorsementsMutated,
}: AchievementObv3PanelProps) {
  const { apiBaseUrl } = useVariables();
  const { toast } = useToast();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [tagDraft, setTagDraft] = useState("");
  const [endorsementInput, setEndorsementInput] = useState("");
  const [attaching, setAttaching] = useState(false);
  const [detachingId, setDetachingId] = useState<string | null>(null);

  const tags = metadata.tag ?? [];
  const alignments = metadata.alignment ?? [];
  const resultDescriptions = metadata.resultDescription ?? [];
  const attachedEndorsements = achievement.attachedEndorsements ?? [];

  function patchMeta(patch: Partial<AchievementMetadataDto>) {
    const next: AchievementMetadataDto = { ...metadata, ...patch };
    for (const [key, val] of Object.entries(next)) {
      if (val === undefined || val === "" || (Array.isArray(val) && val.length === 0)) {
        delete (next as Record<string, unknown>)[key];
      }
    }
    onMetadataChange(next);
  }

  function addTag() {
    const trimmed = tagDraft.trim();
    if (!trimmed) return;
    if (tags.includes(trimmed) || tags.length >= 25) return;
    patchMeta({ tag: [...tags, trimmed] });
    setTagDraft("");
  }

  function removeTag(index: number) {
    patchMeta({ tag: tags.filter((_, idx) => idx !== index) });
  }

  function addAlignment() {
    if (alignments.length >= 25) return;
    const next: Obv3AlignmentItem = { targetName: "", targetUrl: "" };
    patchMeta({ alignment: [...alignments, next] });
  }

  function updateAlignment(index: number, patch: Partial<Obv3AlignmentItem>) {
    const next = alignments.map((item, idx) => {
      if (idx !== index) return item;
      const merged: Obv3AlignmentItem = { ...item, ...patch };
      if (!merged.targetCode) delete merged.targetCode;
      if (!merged.targetFramework) delete merged.targetFramework;
      if (!merged.targetType) delete merged.targetType;
      if (!merged.targetDescription) delete merged.targetDescription;
      return merged;
    });
    patchMeta({ alignment: next });
  }

  function removeAlignment(index: number) {
    patchMeta({ alignment: alignments.filter((_, idx) => idx !== index) });
  }

  function addResultDescription() {
    if (resultDescriptions.length >= 25) return;
    const next: Obv3ResultDescriptionItem = { name: "", resultType: "Percent" };
    patchMeta({ resultDescription: [...resultDescriptions, next] });
  }

  function updateResultDescription(index: number, patch: Partial<Obv3ResultDescriptionItem>) {
    const next = resultDescriptions.map((item, idx) => {
      if (idx !== index) return item;
      const merged: Obv3ResultDescriptionItem = { ...item, ...patch };
      if (!merged.valueMin) delete merged.valueMin;
      if (!merged.valueMax) delete merged.valueMax;
      if (!merged.requiredValue) delete merged.requiredValue;
      return merged;
    });
    patchMeta({ resultDescription: next });
  }

  function removeResultDescription(index: number) {
    patchMeta({ resultDescription: resultDescriptions.filter((_, idx) => idx !== index) });
  }

  async function handleCopyAchievementId() {
    if (!achievement.canonicalAchievementId) return;
    try {
      await navigator.clipboard.writeText(achievement.canonicalAchievementId);
      toast({
        variant: "success",
        title: "Canonical Achievement ID copied",
        description: "Share this HTTPS Achievement ID with third-party endorsers.",
      });
    } catch {
      toast({ variant: "error", title: "Unable to copy to clipboard" });
    }
  }

  async function handleAttachEndorsement() {
    if (!orgId || !workspaceId) return;
    const raw = endorsementInput.trim();
    if (!raw) return;

    let payload: Record<string, unknown> | string;
    if (COMPACT_JWS_PATTERN.test(raw)) {
      payload = raw;
    } else {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          toast({
            variant: "error",
            title: "Invalid endorsement format",
            description: "Paste a signed OB 3.0 EndorsementCredential JSON-LD object or VC-JWT.",
          });
          return;
        }
        payload = parsed as Record<string, unknown>;
      } catch {
        toast({
          variant: "error",
          title: "Invalid JSON-LD / VC-JWT",
          description: "Paste a valid JSON-LD EndorsementCredential object or compact VC-JWT.",
        });
        return;
      }
    }

    setAttaching(true);
    try {
      await attachAchievementEndorsement(
        orgId,
        workspaceId,
        achievement.id,
        { endorsement: payload },
        apiBaseUrl,
      );
      setEndorsementInput("");
      await onEndorsementsMutated();
      toast({ variant: "success", title: "Endorsement verified & attached" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Endorsement attachment failed",
        description: err instanceof ApiError ? err.message : "Unable to attach endorsement.",
      });
    } finally {
      setAttaching(false);
    }
  }

  async function handleDetachEndorsement(attachmentId: string) {
    if (!orgId || !workspaceId) return;
    setDetachingId(attachmentId);
    try {
      await detachAchievementEndorsement(
        orgId,
        workspaceId,
        achievement.id,
        attachmentId,
        apiBaseUrl,
      );
      await onEndorsementsMutated();
      toast({ variant: "success", title: "Endorsement detached" });
    } catch (err) {
      toast({
        variant: "error",
        title: "Failed to detach endorsement",
        description: err instanceof ApiError ? err.message : "Unable to detach endorsement.",
      });
    } finally {
      setDetachingId(null);
    }
  }

  return (
    <section
      data-testid="achievement-obv3-panel"
      className="rounded-2xl border border-border bg-surface p-5 space-y-4"
    >
      <button
        type="button"
        aria-expanded={expanded}
        data-testid="achievement-obv3-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <div className="flex items-center gap-2.5">
          {expanded ? (
            <ChevronDown className="h-4 w-4 text-muted" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted" aria-hidden="true" />
          )}
          <Award className="h-4 w-4 text-brand" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-fg">
              OB 3.0 Skills, Credits &amp; Endorsements
            </h2>
            <p className="text-xs text-muted">
              Configure achievementType, competency alignments, result scales, and third-party
              endorsements.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {defaultCryptosuite === "ecdsa-sd-2023" ? (
            <Badge variant="warning">ecdsa-sd-2023</Badge>
          ) : null}
          {achievementType ? <Badge variant="neutral">{achievementType}</Badge> : null}
          {attachedEndorsements.length > 0 ? (
            <Badge variant="success">
              {attachedEndorsements.length} endorsement
              {attachedEndorsements.length === 1 ? "" : "s"}
            </Badge>
          ) : null}
        </div>
      </button>

      {expanded && (
        <div className="space-y-6 border-t border-border pt-4">
          {/* Opt-in W3C ecdsa-sd-2023 Selective Disclosure */}
          <div className="rounded-xl border border-border bg-bg p-4 space-y-3">
            <label className="flex items-start gap-2.5 text-sm cursor-pointer">
              <input
                type="checkbox"
                data-testid="achievement-selective-disclosure-toggle"
                disabled={!canManage}
                checked={defaultCryptosuite === "ecdsa-sd-2023"}
                onChange={(e) =>
                  onDefaultCryptosuiteChange(e.target.checked ? "ecdsa-sd-2023" : "eddsa-rdfc-2022")
                }
                className="mt-1 h-4 w-4 rounded border-border accent-brand"
              />
              <span>
                <span className="font-semibold text-fg">
                  Selective Disclosure (W3C <code>ecdsa-sd-2023</code>)
                </span>
                <span className="block text-xs text-muted">
                  Opt in to P-256 selective disclosure so learners can derive redacted copies in
                  their Backpack. Default remains <code>eddsa-rdfc-2022</code> (Ed25519).
                </span>
              </span>
            </label>

            {defaultCryptosuite === "ecdsa-sd-2023" && (
              <div className="space-y-1.5 pt-1">
                <label
                  htmlFor="achievement-mandatory-pointers"
                  className="block text-xs font-medium text-fg"
                >
                  Extra Mandatory JSON Pointers (optional, one RFC 6901 pointer per line)
                </label>
                <textarea
                  id="achievement-mandatory-pointers"
                  data-testid="achievement-mandatory-pointers-input"
                  rows={3}
                  disabled={!canManage}
                  value={defaultMandatoryPointersText}
                  onChange={(e) => onDefaultMandatoryPointersTextChange(e.target.value)}
                  placeholder="/credentialSubject/achievement/description"
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-xs text-fg focus:border-brand focus:outline-none"
                />
                <p className="text-[11px] text-muted">
                  Core pointers (<code>/id</code>, <code>/type</code>, <code>/issuer</code>,{" "}
                  <code>/validFrom</code>, <code>/credentialStatus</code>,{" "}
                  <code>/credentialSchema</code>, and achievement name/id) are always mandatory.
                </p>
              </div>
            )}
          </div>

          {/* Core Rich OB 3.0 Achievement Metadata */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select
              label="Achievement Type (OB 3.0)"
              disabled={!canManage}
              value={achievementType}
              onChange={(e) => onAchievementTypeChange(e.target.value)}
              options={ACHIEVEMENT_TYPE_OPTIONS}
            />
            <Input
              label="Credits Available"
              type="number"
              min={0}
              max={10000}
              step="0.5"
              disabled={!canManage}
              value={
                metadata.creditsAvailable !== undefined ? String(metadata.creditsAvailable) : ""
              }
              onChange={(e) => {
                const raw = e.target.value.trim();
                patchMeta({ creditsAvailable: raw === "" ? undefined : Number(raw) });
              }}
              placeholder="e.g. 3.0"
            />
            <Input
              label="Criteria URL (https://)"
              type="url"
              disabled={!canManage}
              value={metadata.criteriaUrl ?? ""}
              onChange={(e) => patchMeta({ criteriaUrl: e.target.value.trim() || undefined })}
              placeholder="https://example.org/criteria/cloud-architect"
            />
            <Input
              label="External Achievement ID (optional https:// override)"
              type="url"
              disabled={!canManage}
              value={metadata.externalAchievementId ?? ""}
              onChange={(e) =>
                patchMeta({ externalAchievementId: e.target.value.trim() || undefined })
              }
              placeholder="https://registry.example.org/achievements/42"
            />
            <Input
              label="Human Code"
              disabled={!canManage}
              value={metadata.humanCode ?? ""}
              onChange={(e) => patchMeta({ humanCode: e.target.value || undefined })}
              placeholder="e.g. CS-401"
            />
            <Input
              label="Field of Study"
              disabled={!canManage}
              value={metadata.fieldOfStudy ?? ""}
              onChange={(e) => patchMeta({ fieldOfStudy: e.target.value || undefined })}
              placeholder="e.g. Computer Science"
            />
            <Input
              label="Specialization"
              disabled={!canManage}
              value={metadata.specialization ?? ""}
              onChange={(e) => patchMeta({ specialization: e.target.value || undefined })}
              placeholder="e.g. Distributed Systems"
            />
            <div className="grid grid-cols-2 gap-2">
              <Input
                label="Version"
                disabled={!canManage}
                value={metadata.version ?? ""}
                onChange={(e) => patchMeta({ version: e.target.value || undefined })}
                placeholder="2026.1"
              />
              <Input
                label="Language (BCP-47)"
                disabled={!canManage}
                value={metadata.inLanguage ?? ""}
                onChange={(e) => patchMeta({ inLanguage: e.target.value.trim() || undefined })}
                placeholder="en-US"
              />
            </div>
          </div>

          {/* Tag Chips */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold uppercase tracking-wider text-muted">
              Skill Tags ({tags.length}/25)
            </label>
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag, idx) => (
                  <span
                    key={`${tag}-${idx}`}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-bg px-2.5 py-1 text-xs text-fg"
                  >
                    #{tag}
                    {canManage && (
                      <button
                        type="button"
                        aria-label={`Remove tag ${tag}`}
                        onClick={() => removeTag(idx)}
                        className="text-muted hover:text-danger"
                      >
                        ×
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}
            {canManage && (
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Input
                    label="Add tag"
                    value={tagDraft}
                    onChange={(e) => setTagDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addTag();
                      }
                    }}
                    placeholder="e.g. kubernetes"
                  />
                </div>
                <Button type="button" variant="secondary" size="sm" onClick={addTag}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Add
                </Button>
              </div>
            )}
          </div>

          {/* Competency Alignments */}
          <div className="space-y-2 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Competency Alignments ({alignments.length}/25)
              </h3>
              {canManage && (
                <Button type="button" variant="secondary" size="sm" onClick={addAlignment}>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add Alignment
                </Button>
              )}
            </div>
            {alignments.map((item, idx) => (
              <div
                key={`alignment-${idx}`}
                className="rounded-xl border border-border bg-bg p-3 space-y-2"
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Input
                    label="Target Name"
                    disabled={!canManage}
                    value={item.targetName}
                    onChange={(e) => updateAlignment(idx, { targetName: e.target.value })}
                    placeholder="Cloud Security Architecture"
                  />
                  <Input
                    label="Target URL (https://)"
                    type="url"
                    disabled={!canManage}
                    value={item.targetUrl}
                    onChange={(e) => updateAlignment(idx, { targetUrl: e.target.value.trim() })}
                    placeholder="https://credentialengine.org/competencies/..."
                  />
                  <Input
                    label="Framework (optional)"
                    disabled={!canManage}
                    value={item.targetFramework ?? ""}
                    onChange={(e) =>
                      updateAlignment(idx, { targetFramework: e.target.value || undefined })
                    }
                    placeholder="NICE Framework"
                  />
                  <Input
                    label="Code (optional)"
                    disabled={!canManage}
                    value={item.targetCode ?? ""}
                    onChange={(e) =>
                      updateAlignment(idx, { targetCode: e.target.value || undefined })
                    }
                    placeholder="SP-ARC-001"
                  />
                  <Select
                    label="Target Type (optional)"
                    disabled={!canManage}
                    value={item.targetType ?? ""}
                    onChange={(e) =>
                      updateAlignment(idx, { targetType: e.target.value || undefined })
                    }
                    options={ALIGNMENT_TARGET_TYPE_OPTIONS}
                  />
                </div>
                {canManage && (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => removeAlignment(idx)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                      Remove
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Result Descriptions */}
          <div className="space-y-2 border-t border-border pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                Result Descriptions ({resultDescriptions.length}/25)
              </h3>
              {canManage && (
                <Button type="button" variant="secondary" size="sm" onClick={addResultDescription}>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add Result Scale
                </Button>
              )}
            </div>
            {resultDescriptions.map((item, idx) => (
              <div
                key={`result-desc-${idx}`}
                className="rounded-xl border border-border bg-bg p-3 space-y-2"
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Input
                    label="Scale Name"
                    disabled={!canManage}
                    value={item.name}
                    onChange={(e) => updateResultDescription(idx, { name: e.target.value })}
                    placeholder="Final Exam Score"
                  />
                  <Select
                    label="Result Type"
                    disabled={!canManage}
                    value={item.resultType}
                    onChange={(e) => updateResultDescription(idx, { resultType: e.target.value })}
                    options={RESULT_TYPE_OPTIONS}
                  />
                  <Input
                    label="Min Value (optional)"
                    disabled={!canManage}
                    value={item.valueMin ?? ""}
                    onChange={(e) =>
                      updateResultDescription(idx, { valueMin: e.target.value || undefined })
                    }
                    placeholder="0"
                  />
                  <Input
                    label="Max Value (optional)"
                    disabled={!canManage}
                    value={item.valueMax ?? ""}
                    onChange={(e) =>
                      updateResultDescription(idx, { valueMax: e.target.value || undefined })
                    }
                    placeholder="100"
                  />
                </div>
                {canManage && (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => removeResultDescription(idx)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                      Remove
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Attached Achievement Endorsements */}
          <div className="space-y-3 border-t border-border pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-brand" aria-hidden="true" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">
                  Attached Achievement Endorsements ({attachedEndorsements.length}/5)
                </h3>
              </div>
            </div>

            <div className="rounded-xl border border-border bg-bg p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted">Canonical Achievement ID</span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={handleCopyAchievementId}
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy ID
                </Button>
              </div>
              <p
                data-testid="achievement-canonical-achievement-id"
                className="break-all font-mono text-xs text-fg"
              >
                {achievement.canonicalAchievementId}
              </p>
              <p className="text-[11px] text-muted">
                Third-party endorsers must set <code>credentialSubject.id</code> to this exact URL
                before attaching.
              </p>
            </div>

            {attachedEndorsements.length > 0 && (
              <ul className="space-y-2">
                {attachedEndorsements.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-start justify-between gap-3 rounded-xl border border-border bg-bg p-3 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-fg">
                          {item.endorserName ?? item.endorserDid}
                        </span>
                        <Badge variant="neutral">{item.format}</Badge>
                      </div>
                      {item.endorsementComment && (
                        <p className="text-fg">&ldquo;{item.endorsementComment}&rdquo;</p>
                      )}
                      <p className="break-all font-mono text-[11px] text-muted">
                        {item.endorserDid}
                      </p>
                    </div>
                    {canManage && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        loading={detachingId === item.id}
                        aria-label="Detach endorsement"
                        onClick={() => handleDetachEndorsement(item.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {canManage && attachedEndorsements.length < 5 && (
              <div className="space-y-2">
                <label
                  htmlFor="achievement-attach-endorsement-textarea"
                  className="block text-xs font-medium text-fg"
                >
                  Paste signed EndorsementCredential (VC 2.0 JSON-LD or VC-JWT)
                </label>
                <textarea
                  id="achievement-attach-endorsement-textarea"
                  rows={4}
                  value={endorsementInput}
                  onChange={(e) => setEndorsementInput(e.target.value)}
                  placeholder='{"@context":["https://www.w3.org/ns/credentials/v2",...],"type":["VerifiableCredential","EndorsementCredential"],...}'
                  className="w-full rounded-xl border border-border bg-bg p-2.5 font-mono text-xs text-fg focus:border-brand focus:outline-none"
                />
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    loading={attaching}
                    disabled={endorsementInput.trim().length === 0}
                    onClick={handleAttachEndorsement}
                  >
                    Verify &amp; Attach Endorsement
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
