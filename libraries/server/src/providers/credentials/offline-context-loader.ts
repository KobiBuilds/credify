import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const W3C_VC_V2_CONTEXT_URL = "https://www.w3.org/ns/credentials/v2";
export const W3C_VC_V1_CONTEXT_URL = "https://www.w3.org/2018/credentials/v1";
export const W3C_VC_STATUS_V1_CONTEXT_URL = "https://www.w3.org/ns/credentials/status/v1";
export const OBV3_CONTEXT_3_0_3_URL = "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json";
export const OBV3_CONTEXT_3_0_2_URL = "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.2.json";
export const OBV3_CONTEXT_UNVERSIONED_URL = "https://purl.imsglobal.org/spec/ob/v3p0/context.json";
export const OBV3_EXTENSIONS_CONTEXT_URL =
  "https://purl.imsglobal.org/spec/ob/v3p0/extensions.json";
export const W3C_DID_V1_CONTEXT_URL = "https://www.w3.org/ns/did/v1";
export const W3C_MULTIKEY_V1_CONTEXT_URL = "https://w3id.org/security/multikey/v1";
export const W3C_DATA_INTEGRITY_V2_CONTEXT_URL = "https://w3id.org/security/data-integrity/v2";

const CONTEXT_FILE_MAP: ReadonlyArray<readonly [string, string]> = [
  [W3C_VC_V2_CONTEXT_URL, "./obv3-contexts/w3c-credentials-v2.json"],
  [W3C_VC_V1_CONTEXT_URL, "./obv3-contexts/w3c-credentials-v1.json"],
  [W3C_VC_STATUS_V1_CONTEXT_URL, "./obv3-contexts/w3c-credentials-status-v1.json"],
  [OBV3_CONTEXT_3_0_3_URL, "./obv3-contexts/obv3-context-3.0.3.json"],
  [OBV3_CONTEXT_3_0_2_URL, "./obv3-contexts/obv3-context-3.0.2.json"],
  [OBV3_CONTEXT_UNVERSIONED_URL, "./obv3-contexts/obv3-context-unversioned.json"],
  [OBV3_EXTENSIONS_CONTEXT_URL, "./obv3-contexts/obv3-extensions.json"],
  [W3C_DID_V1_CONTEXT_URL, "./obv3-contexts/did-v1.json"],
  [W3C_MULTIKEY_V1_CONTEXT_URL, "./obv3-contexts/multikey-v1.json"],
  [W3C_DATA_INTEGRITY_V2_CONTEXT_URL, "./obv3-contexts/data-integrity-v2.json"],
];

let cachedContexts: ReadonlyMap<string, Record<string, unknown>> | null = null;

function loadBundledContexts(): ReadonlyMap<string, Record<string, unknown>> {
  if (cachedContexts) {
    return cachedContexts;
  }

  const map = new Map<string, Record<string, unknown>>();
  for (const [url, relPath] of CONTEXT_FILE_MAP) {
    const absPath = fileURLToPath(new URL(relPath, import.meta.url));
    const parsed = JSON.parse(readFileSync(absPath, "utf8")) as Record<string, unknown>;
    map.set(url, parsed);
  }

  cachedContexts = map;
  return map;
}

export interface RemoteJsonLdDocument {
  contextUrl: null;
  documentUrl: string;
  document: Record<string, unknown>;
}

export function getBundledContextUrls(): string[] {
  return Array.from(loadBundledContexts().keys());
}

/**
 * Strict offline JSON-LD document loader (F005 §4.3 / CONSTITUTION.md).
 * Rejects any remote context fetch outside the bundled W3C/1EdTech set.
 */
export async function offlineDocumentLoader(url: string): Promise<RemoteJsonLdDocument> {
  const contexts = loadBundledContexts();
  const doc = contexts.get(url);
  if (!doc) {
    throw new Error(
      `Offline JSON-LD context loader refused remote URL "${url}". Only bundled W3C/OBv3 contexts are permitted.`,
    );
  }

  return {
    contextUrl: null,
    documentUrl: url,
    document: doc,
  };
}
