export interface LiveTargetConfig {
  frontendUrl: string;
  apiBaseUrl: string;
  apiOrigin: string;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.+$/, "");
}

function parseUrlStrict(raw: string | undefined, label: string): URL {
  const trimmed = raw?.trim();
  if (!trimmed) {
    throw new Error(`${label} is required for test:e2e:live.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} must be a valid http(s) URL (received "${trimmed}").`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${label} must use http:// or https://.`);
  }
  return parsed;
}

function parseDenylist(raw: string | undefined): Set<string> {
  if (!raw?.trim()) return new Set();
  return new Set(
    raw
      .split(",")
      .map((entry) => {
        const trimmed = entry.trim().toLowerCase();
        if (!trimmed) return "";
        if (trimmed.includes("://")) {
          try {
            return normalizeHost(new URL(trimmed).hostname);
          } catch {
            return normalizeHost(trimmed);
          }
        }
        return normalizeHost(trimmed.split(":")[0] ?? trimmed);
      })
      .filter(Boolean),
  );
}

/**
 * Fail-closed production safety guard for deployed-environment mutating E2E tests (F024 §4.1, AC-1).
 * Executed strictly BEFORE any outbound HTTP request is issued.
 */
export function resolveAndValidateLiveTarget(
  env: Record<string, string | undefined> = process.env,
): LiveTargetConfig {
  const frontend = parseUrlStrict(env.LIVE_FRONTEND_URL, "LIVE_FRONTEND_URL");
  const api = parseUrlStrict(env.LIVE_API_BASE_URL, "LIVE_API_BASE_URL");

  const frontendHost = normalizeHost(frontend.hostname);
  const apiHost = normalizeHost(api.hostname);
  const denylist = parseDenylist(env.LIVE_PROD_HOST_DENYLIST);

  for (const host of [frontendHost, apiHost]) {
    if (denylist.has(host)) {
      throw new Error(
        `Refusing to execute mutating test:e2e:live against denylisted production host "${host}".`,
      );
    }
  }

  const isLoopback = LOOPBACK_HOSTS.has(frontendHost) && LOOPBACK_HOSTS.has(apiHost);
  const allowMutations = env.CREDIFY_LIVE_QA_ALLOW_MUTATIONS?.trim() === "true";

  if (!isLoopback && !allowMutations) {
    throw new Error(
      `Refusing to execute mutating test:e2e:live against remote host "${frontendHost}" / "${apiHost}" without CREDIFY_LIVE_QA_ALLOW_MUTATIONS=true.`,
    );
  }

  return {
    frontendUrl: frontend.toString().replace(/\/+$/, ""),
    apiBaseUrl: api.toString().replace(/\/+$/, ""),
    apiOrigin: api.origin,
  };
}

const EXPECTED_UNAUTH_PROBE_PATHS = new Set([
  "/api/auth/me",
  "/api/auth/refresh",
  "/api/learner/backpack",
]);

const EXPECTED_401_CONSOLE_RE =
  /^Failed to load resource:.*\bstatus of 401(?:\s*\((?:Unauthorized)?\))?\s*$/;

/**
 * Matches expected browser console 401 network errors on unauthenticated session probes
 * across both HTTP/1.1 ("status of 401 (Unauthorized)") and HTTP/2/HTTP/3 ("status of 401 ()").
 */
export function isExpectedUnauthConsoleError(text: string, url: string): boolean {
  if (!EXPECTED_401_CONSOLE_RE.test(text)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  return EXPECTED_UNAUTH_PROBE_PATHS.has(parsed.pathname);
}
