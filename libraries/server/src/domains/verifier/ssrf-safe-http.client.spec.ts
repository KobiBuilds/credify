import { describe, expect, it } from "vitest";
import { SsrfSafeHttpClient, isPrivateOrReservedIp } from "./ssrf-safe-http.client.js";

describe("SsrfSafeHttpClient (F006)", () => {
  const client = new SsrfSafeHttpClient();

  it("classifies loopback, RFC1918, cloud metadata, CGNAT, and IPv6 ULA/link-local as private/reserved", () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.5.4")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.10")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("100.64.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("0:0:0:0:0:0:0:1")).toBe(true);
    expect(isPrivateOrReservedIp("fc00::1")).toBe(true);
    expect(isPrivateOrReservedIp("fe80::1")).toBe(true);
    expect(isPrivateOrReservedIp("fec0::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:0:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("64:ff9b::127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("2002:7f00:0001::1")).toBe(true);
    expect(isPrivateOrReservedIp("2001:db8::1")).toBe(true);

    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
    expect(isPrivateOrReservedIp("1.1.1.1")).toBe(false);
    expect(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
  });

  it("blocks embedded credentials, non-HTTPS URLs by default, and SSRF probes to private IPs", async () => {
    await expect(
      client.validateTargetUrl("https://user:pass@example.com/did.json"),
    ).rejects.toThrow(/embedded credentials/i);

    await expect(
      client.validateTargetUrl("http://93.184.216.34/did.json", { allowHttp: false }),
    ).rejects.toThrow(/https/i);

    await expect(
      client.validateTargetUrl("https://127.0.0.1/did.json", { allowPrivateIp: false }),
    ).rejects.toThrow(/SSRF/i);

    await expect(
      client.validateTargetUrl("https://169.254.169.254/latest/meta-data/", {
        allowPrivateIp: false,
      }),
    ).rejects.toThrow(/SSRF/i);
  });
});
