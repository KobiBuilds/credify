import { CREDIFY_API_VERSION } from "@credify/helpers";
import { loadVars } from "../context/variable-context.js";

export { CREDIFY_API_VERSION };

const SKIP_REFRESH_PATHS = new Set([
  "/auth/login",
  "/auth/register",
  "/auth/refresh",
  "/auth/logout",
  "/auth/forgot-password",
  "/auth/reset-password",
  "/auth/verify-email",
]);

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code?: string;
  readonly details?: Record<string, unknown>;
  readonly requestId?: string;

  constructor(
    statusCode: number,
    message: string,
    code?: string,
    details?: Record<string, unknown>,
    requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.requestId = requestId?.trim() || undefined;
  }
}

export function extractResponseRequestId(
  res: Response,
  details?: Record<string, unknown>,
): string | undefined {
  const headerValue = res.headers?.get("x-request-id")?.trim();
  if (headerValue) {
    return headerValue;
  }
  const detailValue = typeof details?.requestId === "string" ? details.requestId.trim() : "";
  return detailValue || undefined;
}

export interface ApiFetchOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  orgId?: string | null;
  workspaceId?: string | null;
  skipAuthRefresh?: boolean;
  baseUrl?: string;
}

export interface TenantForbiddenContext {
  path: string;
  orgId?: string | null;
  workspaceId?: string | null;
}

type TenantForbiddenObserver = (ctx: TenantForbiddenContext) => void;

let inflightRefreshPromise: Promise<boolean> | null = null;
let tenantForbiddenObserver: TenantForbiddenObserver | null = null;

export function setTenantForbiddenObserver(observer: TenantForbiddenObserver | null): void {
  tenantForbiddenObserver = observer;
}

function normalizePath(path: string): string {
  const withLeadingSlash = path.startsWith("/") ? path : `/${path}`;
  const queryIdx = withLeadingSlash.indexOf("?");
  return queryIdx === -1 ? withLeadingSlash : withLeadingSlash.slice(0, queryIdx);
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f /* '/' */) {
    end -= 1;
  }
  return value.slice(0, end);
}

function buildUrl(baseUrl: string, path: string): string {
  const normalizedBase = stripTrailingSlashes(baseUrl);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
}

async function parseErrorPayload(res: Response): Promise<{
  message: string;
  code?: string;
  details?: Record<string, unknown>;
}> {
  try {
    const text = await res.text();
    if (!text) {
      return { message: res.statusText || `Request failed with status ${res.status}` };
    }
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const rawMessage = parsed.message;
    let message: string;
    if (Array.isArray(rawMessage)) {
      message = rawMessage.map((item) => String(item)).join(" ");
    } else if (typeof rawMessage === "string" && rawMessage.trim().length > 0) {
      message = rawMessage;
    } else {
      message = res.statusText || `Request failed with status ${res.status}`;
    }

    const code = typeof parsed.code === "string" ? parsed.code : undefined;
    return { message, code, details: parsed };
  } catch {
    return { message: res.statusText || `Request failed with status ${res.status}` };
  }
}

async function performSingleFlightRefresh(baseUrl: string): Promise<boolean> {
  if (inflightRefreshPromise) {
    return inflightRefreshPromise;
  }

  const refreshTask = (async (): Promise<boolean> => {
    try {
      const response = await fetch(buildUrl(baseUrl, "/auth/refresh"), {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Credify-Version": CREDIFY_API_VERSION,
        },
        body: JSON.stringify({}),
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      inflightRefreshPromise = null;
    }
  })();

  inflightRefreshPromise = refreshTask;
  return refreshTask;
}

export async function refreshAuthSession(explicitBaseUrl?: string): Promise<boolean> {
  const resolvedBaseUrl = explicitBaseUrl ?? loadVars().apiBaseUrl;
  return performSingleFlightRefresh(resolvedBaseUrl);
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const {
    body,
    orgId,
    workspaceId,
    skipAuthRefresh = false,
    baseUrl: explicitBaseUrl,
    headers: customHeaders,
    ...init
  } = options;

  const resolvedBaseUrl = explicitBaseUrl ?? loadVars().apiBaseUrl;
  const headers = new Headers(customHeaders);
  headers.set("Credify-Version", CREDIFY_API_VERSION);

  if (orgId) {
    headers.set("x-credify-org", orgId);
  }
  if (workspaceId) {
    headers.set("x-credify-workspace", workspaceId);
  }

  let serializedBody: BodyInit | undefined;
  if (body !== undefined) {
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      serializedBody = body;
    } else {
      headers.set("Content-Type", "application/json");
      serializedBody = JSON.stringify(body);
    }
  }

  const response = await fetch(buildUrl(resolvedBaseUrl, path), {
    ...init,
    credentials: init.credentials ?? "include",
    headers,
    body: serializedBody,
  });

  const normalizedPath = normalizePath(path);
  if (
    response.status === 401 &&
    !skipAuthRefresh &&
    !SKIP_REFRESH_PATHS.has(normalizedPath) &&
    !normalizedPath.startsWith("/learner/") &&
    !normalizedPath.startsWith("/lti/")
  ) {
    let skipRefreshForCode = false;
    try {
      const cloned = (await response.clone().json()) as { code?: unknown } | null;
      if (cloned && cloned.code === "INVALID_CURRENT_PASSWORD") {
        skipRefreshForCode = true;
      }
    } catch {
      // Non-JSON or empty 401 body proceeds with normal single-flight refresh.
    }

    if (!skipRefreshForCode) {
      const refreshed = await performSingleFlightRefresh(resolvedBaseUrl);
      if (refreshed) {
        return apiFetch<T>(path, {
          ...options,
          baseUrl: resolvedBaseUrl,
          skipAuthRefresh: true,
        });
      }
    }
  }

  if (!response.ok) {
    if (response.status === 403 && (orgId || workspaceId) && tenantForbiddenObserver) {
      tenantForbiddenObserver({ path, orgId, workspaceId });
    }
    const errPayload = await parseErrorPayload(response);
    throw new ApiError(
      response.status,
      errPayload.message,
      errPayload.code,
      errPayload.details,
      extractResponseRequestId(response, errPayload.details),
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  if (!text) {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}
