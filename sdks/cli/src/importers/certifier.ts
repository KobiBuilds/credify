import { readFileSync } from "node:fs";
import { parse as parseCsv } from "csv-parse/sync";
import type { MigrationParseResult, NormalizedMigrationAssertion } from "../types.js";

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface CertifierApiCredential {
  id: string;
  publicId?: string;
  status?: string;
  recipient?: { name?: string; email?: string };
  group?: { name?: string; description?: string };
  groupId?: string;
  issueDate?: string;
  expiryDate?: string | null;
  revokedAt?: string | null;
  revocationReason?: string | null;
  publicUrl?: string;
  customAttributes?: Record<string, string | number | boolean>;
}

export function parseCertifierCsv(inputPath: string): MigrationParseResult {
  const raw = readFileSync(inputPath, "utf8");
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
    const rawId = (
      row.id ||
      row.credential_id ||
      row.public_id ||
      row["Credential ID"] ||
      `certifier-row-${i + 1}`
    ).trim();
    const externalId = rawId.startsWith("certifier:") ? rawId : `certifier:${rawId}`;

    const recipientName = (
      row.recipient_name ||
      row.recipientName ||
      row["Recipient Name"] ||
      row.name ||
      ""
    ).trim();
    const recipientEmail = (
      row.recipient_email ||
      row.recipientEmail ||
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

    const achievementName = (
      row.group_name ||
      row.achievement_name ||
      row["Group Name"] ||
      row["Credential Name"] ||
      "Certificate"
    ).trim();
    const achievementDescription = (
      row.group_description ||
      row.achievement_description ||
      row["Description"] ||
      achievementName
    ).trim();

    const issuedRaw = (row.issue_date || row.issueDate || row["Issue Date"] || "").trim();
    const issuedDate = issuedRaw ? new Date(issuedRaw) : new Date();
    const maxFutureMs = Date.now() + 5 * 60 * 1000;
    if (Number.isNaN(issuedDate.getTime()) || issuedDate.getTime() > maxFutureMs) {
      invalidRows.push({ sourceRef: externalId, reason: `Invalid issueDate "${issuedRaw}".` });
      continue;
    }

    let expiresAt: string | undefined;
    const expRaw = (row.expiry_date || row.expiryDate || row["Expiry Date"] || "").trim();
    if (expRaw) {
      const expDate = new Date(expRaw);
      if (Number.isNaN(expDate.getTime()) || expDate.getTime() <= issuedDate.getTime()) {
        invalidRows.push({ sourceRef: externalId, reason: `Invalid expiryDate "${expRaw}".` });
        continue;
      }
      expiresAt = expDate.toISOString();
    }

    const status = (row.status || row.Status || "issued").trim().toLowerCase();
    let revokedAt: string | undefined;
    let revocationReason: string | undefined;
    if (status === "revoked") {
      const revRaw = (row.revoked_at || "").trim();
      const revDate = revRaw
        ? new Date(revRaw)
        : new Date(Math.max(issuedDate.getTime(), Date.now()));
      if (Number.isNaN(revDate.getTime()) || revDate.getTime() < issuedDate.getTime()) {
        invalidRows.push({ sourceRef: externalId, reason: `Invalid revoked_at "${revRaw}".` });
        continue;
      }
      revokedAt = revDate.toISOString();
      revocationReason = (
        row.revocation_reason || "Revoked in Certifier prior to migration"
      ).trim();
    }

    const legacyUrlOrPath =
      (row.public_url || row.url || row["Public URL"] || "").trim() ||
      `/credentials/${encodeURIComponent(rawId)}`;

    assertions.push({
      externalId,
      recipientName: recipientName || recipientEmail.split("@")[0] || "Recipient",
      recipientEmail,
      achievementName,
      achievementDescription,
      issuedAt: issuedDate.toISOString(),
      ...(expiresAt ? { expiresAt } : {}),
      ...(revokedAt ? { revokedAt, revocationReason } : {}),
      legacyUrlOrPath,
    });
  }

  return {
    source: "certifier",
    assertions,
    unresolvedHashedRecipients: [],
    invalidRows,
  };
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export async function fetchCertifierFromApi(options: {
  apiKey: string;
  baseUrl?: string;
  fetchFn?: typeof globalThis.fetch;
}): Promise<MigrationParseResult> {
  const baseUrl = trimTrailingSlashes(options.baseUrl ?? "https://api.certifier.io/v1");
  const fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  const headers = {
    Authorization: `Bearer ${options.apiKey}`,
    Accept: "application/json",
    "Certifier-Version": "2022-10-26",
  };

  const assertions: NormalizedMigrationAssertion[] = [];
  const invalidRows: Array<{ sourceRef: string; reason: string }> = [];

  let cursor: string | null = null;
  for (let page = 1; page <= 1000; page += 1) {
    const query = new URLSearchParams({ limit: "100" });
    if (cursor) {
      query.set("cursor", cursor);
    } else if (page > 1) {
      query.set("page", String(page));
    }

    const res = await fetchFn(`${baseUrl}/credentials?${query.toString()}`, { headers });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Certifier API request failed (HTTP ${res.status}): ${text}`);
    }
    const body = (await res.json()) as {
      data?: CertifierApiCredential[];
      items?: CertifierApiCredential[];
      pagination?: { next?: string | null; hasMore?: boolean };
    };
    const items = body.data ?? body.items ?? [];

    for (const item of items) {
      const rawId = String(item.id || item.publicId || "").trim();
      if (!rawId) continue;
      const externalId = rawId.startsWith("certifier:") ? rawId : `certifier:${rawId}`;
      const email = (item.recipient?.email ?? "").trim();
      if (!email || !SIMPLE_EMAIL_REGEX.test(email)) {
        invalidRows.push({ sourceRef: externalId, reason: `Invalid recipient email "${email}".` });
        continue;
      }

      const issuedDate = item.issueDate ? new Date(item.issueDate) : new Date();
      const maxFutureMs = Date.now() + 5 * 60 * 1000;
      if (Number.isNaN(issuedDate.getTime()) || issuedDate.getTime() > maxFutureMs) {
        invalidRows.push({
          sourceRef: externalId,
          reason: `Invalid issueDate "${String(item.issueDate)}".`,
        });
        continue;
      }

      let expiresAt: string | undefined;
      if (item.expiryDate) {
        const expDate = new Date(item.expiryDate);
        if (!Number.isNaN(expDate.getTime()) && expDate.getTime() > issuedDate.getTime()) {
          expiresAt = expDate.toISOString();
        }
      }

      const isRevoked = (item.status ?? "").toLowerCase() === "revoked";
      let revokedAt: string | undefined;
      let revocationReason: string | undefined;
      if (isRevoked) {
        const revDate = item.revokedAt
          ? new Date(item.revokedAt)
          : new Date(Math.max(issuedDate.getTime(), Date.now()));
        if (Number.isNaN(revDate.getTime()) || revDate.getTime() < issuedDate.getTime()) {
          invalidRows.push({
            sourceRef: externalId,
            reason: `Invalid revokedAt "${String(item.revokedAt)}".`,
          });
          continue;
        }
        revokedAt = revDate.toISOString();
        revocationReason = (
          item.revocationReason || "Revoked in Certifier prior to migration"
        ).trim();
      }

      const achievementName = (item.group?.name || "Certificate").trim();
      const achievementDescription = (item.group?.description || achievementName).trim();

      assertions.push({
        externalId,
        recipientName: (item.recipient?.name || email.split("@")[0] || "Recipient").trim(),
        recipientEmail: email,
        achievementName,
        achievementDescription,
        issuedAt: issuedDate.toISOString(),
        ...(expiresAt ? { expiresAt } : {}),
        ...(revokedAt ? { revokedAt, revocationReason } : {}),
        legacyUrlOrPath:
          item.publicUrl || `/credentials/${encodeURIComponent(item.publicId || rawId)}`,
        ...(item.customAttributes ? { customFields: item.customAttributes } : {}),
      });
    }

    if (body.pagination?.next) {
      cursor = body.pagination.next;
      continue;
    }
    if (body.pagination?.hasMore && items.length > 0) {
      continue;
    }
    break;
  }

  return {
    source: "certifier",
    assertions,
    unresolvedHashedRecipients: [],
    invalidRows,
  };
}
