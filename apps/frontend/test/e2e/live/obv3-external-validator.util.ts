export interface Obv3ValidatorSummary {
  outcome: string;
  totalRun?: number;
  fatals?: number;
  errors?: number;
  warnings?: number;
  exceptions?: number;
  notRun?: number;
}

export interface Obv3ValidatorProbeResult {
  name?: string;
  outcome?: string;
  fatal?: boolean;
  error?: boolean;
  warning?: boolean;
  exception?: boolean;
  messages?: string[];
}

export interface Obv3ValidatorReport {
  summary?: Obv3ValidatorSummary;
  results?: Obv3ValidatorProbeResult[];
}

export interface Obv3TargetValidationResult {
  label: string;
  outcome: string;
  valid: boolean;
  fatals: number;
  errors: number;
  warnings: number;
  exceptions: number;
  issues: string[];
}

export interface Obv3BundleValidationResult {
  unavailable: boolean;
  unavailableReason?: string;
  allValid: boolean;
  targets: Obv3TargetValidationResult[];
}

const DEFAULT_VALIDATOR_BASE_URL = "https://vc.1ed.tech";
const DEFAULT_VALIDATOR_ID = "OB30Inspector";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;

class UpstreamTransientError extends Error {}

function extractCookieHeaderFromResponse(res: Response): string {
  const headersWithGetSetCookie = res.headers as Headers & { getSetCookie?: () => string[] };
  const cookies =
    typeof headersWithGetSetCookie.getSetCookie === "function"
      ? headersWithGetSetCookie.getSetCookie()
      : res.headers.get("set-cookie")
        ? [res.headers.get("set-cookie")!]
        : [];
  return cookies
    .map((entry) => entry.split(";")[0]?.trim())
    .filter((item): item is string => Boolean(item))
    .join("; ");
}

function extractUploadId(html: string): string {
  const match =
    html.match(/"uploadId"\s*:\s*"([^"]+)"/) ?? html.match(/uploadId=([A-Za-z0-9._-]+)/);
  if (!match?.[1]) {
    throw new Error(`Unable to extract uploadId from vc.1ed.tech response: ${html.slice(0, 300)}`);
  }
  return match[1];
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new UpstreamTransientError(
      `Network/timeout error contacting ${url}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function withTransientRetries<T>(fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (!(err instanceof UpstreamTransientError) || attempt === MAX_RETRIES) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function submitAndQueryReport(
  baseUrl: string,
  validatorId: string,
  endpoint: "/upload" | "/uploaduri",
  form: FormData,
): Promise<Obv3ValidatorReport> {
  return withTransientRetries(async () => {
    const uploadRes = await fetchWithTimeout(`${baseUrl}${endpoint}`, {
      method: "POST",
      body: form,
      headers: { "User-Agent": "credify-live-qa/1.0" },
    });
    if (uploadRes.status >= 500) {
      throw new UpstreamTransientError(`Validator ${endpoint} returned HTTP ${uploadRes.status}`);
    }
    if (!uploadRes.ok) {
      const body = await uploadRes.text().catch(() => "");
      throw new Error(`Validator ${endpoint} rejected request (HTTP ${uploadRes.status}): ${body}`);
    }

    const cookieHeader = extractCookieHeaderFromResponse(uploadRes);
    const html = await uploadRes.text();
    const uploadId = extractUploadId(html);

    const validateUrl = `${baseUrl}/api/validate?validatorId=${encodeURIComponent(validatorId)}&uploadId=${encodeURIComponent(uploadId)}`;
    const valRes = await fetchWithTimeout(validateUrl, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "credify-live-qa/1.0",
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
    });
    if (valRes.status >= 500) {
      throw new UpstreamTransientError(`Validator /api/validate returned HTTP ${valRes.status}`);
    }
    if (!valRes.ok) {
      const body = await valRes.text().catch(() => "");
      throw new Error(`Validator /api/validate failed (HTTP ${valRes.status}): ${body}`);
    }
    return (await valRes.json()) as Obv3ValidatorReport;
  });
}

function summarizeReport(label: string, report: Obv3ValidatorReport): Obv3TargetValidationResult {
  const summary = report.summary ?? { outcome: "UNKNOWN" };
  const outcome = summary.outcome ?? "UNKNOWN";
  const fatals = Number(summary.fatals ?? 0);
  const errors = Number(summary.errors ?? 0);
  const warnings = Number(summary.warnings ?? 0);
  const exceptions = Number(summary.exceptions ?? 0);

  const issues: string[] = [];
  for (const probe of report.results ?? []) {
    if (probe.fatal || probe.error || probe.warning || probe.exception) {
      const msgs = (probe.messages ?? []).join("; ");
      issues.push(`${probe.name ?? "probe"} (${probe.outcome ?? "ISSUE"}): ${msgs}`);
    }
  }

  const valid =
    outcome === "VALID" && fatals === 0 && errors === 0 && warnings === 0 && exceptions === 0;

  return {
    label,
    outcome,
    valid,
    fatals,
    errors,
    warnings,
    exceptions,
    issues,
  };
}

export async function validateLiveCredentialBundleWith1EdTech(input: {
  credentialApiUrl: string;
  jsonLdBytes: Buffer;
  pngBytes: Buffer;
  svgBytes: Buffer;
  baseUrl?: string;
  validatorId?: string;
}): Promise<Obv3BundleValidationResult> {
  const baseUrl = (
    input.baseUrl ??
    process.env.OBV3_VALIDATOR_BASE_URL?.trim() ??
    DEFAULT_VALIDATOR_BASE_URL
  ).replace(/\/+$/, "");
  const validatorId = input.validatorId ?? DEFAULT_VALIDATOR_ID;

  try {
    const targets: Obv3TargetValidationResult[] = [];

    const jsonForm = new FormData();
    jsonForm.append("validatorId", validatorId);
    jsonForm.append(
      "file",
      new Blob([new Uint8Array(input.jsonLdBytes)], { type: "application/json" }),
      "credential.json",
    );
    targets.push(
      summarizeReport(
        "JSON-LD File",
        await submitAndQueryReport(baseUrl, validatorId, "/upload", jsonForm),
      ),
    );

    const uriForm = new FormData();
    uriForm.append("validatorId", validatorId);
    uriForm.append("uri", input.credentialApiUrl);
    targets.push(
      summarizeReport(
        "API URI",
        await submitAndQueryReport(baseUrl, validatorId, "/uploaduri", uriForm),
      ),
    );

    const pngForm = new FormData();
    pngForm.append("validatorId", validatorId);
    pngForm.append(
      "file",
      new Blob([new Uint8Array(input.pngBytes)], { type: "image/png" }),
      "badge.png",
    );
    targets.push(
      summarizeReport(
        "Baked PNG",
        await submitAndQueryReport(baseUrl, validatorId, "/upload", pngForm),
      ),
    );

    const svgForm = new FormData();
    svgForm.append("validatorId", validatorId);
    svgForm.append(
      "file",
      new Blob([new Uint8Array(input.svgBytes)], { type: "image/svg+xml" }),
      "badge.svg",
    );
    targets.push(
      summarizeReport(
        "Baked SVG",
        await submitAndQueryReport(baseUrl, validatorId, "/upload", svgForm),
      ),
    );

    return {
      unavailable: false,
      allValid: targets.every((t) => t.valid),
      targets,
    };
  } catch (err) {
    if (err instanceof UpstreamTransientError) {
      return {
        unavailable: true,
        unavailableReason: err.message,
        allValid: false,
        targets: [],
      };
    }
    throw err;
  }
}
