import { describe, expect, it } from 'vitest';
import { ProxyTrust, cleanAddress, inNetworks, isPrivateAddress, parseGateway, parseTrustedProxies, resolveClientIp } from '../../src/lib/client-ip';
import { addressKey } from '../../src/lib/rate-limit';

const trusts = (value: string) => {
  const { networks } = parseTrustedProxies(value);
  return (a: string) => inNetworks(networks, a);
};

describe('trusted proxies', () => {
  it('reads addresses, ranges, names and the gateway, and ignores what covers too much', () => {
    const t = parseTrustedProxies('10.0.0.5, 172.18.0.0/16 caddy gateway fd00::/64 0.0.0.0/0 ::/0 300.1.1.1 10.0.0.0/x 1.2.3.4/33');
    expect(t.hosts).toEqual(['caddy']);
    expect(t.gateway).toBe(true);
    expect(t.invalid).toEqual(['0.0.0.0/0', '::/0', '300.1.1.1', '10.0.0.0/x', '1.2.3.4/33']);
    expect(inNetworks(t.networks, '172.18.4.4')).toBe(true);
    expect(inNetworks(t.networks, '172.19.0.1')).toBe(false);
    expect(inNetworks(t.networks, 'fd00::9')).toBe(true);
    expect(parseTrustedProxies(undefined).invalid).toEqual([]);
  });

  it('without a trusted proxy the header means nothing', () => {
    expect(resolveClientIp('203.0.113.9', '1.1.1.1', trusts(''))).toBe('203.0.113.9');
    expect(resolveClientIp('::ffff:203.0.113.9', '1.1.1.1, 2.2.2.2', trusts('10.0.0.0/8'))).toBe('203.0.113.9');
  });

  it('behind a trusted proxy only what that proxy wrote counts', () => {
    const t = trusts('10.0.0.0/8');
    expect(resolveClientIp('10.0.0.2', '203.0.113.9', t)).toBe('203.0.113.9');
    // The visitor sent the first address themself; the proxy added the last one.
    expect(resolveClientIp('10.0.0.2', '1.1.1.1, 203.0.113.9', t)).toBe('203.0.113.9');
    expect(resolveClientIp('10.0.0.2', '1.1.1.1, 203.0.113.9, 10.0.0.3', t)).toBe('203.0.113.9');
    expect(resolveClientIp('10.0.0.2', '10.9.9.9, 203.0.113.9', t)).toBe('203.0.113.9');
    expect(resolveClientIp('10.0.0.2', '1.1.1.1, nonsense', t)).toBe('10.0.0.2');
    expect(resolveClientIp('10.0.0.2', '', t)).toBe('10.0.0.2');
    expect(resolveClientIp('10.0.0.2', undefined, t)).toBe('10.0.0.2');
    expect(resolveClientIp('10.0.0.2', '[2001:db8::1]:4711', t)).toBe('2001:db8::1');
    expect(resolveClientIp(undefined, '1.1.1.1', t)).toBeNull();
  });

  it('cleans addresses', () => {
    expect(cleanAddress('::ffff:1.2.3.4')).toBe('1.2.3.4');
    expect(cleanAddress('1.2.3.4:80')).toBe('1.2.3.4');
    expect(cleanAddress('fe80::1%eth0')).toBe('fe80::1');
    expect(cleanAddress('unknown')).toBeNull();
    expect(isPrivateAddress('172.18.0.1')).toBe(true);
    expect(isPrivateAddress('203.0.113.9')).toBe(false);
  });

  it('counts an IPv6 network of one subscriber as one visitor', () => {
    expect(addressKey('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(addressKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressKey('::1')).toBe('0:0:0:0::/64');
    expect(addressKey('1.2.3.4')).toBe('1.2.3.4');
    expect(addressKey(null)).toBe('unknown');
  });

  it('finds the gateway of a container network', () => {
    expect(parseGateway('Iface\tDestination\tGateway\tFlags\neth0\t00000000\t010012AC\t0003\neth0\t000012AC\t00000000\t0001')).toBe('172.18.0.1');
    expect(parseGateway('Iface\tDestination\tGateway\n')).toBeNull();
  });

  it('looks up a proxy by name, and again when it got another address', async () => {
    let address = '172.18.0.5';
    const trust = new ProxyTrust(parseTrustedProxies('caddy'), { host: async () => [address], gateway: async () => null });
    await trust.prepare('172.18.0.5', 100_000);
    expect(trust.trusts('172.18.0.5')).toBe(true);
    address = '172.18.0.9';
    await trust.prepare('172.18.0.9', 106_000);
    expect(trust.trusts('172.18.0.9')).toBe(true);
    // The old address may belong to another container by now.
    expect(trust.trusts('172.18.0.5')).toBe(false);
  });

  it('does not wait for a name server that does not answer', async () => {
    const trust = new ProxyTrust(parseTrustedProxies('caddy'), { host: () => new Promise(() => undefined), gateway: async () => null });
    const started = Date.now();
    await trust.prepare('172.18.0.5', 100_000);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(trust.trusts('172.18.0.5')).toBe(false);
  });

  it('a name that cannot be found trusts nobody', async () => {
    const trust = new ProxyTrust(parseTrustedProxies('caddy gateway'), { host: () => Promise.reject(new Error('ENOTFOUND')), gateway: () => Promise.reject(new Error('ENOENT')) });
    await trust.prepare('172.18.0.5', 100_000);
    expect(trust.trusts('172.18.0.5')).toBe(false);
  });
});
