import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CredifyClient, type IssuedCredential } from "@credify/sdk";
import { parseBadgrExport } from "./importers/badgr.js";
import { fetchCertifierFromApi, parseCertifierCsv } from "./importers/certifier.js";
import { parseCredlyCsv } from "./importers/credly.js";
import { writeRedirectFiles } from "./redirects.js";
import type {
  MigrationParseResult,
  MigrationSource,
  MigrationStateFile,
  NormalizedMigrationAssertion,
  RedirectEntry,
} from "./types.js";

export interface MigrateCommandOptions {
  source: MigrationSource;
  inputPath?: string;
  badgeClassesPath?: string;
  rosterPath?: string;
  templatesPath?: string;
  fromApi?: boolean;
  certifierApiKey?: string;
  certifierBaseUrl?: string;
  apiKey?: string;
  baseUrl?: string;
  achievementId?: string;
  dryRun?: boolean;
  offlineOnly?: boolean;
  sendEmails?: boolean;
  batchSize?: number;
  stateFile?: string;
  redirectsOutDir?: string;
  legacyBaseUrl?: string;
  pollIntervalMs?: number;
  fetchFn?: typeof globalThis.fetch;
}

export interface MigrateCommandResult {
  source: MigrationSource;
  dryRun: boolean;
  totalAssertions: number;
  activeCount: number;
  revokedCount: number;
  unresolvedHashedRecipients: number;
  invalidRows: number;
  hydratedExistingCount: number;
  submittedCount: number;
  failedCount: number;
  batchErrors: Array<{ batchId: string; status: string; failedCount: number; errors: unknown[] }>;
  redirectCount: number;
  redirectFiles: string[];
}

function loadStateFile(stateFilePath: string, source: MigrationSource): MigrationStateFile {
  if (existsSync(stateFilePath)) {
    try {
      const parsed = JSON.parse(readFileSync(stateFilePath, "utf8")) as MigrationStateFile;
      if (
        parsed &&
        parsed.version === 1 &&
        parsed.completed &&
        typeof parsed.completed === "object"
      ) {
        return parsed;
      }
    } catch {
      // Ignore corrupt checkpoint and re-hydrate cleanly from server
    }
  }
  return {
    version: 1,
    source,
    updatedAt: new Date().toISOString(),
    completed: {},
  };
}

function saveStateFile(stateFilePath: string, state: MigrationStateFile): void {
  const isNewFile = !existsSync(stateFilePath);
  state.updatedAt = new Date().toISOString();
  mkdirSync(path.dirname(path.resolve(stateFilePath)), { recursive: true });
  // Strictly never writes API keys to disk (F015 §5 / Law #10); restrict permissions to owner-only (0600)
  writeFileSync(stateFilePath, `${JSON.stringify(state, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    chmodSync(stateFilePath, 0o600);
  } catch {
    // Best-effort permission tightening on non-POSIX filesystems
  }
  if (isNewFile) {
    console.error(
      `Created migration state file "${stateFilePath}" (mode 0600). Add it to .gitignore so credential/URL mappings are not committed to version control.`,
    );
  }
}

async function hydrateExistingExternalIds(
  client: CredifyClient,
): Promise<Map<string, { credentialId: string; portalUrl: string; status: string }>> {
  const map = new Map<string, { credentialId: string; portalUrl: string; status: string }>();
  const limit = 100;
  let cursor: string | undefined;
  for (;;) {
    const res = await client.credentials.list({
      hasExternalId: "true",
      limit,
      ...(cursor ? { cursor } : {}),
    });
    for (const item of res.data) {
      if (item.externalId) {
        map.set(item.externalId, {
          credentialId: item.id,
          portalUrl: item.portalUrl,
          status: item.status,
        });
      }
    }
    if (!res.hasMore || !res.nextCursor || res.data.length === 0) {
      break;
    }
    cursor = res.nextCursor;
  }
  return map;
}

async function listAllBatchCredentials(
  client: CredifyClient,
  batchId: string,
): Promise<IssuedCredential[]> {
  const all: IssuedCredential[] = [];
  const limit = 100;
  let cursor: string | undefined;
  for (;;) {
    const res = await client.credentials.list({
      batchId,
      limit,
      ...(cursor ? { cursor } : {}),
    });
    all.push(...res.data);
    if (!res.hasMore || !res.nextCursor || res.data.length === 0) {
      break;
    }
    cursor = res.nextCursor;
  }
  return all;
}

async function parseSourceRecords(options: MigrateCommandOptions): Promise<MigrationParseResult> {
  if (options.source === "badgr") {
    if (!options.inputPath) {
      throw new Error("--input <path> is required for --source badgr.");
    }
    return parseBadgrExport({
      inputPath: options.inputPath,
      badgeClassesPath: options.badgeClassesPath,
      rosterPath: options.rosterPath,
    });
  }

  if (options.source === "certifier") {
    if (options.fromApi) {
      const certifierApiKey = options.certifierApiKey ?? process.env.CERTIFIER_API_KEY;
      if (!certifierApiKey) {
        throw new Error("--certifier-api-key (or CERTIFIER_API_KEY) is required with --from-api.");
      }
      return fetchCertifierFromApi({
        apiKey: certifierApiKey,
        baseUrl: options.certifierBaseUrl,
        fetchFn: options.fetchFn,
      });
    }
    if (!options.inputPath) {
      throw new Error(
        "--input <credentials.csv> or --from-api is required for --source certifier.",
      );
    }
    return parseCertifierCsv(options.inputPath);
  }

  if (options.source === "credly") {
    if (!options.inputPath) {
      throw new Error("--input <credly-earners.csv> is required for --source credly.");
    }
    return parseCredlyCsv({
      inputPath: options.inputPath,
      templatesPath: options.templatesPath,
    });
  }

  throw new Error(`Unsupported migration source "${String(options.source)}".`);
}

export async function runMigrateCommand(
  options: MigrateCommandOptions,
): Promise<MigrateCommandResult> {
  const parsed = await parseSourceRecords(options);
  const activeCount = parsed.assertions.filter((a) => !a.revokedAt).length;
  const revokedCount = parsed.assertions.filter((a) => Boolean(a.revokedAt)).length;

  const batchSize = Math.min(500, Math.max(1, options.batchSize ?? 200));
  const sendRecipientEmail = options.sendEmails === true; // default FALSE (F015 §5)
  const apiKey = options.apiKey ?? process.env.CREDIFY_API_KEY;
  const baseUrl = (options.baseUrl ?? process.env.CREDIFY_BASE_URL)?.trim();

  if (options.dryRun || options.offlineOnly) {
    if (!options.offlineOnly && apiKey && parsed.assertions.length > 0) {
      if (!baseUrl) {
        throw new Error(
          "--base-url (or CREDIFY_BASE_URL) is required when running online dry-run migrations.",
        );
      }
      const client = new CredifyClient({
        apiKey,
        baseUrl,
        fetch: options.fetchFn,
      });
      const seenClasses = new Set<string>();
      for (const assertion of parsed.assertions) {
        if (seenClasses.has(assertion.achievementName)) continue;
        seenClasses.add(assertion.achievementName);
        await client.credentials.dryRun({
          ...(options.achievementId ? { achievementId: options.achievementId } : {}),
          recipientName: assertion.recipientName,
          recipientEmail: assertion.recipientEmail,
          achievementName: assertion.achievementName,
          achievementDescription: assertion.achievementDescription,
          ...(assertion.achievementCriteriaNarrative
            ? { achievementCriteriaNarrative: assertion.achievementCriteriaNarrative }
            : {}),
          ...(assertion.achievementImageUrl
            ? { achievementImageUrl: assertion.achievementImageUrl }
            : {}),
          issuedAt: assertion.issuedAt,
          ...(assertion.expiresAt ? { expiresAt: assertion.expiresAt } : {}),
          externalId: assertion.externalId,
          sendRecipientEmail: false,
        });
      }
    }

    return {
      source: options.source,
      dryRun: true,
      totalAssertions: parsed.assertions.length,
      activeCount,
      revokedCount,
      unresolvedHashedRecipients: parsed.unresolvedHashedRecipients.length,
      invalidRows: parsed.invalidRows.length,
      hydratedExistingCount: 0,
      submittedCount: 0,
      failedCount: 0,
      batchErrors: [],
      redirectCount: 0,
      redirectFiles: [],
    };
  }

  if (!apiKey) {
    throw new Error("--api-key (or CREDIFY_API_KEY) is required for live migrations.");
  }
  if (!baseUrl) {
    throw new Error(
      "--base-url (or CREDIFY_BASE_URL) is required for live migrations (for example, https://your-credify.example.com/api/v1).",
    );
  }

  const client = new CredifyClient({
    apiKey,
    baseUrl,
    fetch: options.fetchFn,
  });

  const stateFilePath = options.stateFile ?? ".credify-migration-state.json";
  const state = loadStateFile(stateFilePath, options.source);

  // 1. Stateless multi-page hydration of existing workspace externalIds (F015 §4.1 & AC-4)
  const serverExisting = await hydrateExistingExternalIds(client);
  let hydratedExistingCount = 0;

  const assertionByExternalId = new Map<string, NormalizedMigrationAssertion>();
  for (const assertion of parsed.assertions) {
    assertionByExternalId.set(assertion.externalId, assertion);
    const serverMatch = serverExisting.get(assertion.externalId);
    if (serverMatch) {
      hydratedExistingCount += 1;
      state.completed[assertion.externalId] = {
        credentialId: serverMatch.credentialId,
        portalUrl: serverMatch.portalUrl,
        status: serverMatch.status,
        legacyUrlOrPath: assertion.legacyUrlOrPath,
      };
    }
  }

  saveStateFile(stateFilePath, state);

  // 2. Submit only net-new chunks (or re-submit safely if state lacked server records)
  const pending = parsed.assertions.filter((a) => !state.completed[a.externalId]);
  let submittedCount = 0;
  let failedCount = 0;
  const batchErrors: Array<{
    batchId: string;
    status: string;
    failedCount: number;
    errors: unknown[];
  }> = [];

  for (let i = 0; i < pending.length; i += batchSize) {
    const chunk = pending.slice(i, i + batchSize);
    const enqueued = await client.credentials.issueBatch({
      ...(options.achievementId ? { achievementId: options.achievementId } : {}),
      sendRecipientEmail,
      items: chunk.map((a) => ({
        recipientName: a.recipientName,
        recipientEmail: a.recipientEmail,
        achievementName: a.achievementName,
        achievementDescription: a.achievementDescription,
        ...(a.achievementCriteriaNarrative
          ? { achievementCriteriaNarrative: a.achievementCriteriaNarrative }
          : {}),
        ...(a.achievementImageUrl ? { achievementImageUrl: a.achievementImageUrl } : {}),
        issuedAt: a.issuedAt,
        ...(a.expiresAt ? { expiresAt: a.expiresAt } : {}),
        externalId: a.externalId,
        ...(a.revokedAt ? { revokedAt: a.revokedAt, revocationReason: a.revocationReason } : {}),
        ...(a.customFields ? { customFields: a.customFields } : {}),
        ...(a.evidence ? { evidence: a.evidence } : {}),
        sendRecipientEmail: a.revokedAt ? false : sendRecipientEmail,
      })),
    });

    submittedCount += chunk.length;
    const finalBatch = await client.batches.waitForCompletion(enqueued.batchId, {
      pollIntervalMs: options.pollIntervalMs ?? 500,
      timeoutMs: 300_000,
    });
    const batchFailedCount =
      typeof finalBatch.failedCount === "number" ? finalBatch.failedCount : 0;
    const errorsList = Array.isArray(finalBatch.errors) ? finalBatch.errors : [];
    if (
      batchFailedCount > 0 ||
      finalBatch.status === "FAILED" ||
      finalBatch.status === "PARTIAL_FAILURE"
    ) {
      failedCount += batchFailedCount;
      batchErrors.push({
        batchId: enqueued.batchId,
        status: finalBatch.status,
        failedCount: batchFailedCount,
        errors: errorsList,
      });
    }
    if (finalBatch.status === "FAILED") {
      saveStateFile(stateFilePath, state);
      throw new Error(
        `Migration batch ${enqueued.batchId} failed (${batchFailedCount} failed items): ${JSON.stringify(errorsList).slice(0, 500)}`,
      );
    }

    // Multi-page lookup of credentials created in this batch (F015 §4.1)
    const batchCreds = await listAllBatchCredentials(client, enqueued.batchId);
    for (const cred of batchCreds) {
      if (!cred.externalId) continue;
      const sourceAssertion = assertionByExternalId.get(cred.externalId);
      state.completed[cred.externalId] = {
        credentialId: cred.id,
        portalUrl: cred.portalUrl,
        status: cred.status,
        legacyUrlOrPath: sourceAssertion?.legacyUrlOrPath ?? `/legacy/${cred.externalId}`,
      };
    }

    // Also resolve any chunk items that deduplicated against an earlier batch
    const missingFromBatch = chunk.filter((a) => !state.completed[a.externalId]);
    if (missingFromBatch.length > 0) {
      const refreshed = await hydrateExistingExternalIds(client);
      for (const a of missingFromBatch) {
        const hit = refreshed.get(a.externalId);
        if (hit) {
          state.completed[a.externalId] = {
            credentialId: hit.credentialId,
            portalUrl: hit.portalUrl,
            status: hit.status,
            legacyUrlOrPath: a.legacyUrlOrPath,
          };
        }
      }
    }

    saveStateFile(stateFilePath, state);
  }

  // 3. Emit deterministic 5-format redirect maps covering both ACTIVE and REVOKED records
  const redirectEntries: RedirectEntry[] = [];
  for (const assertion of parsed.assertions) {
    const done = state.completed[assertion.externalId];
    if (done) {
      redirectEntries.push({
        externalId: assertion.externalId,
        legacyUrlOrPath: assertion.legacyUrlOrPath,
        portalUrl: done.portalUrl,
        credentialId: done.credentialId,
        status: done.status,
      });
    }
  }

  let redirectFiles: string[] = [];
  if (options.redirectsOutDir) {
    const written = writeRedirectFiles(options.redirectsOutDir, redirectEntries, {
      legacyBaseUrl: options.legacyBaseUrl,
    });
    redirectFiles = written.files;
  }

  return {
    source: options.source,
    dryRun: false,
    totalAssertions: parsed.assertions.length,
    activeCount,
    revokedCount,
    unresolvedHashedRecipients: parsed.unresolvedHashedRecipients.length,
    invalidRows: parsed.invalidRows.length,
    hydratedExistingCount,
    submittedCount,
    failedCount,
    batchErrors,
    redirectCount: redirectEntries.length,
    redirectFiles,
  };
}
