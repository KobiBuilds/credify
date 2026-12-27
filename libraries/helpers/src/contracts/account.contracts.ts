export const ALLOWED_AVATAR_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type AllowedAvatarMimeType = (typeof ALLOWED_AVATAR_MIME_TYPES)[number];

export const MAX_AVATAR_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MiB

export const AVATAR_FILENAME_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$/i;

export interface ConnectedOAuthIdentityDto {
  id: string;
  provider: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  createdAt: string;
}

export interface ActiveSessionDto {
  id: string;
  isCurrent: boolean;
  userAgent: string | null;
  deviceSummary: string;
  ipAddress: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface AccountSecurityResponseDto {
  hasPassword: boolean;
  emailVerifiedAt: string | null;
  oauthIdentities: ConnectedOAuthIdentityDto[];
  sessions: ActiveSessionDto[];
}

export interface UpdateProfileRequestDto {
  name: string;
}

export interface UploadAvatarRequestDto {
  mimeType: AllowedAvatarMimeType;
  imageBase64: string;
}

export interface ChangePasswordRequestDto {
  currentPassword?: string;
  newPassword: string;
}

export interface ChangePasswordResponseDto {
  updated: true;
  action: "changed" | "set";
  revokedOtherSessions: number;
}

export interface RevokeSessionResponseDto {
  revoked: true;
}

export interface RevokeOtherSessionsResponseDto {
  revokedCount: number;
}

/**
 * Parses a raw HTTP User-Agent string into a concise, safe human-readable device summary
 * (e.g. "Chrome on macOS", "Safari on iPhone", "API / CLI Client", or "Unknown browser").
 */
export function summarizeUserAgent(userAgent: string | null | undefined): string {
  const raw = userAgent?.trim() ?? "";
  if (!raw) {
    return "Unknown browser";
  }

  const lower = raw.toLowerCase();
  if (
    lower.startsWith("curl/") ||
    lower.startsWith("httpie/") ||
    lower.startsWith("node") ||
    lower.startsWith("undici") ||
    lower.startsWith("axios/") ||
    lower.startsWith("python-") ||
    lower.startsWith("go-http-client") ||
    lower.includes("credify-cli") ||
    lower.includes("credify-sdk")
  ) {
    return "API / CLI Client";
  }

  let browser: string;
  if (lower.includes("edg/") || lower.includes("edga/") || lower.includes("edgios/")) {
    browser = "Edge";
  } else if (lower.includes("opr/") || lower.includes("opera")) {
    browser = "Opera";
  } else if (lower.includes("firefox/") || lower.includes("fxios/")) {
    browser = "Firefox";
  } else if (lower.includes("chrome/") || lower.includes("crios/")) {
    browser = "Chrome";
  } else if (lower.includes("safari/")) {
    browser = "Safari";
  } else {
    return "Unknown browser";
  }

  let os = "";
  if (lower.includes("iphone")) {
    os = "iPhone";
  } else if (lower.includes("ipad")) {
    os = "iPad";
  } else if (lower.includes("android")) {
    os = "Android";
  } else if (lower.includes("mac os x") || lower.includes("macintosh")) {
    os = "macOS";
  } else if (lower.includes("windows")) {
    os = "Windows";
  } else if (lower.includes("cros")) {
    os = "ChromeOS";
  } else if (lower.includes("linux")) {
    os = "Linux";
  }

  return os ? `${browser} on ${os}` : browser;
}
