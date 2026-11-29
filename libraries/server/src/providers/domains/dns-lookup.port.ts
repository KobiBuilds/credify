import { lookup, resolveCname, resolveTxt } from "node:dns/promises";
import { Injectable } from "@nestjs/common";

export const DNS_LOOKUP_PORT = Symbol("DNS_LOOKUP_PORT");

export interface DnsLookupAddress {
  address: string;
  family: number;
}

export interface DnsLookupPort {
  resolveCname(hostname: string): Promise<string[]>;
  resolveTxt(hostname: string): Promise<string[][]>;
  lookupAll(hostname: string): Promise<DnsLookupAddress[]>;
}

@Injectable()
export class NodeDnsLookupAdapter implements DnsLookupPort {
  async resolveCname(hostname: string): Promise<string[]> {
    return resolveCname(hostname);
  }

  async resolveTxt(hostname: string): Promise<string[][]> {
    return resolveTxt(hostname);
  }

  async lookupAll(hostname: string): Promise<DnsLookupAddress[]> {
    const results = await lookup(hostname, { all: true, verbatim: true });
    return results.map((entry) => ({
      address: entry.address,
      family: entry.family,
    }));
  }
}
