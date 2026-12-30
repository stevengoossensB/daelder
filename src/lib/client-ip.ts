import { AsyncLocalStorage } from 'node:async_hooks';
import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import type { Language } from '@/i18n/languages';

/**
 * The real address of a visitor (PLAN.md fase 8). Only the address of the connection itself is certain;
 * X-Forwarded-For is a header anyone can send. It counts only for hops that come from a proxy in
 * TRUSTED_PROXIES, read from right to left: the first address that is not such a proxy is the visitor.
 *
 * TRUSTED_PROXIES is a list separated by commas or spaces of addresses, ranges (172.18.0.0/16), host names
 * (the name of a container, looked up again now and then) and `gateway`: the gateway of the container's
 * network, which is where connections from a proxy on the same computer come from.
 */

export interface TrustedProxies {
  networks: BlockList;
  hosts: string[];
  gateway: boolean;
  /** Entries that are not understood or cover far too much; they are ignored. */
  invalid: string[];
}

const HOST = /^(?=.{1,253}$)[a-z0-9_]([a-z0-9_-]*[a-z0-9])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9])?)*$/i;

export function parseTrustedProxies(value: string | undefined): TrustedProxies {
  const out: TrustedProxies = { networks: new BlockList(), hosts: [], gateway: false, invalid: [] };
  for (const entry of (value ?? '').split(/[\s,]+/).filter(Boolean)) {
    const [address = '', prefix, ...rest] = entry.split('/');
    const family = isIP(address);
    if (family) {
      const bits = prefix === undefined ? (family === 4 ? 32 : 128) : /^\d{1,3}$/.test(prefix) ? Number(prefix) : -1;
      // Trusting (almost) the whole internet is the same as believing the header.
      if (rest.length || bits < 8 || bits > (family === 4 ? 32 : 128)) out.invalid.push(entry);
      else out.networks.addSubnet(address, bits, family === 4 ? 'ipv4' : 'ipv6');
    } else if (entry.toLowerCase() === 'gateway') out.gateway = true;
    // Digits and dots only is a mistyped address, not a name.
    else if (HOST.test(entry) && !/^[\d.]+$/.test(entry)) out.hosts.push(entry.toLowerCase());
    else out.invalid.push(entry);
  }
  return out;
}

/** An address as it comes from a socket or a header (`::ffff:1.2.3.4`, `1.2.3.4:5678`, `[::1]:80`), or null. */
export function cleanAddress(value: string | undefined): string | null {
  let v = (value ?? '').trim();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(v);
  if (bracketed) v = bracketed[1]!;
  else if (/^[\d.]+:\d+$/.test(v)) v = v.slice(0, v.indexOf(':'));
  v = v.replace(/%.*$/, '');
  const mapped = /^::ffff:([\d.]+)$/i.exec(v);
  if (mapped) v = mapped[1]!;
  return isIP(v) ? v.toLowerCase() : null;
}

export const inNetworks = (networks: BlockList, address: string) => networks.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');

/** The visitor's address: walks from the connection back through X-Forwarded-For for as long as the hop is trusted. */
export function resolveClientIp(peer: string | undefined, forwardedFor: string | undefined, trusted: (address: string) => boolean): string | null {
  let current = cleanAddress(peer);
  if (!current) return null;
  const hops = (forwardedFor ?? '').split(',');
  while (trusted(current) && hops.length) {
    const next = cleanAddress(hops.pop());
    // Something unreadable: whatever stands before it was not written by a proxy we know.
    if (!next) break;
    current = next;
  }
  return current;
}

const PRIVATE = new BlockList();
for (const [address, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8], ['100.64.0.0', 10], ['169.254.0.0', 16]] as const) PRIVATE.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) PRIVATE.addSubnet(address, bits, 'ipv6');
export const isPrivateAddress = (address: string) => inNetworks(PRIVATE, address);

/** The default gateway out of the text of /proc/net/route (little-endian hex), or null. */
export function parseGateway(routes: string): string | null {
  for (const line of routes.split('\n').slice(1)) {
    const [, destination, gateway] = line.trim().split(/\s+/);
    if (destination !== '00000000' || !gateway || !/^[0-9a-f]{8}$/i.test(gateway) || gateway === '00000000') continue;
    return [6, 4, 2, 0].map((i) => parseInt(gateway.slice(i, i + 2), 16)).join('.');
  }
  return null;
}

const REFRESH_MS = 30_000;
const RETRY_MS = 5_000;
/** A name server that does not answer must not hold up the visitor. */
const LOOKUP_MS = 500;

/** Decides whether an address is a trusted proxy; host names and the gateway are looked up again every half minute. */
export class ProxyTrust {
  private looked = new Set<string>();
  private refreshed = 0;
  private refreshing: Promise<void> | undefined;

  constructor(
    readonly config: TrustedProxies,
    private readonly find: { host: (name: string) => Promise<string[]>; gateway: () => Promise<string | null> } = {
      host: async (name) => (await lookup(name, { all: true })).map((a) => a.address),
      gateway: async () => parseGateway(await readFile('/proc/net/route', 'utf8')),
    },
  ) {}

  /**
   * Call before `trusts`, for a request that says it was forwarded: refreshes the looked-up addresses when
   * they are old, or when `peer` is not among them (a container that was recreated has another address).
   */
  async prepare(peer: string | undefined, now = Date.now()): Promise<void> {
    if (!this.config.hosts.length && !this.config.gateway) return;
    const address = cleanAddress(peer);
    const age = now - this.refreshed;
    if (age < RETRY_MS || (age < REFRESH_MS && address && this.trusts(address))) return;
    this.refreshing ??= (async () => {
      const found = await Promise.all([
        ...this.config.hosts.map((h) => this.find.host(h).catch(() => [])),
        this.config.gateway ? this.find.gateway().then((g) => (g ? [g] : []), () => []) : [],
      ]);
      this.looked = new Set(found.flat().map((a) => cleanAddress(a)).filter((a) => a !== null));
      this.refreshed = now;
      this.refreshing = undefined;
    })();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.refreshing, new Promise<void>((resolve) => (timer = setTimeout(resolve, LOOKUP_MS)))]);
    clearTimeout(timer);
  }

  trusts(address: string): boolean {
    return this.looked.has(address) || inNetworks(this.config.networks, address);
  }
}

// ===== The address of the current request =====

export interface RequestInfo {
  ip: string | null;
  /** The language the visitor chose for the app (BE86). */
  language?: Language;
}

// On globalThis: the guard (instrumentation) and the routes are separate bundles.
const g = globalThis as unknown as { __daelderRequest?: AsyncLocalStorage<RequestInfo> };

export function requestStorage(): AsyncLocalStorage<RequestInfo> {
  g.__daelderRequest ??= new AsyncLocalStorage<RequestInfo>();
  return g.__daelderRequest;
}

/** The visitor's address as established by the http guard, never straight from a header. Null when unknown. */
export function currentIp(): string | null {
  return requestStorage().getStore()?.ip ?? null;
}
