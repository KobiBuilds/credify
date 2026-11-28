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
    if (clean === "::" || clean === "::1") {
      return true;
    }

    // IPv4-mapped IPv6 ::ffff:a.b.c.d
    if (clean.startsWith("::ffff:")) {
      const mapped = clean.slice("::ffff:".length);
      if (net.isIP(mapped) === 4) {
        return isPrivateOrReservedIp(mapped);
      }
      // Hex form ::ffff:7f00:1
      const hexParts = mapped.split(":");
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0], 16);
        const lo = Number.parseInt(hexParts[1], 16);
        if (Number.isInteger(hi) && Number.isInteger(lo)) {
          const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isPrivateOrReservedIp(v4);
        }
      }
    }

    // Expand first hextet to check ULA (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    const firstSegment = clean.split(":")[0] || "0";
    const firstHextet = Number.parseInt(firstSegment, 16);
    if (!Number.isInteger(firstHextet)) {
      return true;
    }
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (firstHextet === 0x0100) return true; // discard prefix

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

  async requestText(
    rawUrl: string,
    options: SsrfSafeFetchOptions = {},
  ): Promise<SsrfSafeHttpResponse> {
    const { parsedUrl, pinnedAddress, pinnedFamily } = await this.validateTargetUrl(rawUrl, {
      allowHttp: options.allowHttp,
      allowPrivateIp: options.allowPrivateIp,
    });

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const method = options.method ?? "GET";
    const clientModule = parsedUrl.protocol === "https:" ? https : http;

    return new Promise<SsrfSafeHttpResponse>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error, res?: SsrfSafeHttpResponse) => {
        if (settled) return;
        settled = true;
        if (err) {
          reject(err);
        } else if (res) {
          resolve(res);
        }
      };

      const req = clientModule.request(
        {
          protocol: parsedUrl.protocol,
          hostname: parsedUrl.hostname,
          port: parsedUrl.port ? Number(parsedUrl.port) : undefined,
          path: `${parsedUrl.pathname}${parsedUrl.search}`,
          method,
          headers: {
            Accept:
              "application/did+json, application/vc+ld+json, application/ld+json, application/json",
            ...options.headers,
          },
          timeout: timeoutMs,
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
              body: Buffer.concat(chunks).toString("utf8"),
            });
          });

          res.on("error", (err) => {
            finish(err);
          });
        },
      );

      req.on("timeout", () => {
        req.destroy(new Error(`Request timed out after ${timeoutMs}ms.`));
      });

      req.on("error", (err) => {
        finish(err);
      });

      if (options.body !== undefined) {
        req.write(options.body);
      }

      req.end();
    });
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
