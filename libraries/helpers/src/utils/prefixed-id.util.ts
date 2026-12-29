export const ENTITY_ID_PREFIXES = {
  Role: "rol",
  User: "usr",
  OAuthIdentity: "oai",
  RefreshToken: "rft",
  PasswordResetToken: "prt",
  EmailVerificationToken: "evt",
  EmailSuppression: "sup",
  Organization: "org",
  BillingWebhookEvent: "bwe",
  BillingMeterDelivery: "bmd",
  OrgMember: "om",
  Workspace: "ws",
  WorkspaceMember: "wm",
  OrgInvite: "ogi",
  OrganizationKey: "key",
  StatusList: "stl",
  AuditLog: "aud",
  IssuedCredential: "crd",
  DesignTemplate: "dsn",
  Achievement: "ach",
  AchievementDesignAttachment: "ada",
  IssuedCredentialArtifact: "art",
  IssuedEndorsement: "end",
  IssuanceBatch: "bat",
  ApiKey: "apk",
  WebhookEndpoint: "whk",
  WebhookDelivery: "whd",
  IdempotencyRecord: "idr",
  CustomDomain: "dom",
  SmtpConfig: "smt",
  EmailDelivery: "emd",
  RosterPreflight: "rst",
  CredentialAnalyticsDaily: "cad",
  LearnerProfile: "lrn",
  LearnerMagicLinkToken: "lml",
  LearnerCredentialVisibility: "lcv",
  LearnerExternalCredential: "lec",
  Obv3OAuthClient: "ooc",
  Obv3OAuthAuthorizationCode: "ooa",
  Obv3OAuthToken: "oot",
  McpOAuthClient: "moc",
  McpOAuthAuthorizationCode: "moa",
  McpOAuthToken: "mot",
  LmsRegistration: "lms",
  LmsCourseRule: "lmr",
  LmsIssuanceEvent: "lme",
  AppleWalletDeviceRegistration: "awr",
  AsyncJob: "job",
  AsyncJobEvent: "jbe",
  DataSubjectRequest: "dsr",
} as const;

export type EntityModelName = keyof typeof ENTITY_ID_PREFIXES;
export type EntityIdPrefix = (typeof ENTITY_ID_PREFIXES)[EntityModelName];

const VALID_PREFIX_SET: ReadonlySet<string> = new Set(Object.values(ENTITY_ID_PREFIXES));
const CROCKFORD_BASE32_LOWER = "0123456789abcdefghjkmnpqrstvwxyz";
const BASE32_BODY_REGEX = /^[0-7][0-9a-hjkmnp-tv-z]{25}$/;

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_REJECTION_LIMIT = Math.floor(256 / BASE58_ALPHABET.length) * BASE58_ALPHABET.length;
export const PUBLIC_CODE_REGEX = /^[1-9A-HJ-NP-Za-km-z]{12}$/;

let lastTimestampMs = 0;
let lastCounter = 0;

function fillRandomBytes(buffer: Uint8Array): void {
  globalThis.crypto.getRandomValues(buffer);
}

/**
 * Generates RFC 9562 UUIDv7 bytes with a monotonic 12-bit per-millisecond counter,
 * then encodes the 128-bit value left-padded with 2 zero bits (130 bits total) into
 * 26 lowercase Crockford Base32 characters (`[0-7][0-9a-hjkmnp-tv-z]{25}`).
 *
 * Lexicographical string order strictly matches chronological UUIDv7 order.
 */
export function generatePrefixedId(prefix: EntityIdPrefix): string {
  const nowMs = Date.now();
  if (nowMs > lastTimestampMs) {
    lastTimestampMs = nowMs;
    lastCounter = 0;
  } else {
    lastCounter += 1;
    if (lastCounter > 0x0fff) {
      lastTimestampMs += 1;
      lastCounter = 0;
    }
  }

  const ts = lastTimestampMs;
  const counter = lastCounter;
  const bytes = new Uint8Array(16);

  // 48-bit big-endian Unix ms timestamp
  const tsHigh = Math.floor(ts / 0x1_0000_0000);
  const tsLow = ts >>> 0;
  bytes[0] = (tsHigh >>> 8) & 0xff;
  bytes[1] = tsHigh & 0xff;
  bytes[2] = (tsLow >>> 24) & 0xff;
  bytes[3] = (tsLow >>> 16) & 0xff;
  bytes[4] = (tsLow >>> 8) & 0xff;
  bytes[5] = tsLow & 0xff;

  // 4-bit version (0111 = 7) + 12-bit monotonic counter
  bytes[6] = 0x70 | ((counter >>> 8) & 0x0f);
  bytes[7] = counter & 0xff;

  // 2-bit RFC 9562 variant (10) + 62-bit CSPRNG entropy
  const randomTail = new Uint8Array(8);
  fillRandomBytes(randomTail);
  bytes[8] = 0x80 | (randomTail[0]! & 0x3f);
  bytes[9] = randomTail[1]!;
  bytes[10] = randomTail[2]!;
  bytes[11] = randomTail[3]!;
  bytes[12] = randomTail[4]!;
  bytes[13] = randomTail[5]!;
  bytes[14] = randomTail[6]!;
  bytes[15] = randomTail[7]!;

  // Encode 128-bit big-endian integer (implicitly 2-zero-bit-padded to 130 bits) into 26 Base32 chars
  let value = 0n;
  for (let i = 0; i < 16; i += 1) {
    value = (value << 8n) | BigInt(bytes[i]!);
  }

  const chars = new Array<string>(26);
  for (let i = 25; i >= 0; i -= 1) {
    chars[i] = CROCKFORD_BASE32_LOWER[Number(value & 31n)]!;
    value >>= 5n;
  }

  return `${prefix}_${chars.join("")}`;
}

/**
 * Validates that `value` is a prefixed lowercase Crockford Base32 UUIDv7 ID.
 * When `prefix` is supplied, validates an exact prefix match; otherwise accepts
 * any prefix registered in `ENTITY_ID_PREFIXES`.
 */
export function isPrefixedId(value: unknown, prefix?: EntityIdPrefix): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const underscoreIdx = value.indexOf("_");
  if (underscoreIdx < 2 || underscoreIdx > 3) {
    return false;
  }
  const actualPrefix = value.slice(0, underscoreIdx);
  if (prefix !== undefined) {
    if (actualPrefix !== prefix) {
      return false;
    }
  } else if (!VALID_PREFIX_SET.has(actualPrefix)) {
    return false;
  }

  const body = value.slice(underscoreIdx + 1);
  return body.length === 26 && BASE32_BODY_REGEX.test(body);
}

/**
 * Generates a cryptographically random unambiguous Base58 public code
 * (default 12 chars ≈ 70.3 bits of entropy; excludes 0, O, I, l).
 */
export function generatePublicCode(length = 12): string {
  if (!Number.isInteger(length) || length < 1 || length > 64) {
    throw new RangeError("Public code length must be an integer between 1 and 64.");
  }

  const out: string[] = [];
  const chunk = new Uint8Array(Math.max(16, length * 2));

  while (out.length < length) {
    fillRandomBytes(chunk);
    for (let i = 0; i < chunk.length && out.length < length; i += 1) {
      const byte = chunk[i]!;
      if (byte < BASE58_REJECTION_LIMIT) {
        out.push(BASE58_ALPHABET[byte % BASE58_ALPHABET.length]!);
      }
    }
  }

  return out.join("");
}

export function isPublicCode(value: unknown): value is string {
  return typeof value === "string" && PUBLIC_CODE_REGEX.test(value);
}
