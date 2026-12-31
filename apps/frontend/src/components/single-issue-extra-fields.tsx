"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import {
  ALL_CREDENTIAL_VISIBILITIES,
  Badge,
  Button,
  Input,
  Select,
  type CredentialVisibility,
} from "@credify/react-shared";

export interface CustomFieldRow {
  key: string;
  value: string;
}

export interface SingleIssueExtraState {
  sendRecipientEmail: boolean;
  expiresAt: string;
  visibility: CredentialVisibility | "";
  externalId: string;
  customFields: CustomFieldRow[];
}

export const INITIAL_SINGLE_ISSUE_EXTRA_STATE: SingleIssueExtraState = {
  sendRecipientEmail: true,
  expiresAt: "",
  visibility: "",
  externalId: "",
  customFields: [],
};

export function parseSingleIssueExtraPayload(
  state: SingleIssueExtraState,
  options?: { isTest?: boolean },
):
  | {
      valid: true;
      payload: {
        sendRecipientEmail?: boolean;
        expiresAt?: string;
        visibility?: CredentialVisibility;
        externalId?: string;
        customFields?: Record<string, string>;
      };
    }
  | { valid: false; error: string } {
  let expiresAtIso: string | undefined;
  const trimmedExpires = state.expiresAt.trim();
  if (trimmedExpires) {
    const parsed = new Date(trimmedExpires.endsWith("Z") ? trimmedExpires : `${trimmedExpires}Z`);
    if (Number.isNaN(parsed.getTime())) {
      return { valid: false, error: "Enter a valid UTC expiration date and time." };
    }
    expiresAtIso = parsed.toISOString();
  }

  const customFieldsRecord: Record<string, string> = {};
  for (const row of state.customFields) {
    const k = row.key.trim();
    const v = row.value.trim();
    if (!k && !v) continue;
    if (!k) {
      return { valid: false, error: "Each custom field row with a value must have a key name." };
    }
    customFieldsRecord[k] = v;
  }

  const trimmedExternalId = state.externalId.trim();

  return {
    valid: true,
    payload: {
      ...(options?.isTest ? {} : { sendRecipientEmail: state.sendRecipientEmail }),
      ...(expiresAtIso ? { expiresAt: expiresAtIso } : {}),
      ...(state.visibility ? { visibility: state.visibility } : {}),
      ...(trimmedExternalId ? { externalId: trimmedExternalId } : {}),
      ...(Object.keys(customFieldsRecord).length > 0 ? { customFields: customFieldsRecord } : {}),
    },
  };
}

const VISIBILITY_LABELS: Record<CredentialVisibility, string> = {
  PUBLIC: "Public — anyone with link",
  UNLISTED_NOINDEX: "Unlisted — hidden from search engines",
  OWNER_OTP_ONLY: "Owner OTP Only — private verification",
};

export interface SingleIssueExtraFieldsProps {
  value: SingleIssueExtraState;
  onChange: (next: SingleIssueExtraState) => void;
  isTest?: boolean;
  /** Optional modal-specific advanced fields (e.g., Valid From, Status List Mode) placed inside Advanced Options. */
  advancedSlot?: ReactNode;
  /** Number of non-default fields currently populated inside `advancedSlot`. */
  advancedSlotCount?: number;
  /** Whenever this signal changes (e.g. modal open boolean or target ID), collapse Advanced Options back to default closed. */
  resetSignal?: boolean | number | string | null;
}

export function SingleIssueExtraFields({
  value,
  onChange,
  isTest = false,
  advancedSlot,
  advancedSlotCount = 0,
  resetSignal,
}: SingleIssueExtraFieldsProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);

  useEffect(() => {
    setAdvancedOpen(false);
  }, [resetSignal]);

  function updateField<K extends keyof SingleIssueExtraState>(
    key: K,
    nextValue: SingleIssueExtraState[K],
  ) {
    onChange({ ...value, [key]: nextValue });
  }

  const nonEmptyCustomFields = value.customFields.filter(
    (row) => row.key.trim().length > 0 || row.value.trim().length > 0,
  ).length;
  const activeAdvancedCount =
    advancedSlotCount +
    (value.visibility ? 1 : 0) +
    (value.externalId.trim() ? 1 : 0) +
    (nonEmptyCustomFields > 0 ? 1 : 0);

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <Input
        label="Expires At (UTC — optional)"
        type="datetime-local"
        data-testid="single-issue-expires-at"
        value={value.expiresAt}
        onChange={(e) => updateField("expiresAt", e.target.value)}
        hint="Leave blank to use Credential default (or no expiration). Interpreted in UTC."
      />

      <label className="flex items-center gap-2 rounded-lg border border-border bg-surface-elevated/40 px-3 py-2 text-xs text-fg cursor-pointer">
        <input
          type="checkbox"
          data-testid="single-issue-send-email"
          checked={isTest ? false : value.sendRecipientEmail}
          disabled={isTest}
          onChange={(e) => updateField("sendRecipientEmail", e.target.checked)}
          className="h-4 w-4 rounded border-border accent-brand"
        />
        <span>
          Send delivery email to recipient
          {isTest ? " (disabled in Sandbox TEST mode)" : ""}
        </span>
      </label>

      <div className="rounded-xl border border-border bg-bg/60">
        <button
          type="button"
          aria-expanded={advancedOpen}
          data-testid="issue-advanced-options-toggle"
          onClick={() => setAdvancedOpen((prev) => !prev)}
          className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-xs font-semibold text-fg hover:bg-surface-elevated/40 rounded-xl cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <span>Advanced Options</span>
            {activeAdvancedCount > 0 ? (
              <Badge variant="brand" data-testid="issue-advanced-options-count">
                {activeAdvancedCount} set
              </Badge>
            ) : (
              <span className="font-normal text-muted">
                {advancedSlot
                  ? "Scheduling, visibility, external ID & custom fields"
                  : "Visibility, external ID & custom fields"}
              </span>
            )}
          </span>
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-muted transition-transform ${
              advancedOpen ? "rotate-180" : ""
            }`}
            aria-hidden="true"
          />
        </button>

        {advancedOpen ? (
          <div className="space-y-3 border-t border-border p-3">
            {advancedSlot}

            <Select
              label="Visibility"
              data-testid="single-issue-visibility"
              value={value.visibility}
              onChange={(e) =>
                updateField("visibility", e.target.value as CredentialVisibility | "")
              }
              options={[
                { value: "", label: "Use Credential default" },
                ...ALL_CREDENTIAL_VISIBILITIES.map((vis) => ({
                  value: vis,
                  label: VISIBILITY_LABELS[vis],
                })),
              ]}
            />

            <Input
              label="External ID (optional)"
              data-testid="single-issue-external-id"
              value={value.externalId}
              onChange={(e) => updateField("externalId", e.target.value)}
              placeholder="e.g. cohort-2026-student-42"
              hint="Optional unique reference ID to prevent accidental duplicate issues."
            />

            <div className="space-y-2 border-t border-border pt-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-fg">
                  Custom Fields ({value.customFields.length})
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="add-custom-field-button"
                  onClick={() =>
                    updateField("customFields", [...value.customFields, { key: "", value: "" }])
                  }
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add Custom Field
                </Button>
              </div>
              <p className="text-[11px] text-muted">
                Bind custom template variables such as <code>{"{{custom.grade}}"}</code> or{" "}
                <code>{"{{custom.hours}}"}</code>.
              </p>
              {value.customFields.map((row, idx) => (
                <div key={idx} className="flex items-end gap-2">
                  <div className="flex-1">
                    <Input
                      label={idx === 0 ? "Key" : undefined}
                      aria-label={`Custom field key ${idx + 1}`}
                      value={row.key}
                      onChange={(e) => {
                        const next = [...value.customFields];
                        next[idx] = { ...row, key: e.target.value };
                        updateField("customFields", next);
                      }}
                      placeholder="grade"
                    />
                  </div>
                  <div className="flex-1">
                    <Input
                      label={idx === 0 ? "Value" : undefined}
                      aria-label={`Custom field value ${idx + 1}`}
                      value={row.value}
                      onChange={(e) => {
                        const next = [...value.customFields];
                        next[idx] = { ...row, value: e.target.value };
                        updateField("customFields", next);
                      }}
                      placeholder="Distinction"
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`Remove custom field ${idx + 1}`}
                    onClick={() =>
                      updateField(
                        "customFields",
                        value.customFields.filter((_, i) => i !== idx),
                      )
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
                  </Button>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
