import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { BadRequestException, Injectable } from "@nestjs/common";

export interface SsrfSafeFetchOptions {
  allowHttp?: boolean;
  allowPrivateIp?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
}

export interface SsrfSafeHttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export interface SsrfSafeBinaryHttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 2_097_152; // 2 MB

function parseIpv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
      return null;
    }
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function inIpv4Cidr(ipInt: number, base: string, prefixBits: number): boolean {
  const baseInt = parseIpv4ToInt(base);
  if (baseInt === null) return false;
  const mask = prefixBits === 0 ? 0 : (0xffffffff << (32 - prefixBits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function expandIpv6Hextets(cleanIp: string): number[] | null {
  let normalized = cleanIp;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.includes(".")) {
    const v4Part = normalized.slice(lastColon + 1);
    const v4Int = parseIpv4ToInt(v4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split("::");
  if (doubleColonParts.length > 2) return null;

  const left = doubleColonParts[0] ? doubleColonParts[0].split(":") : [];
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1] ? doubleColonParts[1].split(":") : [];

  let segments: string[];
  if (doubleColonParts.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    segments = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    if (left.length !== 8) return null;
    segments = left;
  }

  const hextets: number[] = [];
  for (const seg of segments) {
    if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
    hextets.push(Number.parseInt(seg, 16));
  }
  return hextets;
}

function hextetsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  const version = net.isIP(ip);
  if (version === 4) {
    const ipInt = parseIpv4ToInt(ip);
    if (ipInt === null) return true;
    return (
      inIpv4Cidr(ipInt, "0.0.0.0", 8) || // Current network
      inIpv4Cidr(ipInt, "10.0.0.0", 8) || // RFC1918
      inIpv4Cidr(ipInt, "100.64.0.0", 10) || // CGNAT
      inIpv4Cidr(ipInt, "127.0.0.0", 8) || // Loopback
      inIpv4Cidr(ipInt, "169.254.0.0", 16) || // Link-local / Cloud metadata
      inIpv4Cidr(ipInt, "172.16.0.0", 12) || // RFC1918
      inIpv4Cidr(ipInt, "192.0.0.0", 24) || // IETF protocol assignments
      inIpv4Cidr(ipInt, "192.0.2.0", 24) || // TEST-NET-1
      inIpv4Cidr(ipInt, "192.168.0.0", 16) || // RFC1918
      inIpv4Cidr(ipInt, "198.18.0.0", 15) || // Benchmarking
      inIpv4Cidr(ipInt, "198.51.100.0", 24) || // TEST-NET-2
      inIpv4Cidr(ipInt, "203.0.113.0", 24) || // TEST-NET-3
      inIpv4Cidr(ipInt, "224.0.0.0", 4) || // Multicast
      inIpv4Cidr(ipInt, "240.0.0.0", 4) // Reserved / Broadcast
    );
  }

  if (version === 6) {
    // Strip zone index if present
    const clean = ip.split("%")[0];
    const h = expandIpv6Hextets(clean);
    if (!h) {
      return true;
    }

    const allZeroPrefix6 =
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
    const allZeroPrefix5 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;

    // Unspecified :: or loopback ::1
    if (allZeroPrefix6 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
      return true;
    }

    // IPv4-compatible ::a.b.c.d / ::0:0/96
    if (allZeroPrefix6) {
      return isPrivateOrReservedIp(hextetsToIpv4(h[6], h[7]));
    }

    // IPv4-mapped ::ffff:a.b.c.d
    if (allZeroPrefix5 && h[5] === 0xffff) {
      return isPrivateOrReservedIp(hextetsToIpv4(h[6], h[7]));
    }

    // IPv4-translated ::ffff:0:a.b.c.d (RFC 2765)
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
      return isPrivateOrReservedIp(hextetsToIpv4(h[6], h[7]));
    }

    // NAT64 well-known 64:ff9b::/96 & local-use 64:ff9b:1::/48
    if (h[0] === 0x0064 && h[1] === 0xff9b) {
      if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
        return isPrivateOrReservedIp(hextetsToIpv4(h[6], h[7]));
      }
      if (h[2] === 1) {
        return true;
      }
    }

    // 6to4 2002::/16 (embeds IPv4 in hextets 1..2)
    if (h[0] === 0x2002) {
      return isPrivateOrReservedIp(hextetsToIpv4(h[1], h[2]));
    }

    // Teredo 2001:0000::/32, Benchmarking 2001:0002::/48, Documentation 2001:0db8::/32
    if (
      h[0] === 0x2001 &&
      (h[1] === 0x0000 || (h[1] === 0x0002 && h[2] === 0) || h[1] === 0x0db8)
    ) {
      return true;
    }

    // Discard-only 0100::/64
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
      return true;
    }

    if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((h[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
    if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast

    return false;
  }

  return true;
}

@Injectable()
export class SsrfSafeHttpClient {
  async validateTargetUrl(
    rawUrl: string,
    options: Pick<SsrfSafeFetchOptions, "allowHttp" | "allowPrivateIp"> = {},
  ): Promise<{ parsedUrl: URL; pinnedAddress: string; pinnedFamily: 4 | 6 }> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new BadRequestException("Invalid target URL.");
    }

    if (parsedUrl.username || parsedUrl.password) {
      throw new BadRequestException("URLs with embedded credentials are not allowed.");
    }

    const allowHttp = options.allowHttp === true;
    if (parsedUrl.protocol !== "https:" && !(allowHttp && parsedUrl.protocol === "http:")) {
      throw new BadRequestException(
        allowHttp ? "Target URL must use http:// or https://." : "Target URL must use https://.",
      );
    }

    const hostname = parsedUrl.hostname.replace(/^\[|\]$/g, "");
    if (!hostname) {
      throw new BadRequestException("Target URL must specify a hostname.");
    }

    const allowPrivateIp = options.allowPrivateIp === true;
    const ipVersion = net.isIP(hostname);
    if (ipVersion === 4 || ipVersion === 6) {
      if (!allowPrivateIp && isPrivateOrReservedIp(hostname)) {
        throw new BadRequestException(
          `Blocked SSRF request to private or reserved IP address "${hostname}".`,
        );
      }
      return {
        parsedUrl,
        pinnedAddress: hostname,
        pinnedFamily: ipVersion,
      };
    }

    let resolved: Array<{ address: string; family: number }>;
    try {
      resolved = await dns.lookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new BadRequestException(`Unable to resolve hostname "${hostname}".`);
    }

    if (!resolved || resolved.length === 0) {
      throw new BadRequestException(`DNS lookup returned no addresses for "${hostname}".`);
    }

    if (!allowPrivateIp) {
      for (const entry of resolved) {
        if (isPrivateOrReservedIp(entry.address)) {
          throw new BadRequestException(
            `Blocked SSRF request: hostname "${hostname}" resolved to private/reserved IP "${entry.address}".`,
          );
        }
      }
    }

    const first = resolved[0];
    return {
      parsedUrl,
      pinnedAddress: first.address,
      pinnedFamily: first.family === 6 ? 6 : 4,
    };
  }

  async requestBuffer(
    rawUrl: string,
    options: SsrfSafeFetchOptions = {},
  ): Promise<SsrfSafeBinaryHttpResponse> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const deadlineAt = Date.now() + timeoutMs;

    let dnsTimer: ReturnType<typeof setTimeout> | undefined;
    const { parsedUrl, pinnedAddress, pinnedFamily } = await (async () => {
      try {
        return await Promise.race([
          this.validateTargetUrl(rawUrl, {
            allowHttp: options.allowHttp,
            allowPrivateIp: options.allowPrivateIp,
          }),
          new Promise<never>((_resolve, reject) => {
            dnsTimer = setTimeout(
              () => reject(new Error(`Request timed out after ${timeoutMs}ms.`)),
              timeoutMs,
            );
          }),
        ]);
      } finally {
        if (dnsTimer) {
          clearTimeout(dnsTimer);
        }
      }
    })();

    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      throw new Error(`Request timed out after ${timeoutMs}ms.`);
    }

    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const method = options.method ?? "GET";
    const clientModule = parsedUrl.protocol === "https:" ? https : http;
    const strippedHostname = parsedUrl.hostname.replace(/^\[|\]$/g, "");

    return new Promise<SsrfSafeBinaryHttpResponse>((resolve, reject) => {
      let settled = false;
      let wallClockTimer: ReturnType<typeof setTimeout> | undefined;
      let activeRes: http.IncomingMessage | null = null;
      const finish = (err?: Error, res?: SsrfSafeBinaryHttpResponse) => {
        if (settled) return;
        settled = true;
        if (wallClockTimer) {
          clearTimeout(wallClockTimer);
          wallClockTimer = undefined;
        }
        if (err) {
          reject(err);
        } else if (res) {
          resolve(res);
        }
      };

      const req = clientModule.request(
        {
          protocol: parsedUrl.protocol,
          hostname: strippedHostname,
          port: parsedUrl.port ? Number(parsedUrl.port) : undefined,
          path: `${parsedUrl.pathname}${parsedUrl.search}`,
          method,
          headers: {
            Accept: "image/png, image/jpeg, image/webp, image/svg+xml",
            ...options.headers,
          },
          timeout: remainingMs,
          // Pin the validated DNS IP to eliminate DNS rebinding attacks
          lookup: (
            _hostname: string,
            lookupOptions: unknown,
            cb?: (
              err: NodeJS.ErrnoException | null,
              address: string | Array<{ address: string; family: number }>,
              family?: number,
            ) => void,
          ) => {
            const callback =
              typeof lookupOptions === "function"
                ? (lookupOptions as (
                    err: NodeJS.ErrnoException | null,
                    address: string | Array<{ address: string; family: number }>,
                    family?: number,
                  ) => void)
                : cb;
            const wantsAll =
              typeof lookupOptions === "object" &&
              lookupOptions !== null &&
              (lookupOptions as { all?: boolean }).all === true;
            if (!callback) return;
            if (wantsAll) {
              callback(null, [{ address: pinnedAddress, family: pinnedFamily }]);
            } else {
              callback(null, pinnedAddress, pinnedFamily);
            }
          },
        },
        (res) => {
          activeRes = res;
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            res.destroy();
            finish(new Error(`HTTP redirects are blocked (received status ${status}).`));
            return;
          }

          const chunks: Buffer[] = [];
          let totalBytes = 0;

          res.on("data", (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes > maxBytes) {
              res.destroy();
              finish(new Error(`Response exceeded maximum allowed size of ${maxBytes} bytes.`));
              return;
            }
            chunks.push(chunk);
          });

          res.on("end", () => {
            finish(undefined, {
              status,
              headers: res.headers,
              body: Buffer.concat(chunks),
            });
          });

          res.on("error", (err) => {
            finish(err);
          });
        },
      );

      wallClockTimer = setTimeout(() => {
        const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms.`);
        activeRes?.destroy(timeoutErr);
        req.destroy(timeoutErr);
        finish(timeoutErr);
      }, remainingMs);
      wallClockTimer.unref?.();

      req.on("timeout", () => {
        req.destroy(new Error(`Request timed out after ${timeoutMs}ms.`));
      });

      req.on("error", (err) => {
        finish(err);
      });

      try {
        if (options.body !== undefined) {
          req.write(options.body);
        }
        req.end();
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async requestText(
    rawUrl: string,
    options: SsrfSafeFetchOptions = {},
  ): Promise<SsrfSafeHttpResponse> {
    const binary = await this.requestBuffer(rawUrl, {
      ...options,
      headers: {
        Accept:
          "application/did+json, application/vc+ld+json, application/ld+json, application/json",
        ...options.headers,
      },
    });
    return {
      status: binary.status,
      headers: binary.headers,
      body: binary.body.toString("utf8"),
    };
  }

  async fetchJson(
    rawUrl: string,
    options: SsrfSafeFetchOptions = {},
  ): Promise<Record<string, unknown>> {
    const res = await this.requestText(rawUrl, options);
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Upstream returned HTTP ${res.status}.`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      throw new Error("Upstream response is not valid JSON.");
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Upstream JSON response must be an object.");
    }

    return parsed as Record<string, unknown>;
  }
}
