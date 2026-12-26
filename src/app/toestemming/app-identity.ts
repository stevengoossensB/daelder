// What identifies the app that asks for access. Everything here comes from the URL or from the
// client itself, so it is untrusted and only ever rendered as text.

export interface AppIdentity {
  /** The host of an http(s) client_id, otherwise the client_id as it is. */
  value: string;
  isHost: boolean;
}

export type Destination =
  | { kind: 'web'; host: string }
  | { kind: 'computer'; host: string }
  | { kind: 'device'; scheme: string }
  | { kind: 'unknown' };

function parse(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

const isWeb = (url: URL) => url.protocol === 'https:' || url.protocol === 'http:';

// URL normalises IPv4 notations, so a loopback address is always four numbers here.
const isLoopback = (hostname: string) => hostname === 'localhost' || hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(hostname);

export function appIdentity(clientId: string): AppIdentity {
  const url = parse(clientId);
  return url && isWeb(url) ? { value: url.host, isHost: true } : { value: clientId, isHost: false };
}

export function destination(redirectUri: string | null): Destination {
  const url = redirectUri ? parse(redirectUri) : null;
  if (!url) return { kind: 'unknown' };
  if (!isWeb(url)) return { kind: 'device', scheme: url.protocol };
  return { kind: isLoopback(url.hostname) ? 'computer' : 'web', host: url.host };
}
