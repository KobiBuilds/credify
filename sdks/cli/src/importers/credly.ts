import { readFileSync } from "node:fs";
import { parse as parseCsv } from "csv-parse/sync";
import type { MigrationParseResult, NormalizedMigrationAssertion } from "../types.js";

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface CredlyTemplateMeta {
  id: string;
  name?: string;
  description?: string;
  imageUrl?: string;
}

function loadCredlyTemplates(templatesPath?: string): Map<string, CredlyTemplateMeta> {
  const map = new Map<string, CredlyTemplateMeta>();
  if (!templatesPath) return map;

  const raw = readFileSync(templatesPath, "utf8");
  if (templatesPath.toLowerCase().endsWith(".json")) {
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { data?: unknown[] }).data)
        ? (parsed as { data: unknown[] }).data
        : [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const id = String(obj.id ?? obj.badge_template_id ?? "").trim();
      if (!id) continue;
      map.set(id, {
        id,
        name: typeof obj.name === "string" ? obj.name : undefined,
        description: typeof obj.description === "string" ? obj.description : undefined,
        imageUrl: typeof obj.image_url === "string" ? obj.image_url : undefined,
      });
    }
    return map;
  }

  const rows = parseCsv(raw, {
    columns: true,
    skip_empty_lines: true,
    bom: true,
    trim: true,
  }) as Array<Record<string, string>>;
  for (const row of rows) {
    const id = (row.id || row.badge_template_id || row["Badge Template ID"] || "").trim();
    if (!id) continue;
    map.set(id, {
      id,
      name: row.name || row["Badge Name"] || undefined,
      description: row.description || row["Description"] || undefined,
      imageUrl: row.image_url || row["Image URL"] || undefined,
    });
  }
  return map;
}

export function parseCredlyCsv(options: {
  inputPath: string;
  templatesPath?: string;
}): MigrationParseResult {
  const templates = loadCredlyTemplates(options.templatesPath);
  const raw = readFileSync(options.inputPath, "utf8");
  const rows = parseCsv(raw, {
    columns: true,
    skip_empty_lines: true,
    bom: true,
    trim: true,
  }) as Array<Record<string, string>>;

  const assertions: NormalizedMigrationAssertion[] = [];
  const invalidRows: Array<{ sourceRef: string; reason: string }> = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const rawId = (row.badge_id || row["Badge ID"] || row.id || `credly-row-${i + 1}`).trim();
    const externalId = rawId.startsWith("credly:") ? rawId : `credly:${rawId}`;

    const recipientEmail = (
      row.recipient_email ||
      row.earner_email ||
      row["Earner Email"] ||
      row["Recipient Email"] ||
      row.email ||
      ""
    ).trim();
    if (!recipientEmail || !SIMPLE_EMAIL_REGEX.test(recipientEmail)) {
      invalidRows.push({
        sourceRef: externalId,
        reason: `Invalid recipient email "${recipientEmail}".`,
      });
      continue;
    }

    const firstName = (row.issued_to_first_name || row["First Name"] || "").trim();
    const lastName = (row.issued_to_last_name || row["Last Name"] || "").trim();
    const recipientName = (
      row.issued_to ||
      row.earner_name ||
      row["Earner Name"] ||
      row.recipient_name ||
      `${firstName} ${lastName}`.trim() ||
      recipientEmail.split("@")[0] ||
      "Recipient"
    ).trim();

    const tplId = (row.badge_template_id || row["Badge Template ID"] || "").trim();
    const tpl = tplId ? templates.get(tplId) : undefined;
    const achievementName = (
      row.badge_template_name ||
      row["Badge Name"] ||
      tpl?.name ||
      "Digital Badge"
    ).trim();
    const achievementDescription = (
      row.badge_description ||
      row["Badge Description"] ||
      tpl?.description ||
      achievementName
    ).trim();

    const issuedRaw = (row.issued_at || row["Issued At"] || row.issuedAt || "").trim();
    const issuedDate = issuedRaw ? new Date(issuedRaw) : new Date();
    const maxFutureMs = Date.now() + 5 * 60 * 1000;
    if (Number.isNaN(issuedDate.getTime()) || issuedDate.getTime() > maxFutureMs) {
      invalidRows.push({ sourceRef: externalId, reason: `Invalid issued_at "${issuedRaw}".` });
      continue;
    }

    let expiresAt: string | undefined;
    const expRaw = (row.expires_at || row["Expires At"] || "").trim();
    if (expRaw) {
      const expDate = new Date(expRaw);
      if (Number.isNaN(expDate.getTime()) || expDate.getTime() <= issuedDate.getTime()) {
        invalidRows.push({ sourceRef: externalId, reason: `Invalid expires_at "${expRaw}".` });
        continue;
      }
      expiresAt = expDate.toISOString();
    }

    const state = (row.state || row.status || row["State"] || "accepted").trim().toLowerCase();
    let revokedAt: string | undefined;
    let revocationReason: string | undefined;
    if (state === "revoked") {
      const revRaw = (row.revoked_at || "").trim();
      const revDate = revRaw
        ? new Date(revRaw)
        : new Date(Math.max(issuedDate.getTime(), Date.now()));
      if (Number.isNaN(revDate.getTime()) || revDate.getTime() < issuedDate.getTime()) {
        invalidRows.push({ sourceRef: externalId, reason: `Invalid revoked_at "${revRaw}".` });
        continue;
      }
      revokedAt = revDate.toISOString();
      revocationReason = (row.revocation_reason || "Revoked in Credly prior to migration").trim();
    }

    const legacyUrlOrPath =
      (row.badge_url || row["Badge URL"] || "").trim() ||
      `/badges/${encodeURIComponent(rawId)}/public_url`;

    assertions.push({
      externalId,
      recipientName,
      recipientEmail,
      achievementName,
      achievementDescription,
      ...(tpl?.imageUrl && /^https?:\/\//i.test(tpl.imageUrl)
        ? { achievementImageUrl: tpl.imageUrl }
        : {}),
      issuedAt: issuedDate.toISOString(),
      ...(expiresAt ? { expiresAt } : {}),
      ...(revokedAt ? { revokedAt, revocationReason } : {}),
      legacyUrlOrPath,
    });
  }

  return {
    source: "credly",
    assertions,
    unresolvedHashedRecipients: [],
    invalidRows,
  };
}
