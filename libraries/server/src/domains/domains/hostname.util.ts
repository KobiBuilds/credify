import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import { BadRequestException } from "@nestjs/common";
import { DOMAIN_HOSTNAME_REGEX, trimTrailingDots } from "@credify/helpers";

export function normalizeIncomingHostname(rawHost: string | null | undefined): string | null {
  if (!rawHost) {
    return null;
  }

  let candidate = rawHost.trim().toLowerCase();
  if (!candidate || /[\s/\\@?]/.test(candidate)) {
    return null;
  }

  if (candidate.startsWith("[")) {
    const closeBracket = candidate.indexOf("]");
    if (closeBracket <= 1) {
      return null;
    }
    candidate = candidate.slice(0, closeBracket + 1);
  } else {
    const firstColon = candidate.indexOf(":");
    if (firstColon !== -1) {
      const portPart = candidate.slice(firstColon + 1);
      if (!/^\d{1,5}$/.test(portPart)) {
        return null;
      }
      candidate = candidate.slice(0, firstColon);
    }
  }

  candidate = trimTrailingDots(candidate);
  if (!candidate) {
    return null;
  }

  if (!candidate.startsWith("[")) {
    const ascii = domainToASCII(candidate);
    if (!ascii) {
      return null;
    }
    candidate = ascii.toLowerCase();
  }

  return candidate;
}

export function getConfiguredPlatformHostnames(
  env: Record<string, string | undefined> = process.env,
): Set<string> {
  const hosts = new Set<string>();
  const urlKeys = ["MAIN_URL", "FRONTEND_URL", "API_BASE_URL", "ISSUER_DID_BASE_URL"];
  for (const key of urlKeys) {
    const raw = env[key]?.trim();
    if (!raw) continue;
    try {
      const hostname = normalizeIncomingHostname(new URL(raw).hostname);
      if (hostname) {
        hosts.add(hostname);
      }
    } catch {
      // Ignore malformed env URLs here; ConfigurationChecker flags them.
    }
  }

  for (const hostKey of ["CADDY_CNAME_TARGET", "CLOUDFLARE_SAAS_FALLBACK_ORIGIN"]) {
    const raw = env[hostKey]?.trim();
    if (!raw) continue;
    const hostname = normalizeIncomingHostname(raw);
    if (hostname) {
      hosts.add(hostname);
    }
  }

  return hosts;
}

export function normalizeAndValidateCustomDomainHostname(
  rawInput: string,
  options: { rejectPlatformHosts?: boolean } = {},
): string {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new BadRequestException("Hostname is required.");
  }

  if (
    trimmed.includes("://") ||
    trimmed.includes("/") ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    trimmed.includes(":") ||
    trimmed.includes("*") ||
    /\s/.test(trimmed)
  ) {
    throw new BadRequestException(
      "Hostname must be a plain FQDN without scheme, path, port, or wildcard prefix.",
    );
  }

  const stripped = trimTrailingDots(trimmed).toLowerCase();
  const ascii = domainToASCII(stripped).toLowerCase();
  if (!ascii || ascii.length > 253) {
    throw new BadRequestException("Hostname is not a valid domain name.");
  }

  if (isIP(ascii) !== 0) {
    throw new BadRequestException("IP addresses cannot be registered as custom domains.");
  }

  if (ascii === "localhost" || ascii.endsWith(".localhost")) {
    throw new BadRequestException("localhost cannot be registered as a custom domain.");
  }

  if (!ascii.includes(".") || !DOMAIN_HOSTNAME_REGEX.test(ascii)) {
    throw new BadRequestException(
      "Hostname must be a valid fully qualified domain name (e.g. certs.acme.edu).",
    );
  }

  if (options.rejectPlatformHosts !== false) {
    const platformHosts = getConfiguredPlatformHostnames();
    if (platformHosts.has(ascii)) {
      throw new BadRequestException("Platform hostnames cannot be registered as custom domains.");
    }
  }

  return ascii;
}
