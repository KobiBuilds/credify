const SENSITIVE_KEY_REGEX =
  /pass(word)?|secret|token|authorization|cookie|private.?key|api.?key|signature|set-cookie/i;

const STRING_SECRET_PATTERNS: Array<{ regex: RegExp; replacement: string }> = [
  {
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED_PRIVATE_KEY]",
  },
  {
    regex: /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
    replacement: "Bearer [REDACTED]",
  },
  {
    regex: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
    replacement: "[REDACTED_JWT]",
  },
  {
    regex: /\bcred_mcp_(live|test)_[A-Za-z0-9_-]+/g,
    replacement: "[REDACTED_CRED_MCP_TOKEN]",
  },
  {
    regex: /\bcred_mcpr_[A-Za-z0-9_-]+/g,
    replacement: "[REDACTED_CRED_MCPR_TOKEN]",
  },
  {
    regex: /\bcred_obv3_(sec|code|at|rt)_[A-Za-z0-9_-]+/g,
    replacement: "[REDACTED_OBV3_TOKEN]",
  },
  {
    regex: /\bcred_(live|test)_[A-Za-z0-9_-]+/g,
    replacement: "[REDACTED_CRED_API_KEY]",
  },
  {
    regex: /\bcred_whs_[A-Za-z0-9]+/g,
    replacement: "[REDACTED_WEBHOOK_SECRET]",
  },
  {
    regex: /\benc:v[12]:[^\s"'`]+/g,
    replacement: "[REDACTED_ENVELOPE]",
  },
  {
    regex: /\bsk_(live|test)_[A-Za-z0-9]+/g,
    replacement: "[REDACTED_STRIPE_KEY]",
  },
  {
    regex: /\bwhsec_[A-Za-z0-9+/=_-]+/g,
    replacement: "[REDACTED_WEBHOOK_SECRET]",
  },
  {
    regex: /([?&](?:token|claim)=)[^&\s"'#<>\\]+/gi,
    replacement: "$1[REDACTED]",
  },
];

export function redactString(input: string): string {
  let result = input;
  for (const { regex, replacement } of STRING_SECRET_PATTERNS) {
    result = result.replace(regex, replacement);
  }
  return result;
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_REGEX.test(key);
}

function redactRecursive(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (depth > 16) {
    return "[MAX_DEPTH]";
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return redactString(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `[Binary:${value.byteLength}B]`;
  }
  if (value instanceof Error) {
    const out: Record<string, unknown> = {
      name: value.name,
      message: redactString(value.message),
    };
    if (value.stack) {
      out.stack = redactString(value.stack);
    }
    return out;
  }
  if (typeof value !== "object") {
    return String(value);
  }

  if (seen.has(value)) {
    return "[CIRCULAR]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactRecursive(item, seen, depth + 1));
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(key)) {
      output[key] = "[REDACTED]";
    } else {
      output[key] = redactRecursive(entry, seen, depth + 1);
    }
  }
  return output;
}

export function redactSensitiveData<T>(value: T): T {
  return redactRecursive(value, new WeakSet<object>(), 0) as T;
}
