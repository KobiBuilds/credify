import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parse as parseCsv } from "csv-parse/sync";
import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";
import type { MigrationParseResult, NormalizedMigrationAssertion } from "../types.js";

const MAX_ZIP_COMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB compressed ZIP cap (SEC-L8)
const MAX_ZIP_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MB streaming ZIP-bomb guard (F015 §5 / SEC-L8)
const MAX_ZIP_ENTRIES = 10_000;
const ZIP_STREAM_CHUNK_BYTES = 16 * 1024;
const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface RosterEntry {
  email: string;
  name?: string;
}

interface RawBadgeClass {
  id?: string;
  name?: string;
  description?: string;
  criteria?: string | { narrative?: string; id?: string };
  image?: string | { id?: string };
}

interface RawBadgrAssertion {
  id?: string;
  uid?: string;
  entityId?: string;
  type?: string | string[];
  badge?: string | RawBadgeClass;
  badgeclass?: string;
  badgeName?: string;
  badgeDescription?: string;
  recipient?:
    | string
    | {
        identity?: string;
        hashed?: boolean;
        salt?: string;
        plaintextIdentity?: string;
        name?: string;
      };
  recipientName?: string;
  recipientEmail?: string;
  issuedOn?: string;
  issuedAt?: string;
  expires?: string;
  expiresAt?: string;
  revoked?: boolean | string;
  revocationReason?: string;
  revokedAt?: string;
  evidence?: Array<string | { id?: string; name?: string; narrative?: string }>;
  openBadgeId?: string;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function loadRosterEntries(rosterPath?: string): RosterEntry[] {
  if (!rosterPath) return [];
  const raw = readFileSync(rosterPath, "utf8");
  const rows = parseCsv(raw, {
    columns: true,
    skip_empty_lines: true,
    bom: true,
    trim: true,
  }) as Array<Record<string, string>>;

  const entries: RosterEntry[] = [];
  for (const row of rows) {
    const email =
      row.email ??
      row.Email ??
      row.recipient_email ??
      row.recipientEmail ??
      row["Recipient Email"] ??
      row["E-Mail"] ??
      "";
    const name =
      row.name ??
      row.Name ??
      row.recipient_name ??
      row.recipientName ??
      row["Recipient Name"] ??
      row["Full Name"] ??
      undefined;
    if (email && SIMPLE_EMAIL_REGEX.test(email.trim())) {
      entries.push({ email: email.trim(), name: name?.trim() || undefined });
    }
  }
  return entries;
}

function resolveHashedRecipient(
  identityHash: string,
  salt: string | undefined,
  roster: RosterEntry[],
): RosterEntry | null {
  const lowerHash = identityHash.trim().toLowerCase();
  const expectedHex = lowerHash.startsWith("sha256$") ? lowerHash.slice("sha256$".length) : null;
  if (!expectedHex) return null;

  const saltStr = salt ?? "";
  for (const entry of roster) {
    // Check both lowercase and case-preserved email + salt per F015 §4.2
    const lowerCandidate = sha256Hex(`${entry.email.trim().toLowerCase()}${saltStr}`);
    if (lowerCandidate === expectedHex) {
      return entry;
    }
    const rawCandidate = sha256Hex(`${entry.email.trim()}${saltStr}`);
    if (rawCandidate === expectedHex) {
      return entry;
    }
  }
  return null;
}

function extractBadgeClassInfo(
  badge: string | RawBadgeClass | undefined,
  badgeClassMap: Map<string, RawBadgeClass>,
): RawBadgeClass | null {
  if (!badge) return null;
  if (typeof badge === "object") {
    return badge;
  }
  return badgeClassMap.get(badge) ?? null;
}

function indexBadgeClass(obj: RawBadgeClass, map: Map<string, RawBadgeClass>): void {
  if (obj.id) {
    map.set(obj.id, obj);
  }
}

function isBadgeClassObject(val: unknown): val is RawBadgeClass {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const t = (val as { type?: string | string[] }).type;
  if (t === "BadgeClass") return true;
  if (Array.isArray(t) && t.includes("BadgeClass")) return true;
  return false;
}

function isAssertionObject(val: unknown): val is RawBadgrAssertion {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const obj = val as Record<string, unknown>;
  const t = obj.type;
  if (t === "Assertion") return true;
  if (Array.isArray(t) && t.includes("Assertion")) return true;
  return Boolean(obj.recipient && (obj.badge || obj.badgeclass || obj.issuedOn));
}

function collectJsonRecords(
  parsed: unknown,
  badgeClasses: Map<string, RawBadgeClass>,
  assertions: RawBadgrAssertion[],
): void {
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      collectJsonRecords(item, badgeClasses, assertions);
    }
    return;
  }
  if (!parsed || typeof parsed !== "object") return;
  const obj = parsed as Record<string, unknown>;

  if (Array.isArray(obj.badgeClasses)) {
    for (const bc of obj.badgeClasses) {
      if (bc && typeof bc === "object") indexBadgeClass(bc as RawBadgeClass, badgeClasses);
    }
  }
  if (Array.isArray(obj.assertions)) {
    for (const a of obj.assertions) {
      if (a && typeof a === "object") assertions.push(a as RawBadgrAssertion);
    }
    return;
  }
  if (Array.isArray(obj.result)) {
    collectJsonRecords(obj.result, badgeClasses, assertions);
    return;
  }
  if (isBadgeClassObject(obj)) {
    indexBadgeClass(obj, badgeClasses);
    return;
  }
  if (isAssertionObject(obj)) {
    assertions.push(obj);
  }
}

export interface ZipExtractLimits {
  maxCompressedBytes?: number;
  maxUncompressedBytes?: number;
  maxEntries?: number;
}

export function extractZipSafely(
  zipBuffer: Buffer,
  limits: ZipExtractLimits = {},
): Array<{ name: string; content: string }> {
  const maxCompressedBytes = limits.maxCompressedBytes ?? MAX_ZIP_COMPRESSED_BYTES;
  const maxUncompressedBytes = limits.maxUncompressedBytes ?? MAX_ZIP_UNCOMPRESSED_BYTES;
  const maxEntries = limits.maxEntries ?? MAX_ZIP_ENTRIES;

  if (zipBuffer.byteLength > maxCompressedBytes) {
    throw new Error(`ZIP archive exceeds maximum compressed size of ${maxCompressedBytes} bytes.`);
  }

  let entryCount = 0;
  let totalBytes = 0;
  let fatalError: Error | null = null;
  const files: Array<{ name: string; content: string }> = [];

  const unzipper = new Unzip((file) => {
    if (fatalError) {
      file.terminate();
      return;
    }

    entryCount += 1;
    if (entryCount > maxEntries) {
      fatalError = new Error(`ZIP archive exceeds maximum entry count of ${maxEntries}.`);
      file.terminate();
      return;
    }

    const normalized = file.name.replace(/\\/g, "/");
    if (normalized.startsWith("/") || normalized.split("/").some((segment) => segment === "..")) {
      fatalError = new Error(`Unsafe ZIP entry path traversal rejected: "${file.name}"`);
      file.terminate();
      return;
    }

    if (typeof file.originalSize === "number" && file.originalSize > maxUncompressedBytes) {
      fatalError = new Error(
        `ZIP archive exceeds maximum uncompressed size of ${maxUncompressedBytes} bytes.`,
      );
      file.terminate();
      return;
    }

    const wantsEntry = normalized.endsWith(".json") || normalized.endsWith(".csv");
    if (!wantsEntry) {
      return;
    }

    const chunks: Buffer[] = [];
    file.ondata = (err, chunk, final) => {
      if (fatalError) {
        file.terminate();
        return;
      }
      if (err) {
        fatalError = err instanceof Error ? err : new Error(String(err));
        file.terminate();
        return;
      }
      totalBytes += chunk.byteLength;
      if (totalBytes > maxUncompressedBytes) {
        fatalError = new Error(
          `ZIP archive exceeds maximum uncompressed size of ${maxUncompressedBytes} bytes.`,
        );
        file.terminate();
        return;
      }
      chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      if (final) {
        files.push({ name: normalized, content: Buffer.concat(chunks).toString("utf8") });
      }
    };
    file.start();
  });

  unzipper.register(UnzipInflate);
  unzipper.register(UnzipPassThrough);

  const bytes = new Uint8Array(zipBuffer.buffer, zipBuffer.byteOffset, zipBuffer.byteLength);
  for (let offset = 0; offset < bytes.byteLength; offset += ZIP_STREAM_CHUNK_BYTES) {
    const end = Math.min(offset + ZIP_STREAM_CHUNK_BYTES, bytes.byteLength);
    const isFinal = end >= bytes.byteLength;
    unzipper.push(bytes.subarray(offset, end), isFinal);
    if (fatalError) {
      throw fatalError;
    }
  }
  if (bytes.byteLength === 0) {
    unzipper.push(bytes, true);
  }
  if (fatalError) {
    throw fatalError;
  }

  return files;
}

function parseBadgrCsv(rawCsv: string): RawBadgrAssertion[] {
  const rows = parseCsv(rawCsv, {
    columns: true,
    skip_empty_lines: true,
    bom: true,
    trim: true,
  }) as Array<Record<string, string>>;

  return rows.map((row, idx) => ({
    id: row.assertion_id || row.openBadgeId || row.id || row.entityId || `csv-row-${idx + 1}`,
    recipientName: row.recipient_name || row.recipientName || row["Recipient Name"] || "",
    recipientEmail:
      row.recipient_email || row.recipientEmail || row.recipient || row["Recipient Email"] || "",
    badgeName: row.badge_name || row.badgeName || row["Badge Name"] || row.achievementName || "",
    badgeDescription:
      row.badge_description ||
      row.badgeDescription ||
      row["Badge Description"] ||
      row.achievementDescription ||
      "",
    issuedOn: row.issued_on || row.issuedOn || row.issuedAt || row["Issued On"] || "",
    expires: row.expires || row.expiresAt || row["Expires"] || undefined,
    revoked: row.revoked || row.Revoked || undefined,
    revokedAt: row.revoked_at || row.revokedAt || undefined,
    revocationReason: row.revocation_reason || row.revocationReason || undefined,
    openBadgeId: row.openBadgeId || row.public_url || row.assertion_url || undefined,
  }));
}

export function parseBadgrExport(options: {
  inputPath: string;
  badgeClassesPath?: string;
  rosterPath?: string;
}): MigrationParseResult {
  const roster = loadRosterEntries(options.rosterPath);
  const badgeClasses = new Map<string, RawBadgeClass>();
  const rawAssertions: RawBadgrAssertion[] = [];

  if (options.badgeClassesPath) {
    const parsed = JSON.parse(readFileSync(options.badgeClassesPath, "utf8")) as unknown;
    collectJsonRecords(parsed, badgeClasses, rawAssertions);
  }

  const stat = statSync(options.inputPath);
  if (stat.isDirectory()) {
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith(".json")) {
          const parsed = JSON.parse(readFileSync(full, "utf8")) as unknown;
          collectJsonRecords(parsed, badgeClasses, rawAssertions);
        } else if (entry.name.endsWith(".csv")) {
          rawAssertions.push(...parseBadgrCsv(readFileSync(full, "utf8")));
        }
      }
    };
    walk(options.inputPath);
  } else if (options.inputPath.toLowerCase().endsWith(".zip")) {
    if (stat.size > MAX_ZIP_COMPRESSED_BYTES) {
      throw new Error(
        `ZIP archive exceeds maximum compressed size of ${MAX_ZIP_COMPRESSED_BYTES} bytes.`,
      );
    }
    const files = extractZipSafely(readFileSync(options.inputPath));
    for (const file of files) {
      if (file.name.endsWith(".json")) {
        const parsed = JSON.parse(file.content) as unknown;
        collectJsonRecords(parsed, badgeClasses, rawAssertions);
      } else if (file.name.endsWith(".csv")) {
        rawAssertions.push(...parseBadgrCsv(file.content));
      }
    }
  } else if (options.inputPath.toLowerCase().endsWith(".csv")) {
    rawAssertions.push(...parseBadgrCsv(readFileSync(options.inputPath, "utf8")));
  } else {
    const parsed = JSON.parse(readFileSync(options.inputPath, "utf8")) as unknown;
    collectJsonRecords(parsed, badgeClasses, rawAssertions);
  }

  const assertions: NormalizedMigrationAssertion[] = [];
  const unresolvedHashedRecipients: Array<{ externalId: string; identityHash: string }> = [];
  const invalidRows: Array<{ sourceRef: string; reason: string }> = [];

  for (let i = 0; i < rawAssertions.length; i += 1) {
    const raw = rawAssertions[i]!;
    const rawId = (raw.id || raw.entityId || raw.uid || `badgr-${i + 1}`).trim();
    const externalId = rawId.startsWith("badgr:") ? rawId : `badgr:${rawId}`;

    let email = raw.recipientEmail?.trim() ?? "";
    let name = raw.recipientName?.trim() ?? "";

    if (!email && raw.recipient) {
      if (typeof raw.recipient === "string") {
        if (raw.recipient.toLowerCase().startsWith("sha256$")) {
          const matched = resolveHashedRecipient(raw.recipient, undefined, roster);
          if (!matched) {
            unresolvedHashedRecipients.push({ externalId, identityHash: raw.recipient });
            continue;
          }
          email = matched.email;
          name = name || matched.name || email.split("@")[0] || "Credential Recipient";
        } else {
          email = raw.recipient.trim();
        }
      } else {
        if (raw.recipient.name) name = name || raw.recipient.name.trim();
        if (
          raw.recipient.plaintextIdentity &&
          SIMPLE_EMAIL_REGEX.test(raw.recipient.plaintextIdentity.trim())
        ) {
          email = raw.recipient.plaintextIdentity.trim();
        } else if (raw.recipient.identity) {
          const ident = raw.recipient.identity.trim();
          if (raw.recipient.hashed || ident.toLowerCase().startsWith("sha256$")) {
            const matched = resolveHashedRecipient(ident, raw.recipient.salt, roster);
            if (!matched) {
              unresolvedHashedRecipients.push({ externalId, identityHash: ident });
              continue;
            }
            email = matched.email;
            name = name || matched.name || email.split("@")[0] || "Credential Recipient";
          } else {
            email = ident;
          }
        }
      }
    }

    if (!email || !SIMPLE_EMAIL_REGEX.test(email)) {
      invalidRows.push({
        sourceRef: externalId,
        reason: `Invalid or missing recipient email ("${email}").`,
      });
      continue;
    }

    if (!name) {
      const rosterMatch = roster.find((r) => r.email.toLowerCase() === email.toLowerCase());
      name = rosterMatch?.name || email.split("@")[0] || "Credential Recipient";
    }

    const bc = extractBadgeClassInfo(raw.badge ?? raw.badgeclass, badgeClasses);
    const achievementName = (raw.badgeName || bc?.name || "").trim();
    const achievementDescription = (
      raw.badgeDescription ||
      bc?.description ||
      achievementName
    ).trim();
    if (!achievementName || !achievementDescription) {
      invalidRows.push({
        sourceRef: externalId,
        reason: "Missing badge class name or description.",
      });
      continue;
    }

    const issuedRaw = (raw.issuedOn || raw.issuedAt || "").trim();
    const issuedDate = issuedRaw ? new Date(issuedRaw) : new Date();
    const maxFutureMs = Date.now() + 5 * 60 * 1000;
    if (Number.isNaN(issuedDate.getTime()) || issuedDate.getTime() > maxFutureMs) {
      invalidRows.push({ sourceRef: externalId, reason: `Invalid issuedOn date "${issuedRaw}".` });
      continue;
    }

    let expiresAt: string | undefined;
    const expiresRaw = (raw.expires || raw.expiresAt || "").trim();
    if (expiresRaw) {
      const parsedExp = new Date(expiresRaw);
      if (Number.isNaN(parsedExp.getTime()) || parsedExp.getTime() <= issuedDate.getTime()) {
        invalidRows.push({
          sourceRef: externalId,
          reason: `Invalid expires date "${expiresRaw}".`,
        });
        continue;
      }
      expiresAt = parsedExp.toISOString();
    }

    const isRevoked =
      raw.revoked === true ||
      (typeof raw.revoked === "string" && raw.revoked.toLowerCase() === "true");
    let revokedAt: string | undefined;
    let revocationReason: string | undefined;
    if (isRevoked) {
      const parsedRev = raw.revokedAt
        ? new Date(raw.revokedAt)
        : new Date(Math.max(issuedDate.getTime(), Date.now()));
      if (Number.isNaN(parsedRev.getTime()) || parsedRev.getTime() < issuedDate.getTime()) {
        invalidRows.push({
          sourceRef: externalId,
          reason: `Invalid revokedAt "${String(raw.revokedAt)}".`,
        });
        continue;
      }
      revokedAt = parsedRev.toISOString();
      revocationReason = (raw.revocationReason || "Revoked in Badgr prior to migration").trim();
    }

    const criteriaNarrative =
      typeof bc?.criteria === "string"
        ? bc.criteria.trim()
        : bc?.criteria?.narrative?.trim() || undefined;
    const imageUrl =
      typeof bc?.image === "string" ? bc.image.trim() : bc?.image?.id?.trim() || undefined;
    const safeImageUrl = imageUrl && /^https?:\/\//i.test(imageUrl) ? imageUrl : undefined;

    const evidence = Array.isArray(raw.evidence)
      ? raw.evidence
          .map((ev) =>
            typeof ev === "string"
              ? { id: ev }
              : {
                  ...(ev.id ? { id: ev.id } : {}),
                  ...(ev.name ? { name: ev.name } : {}),
                  ...(ev.narrative ? { narrative: ev.narrative } : {}),
                },
          )
          .filter((ev) => Object.keys(ev).length > 0)
      : undefined;

    const legacyUrlOrPath =
      (raw.openBadgeId && /^https?:\/\//i.test(raw.openBadgeId) ? raw.openBadgeId : null) ??
      (/^https?:\/\//i.test(rawId) ? rawId : `/public/assertions/${encodeURIComponent(rawId)}`);

    assertions.push({
      externalId,
      recipientName: name,
      recipientEmail: email,
      achievementName,
      achievementDescription,
      ...(criteriaNarrative ? { achievementCriteriaNarrative: criteriaNarrative } : {}),
      ...(safeImageUrl ? { achievementImageUrl: safeImageUrl } : {}),
      issuedAt: issuedDate.toISOString(),
      ...(expiresAt ? { expiresAt } : {}),
      ...(revokedAt ? { revokedAt, revocationReason } : {}),
      legacyUrlOrPath,
      ...(evidence && evidence.length > 0 ? { evidence } : {}),
    });
  }

  return {
    source: "badgr",
    assertions,
    unresolvedHashedRecipients,
    invalidRows,
  };
}
