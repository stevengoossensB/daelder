import { isIP } from 'node:net';
import { currentIp } from './client-ip';

/**
 * Limits on expensive or sensitive routes (PLAN.md fase 8), in memory: one container serves the app.
 * They are wide enough for normal use when all traffic seems to come from one address, as behind a proxy
 * that is not in TRUSTED_PROXIES. Like those of Better Auth they work in production only.
 */
export const LIMITS = {
  /** Opening a registration link and registering a passkey with it, per address. */
  registration: { max: 100, windowMs: 10 * 60_000 },
  /** Passwords and codes that are tried or asked for, per address. */
  password: { max: 100, windowMs: 10 * 60_000 },
  /**
   * Passwords tried for one account, whether that exists or not: by one visitor, by everybody together, and on a device
   * that the account remembers. Separate, so that a stranger who keeps guessing does not keep out the owner.
   */
  passwordAccountAddress: { max: 10, windowMs: 15 * 60_000 },
  passwordAccount: { max: 100, windowMs: 15 * 60_000 },
  passwordDevice: { max: 10, windowMs: 15 * 60_000 },
  /** Codes mailed for one account: to one visitor, and in a day. With 5 tries per code this makes guessing hopeless. */
  codeAccountAddress: { max: 5, windowMs: 15 * 60_000 },
  codeAccountDay: { max: 20, windowMs: 24 * 60 * 60_000 },
  /** Asking for a recovery link, per address, and links mailed for one account: by one visitor, and by everybody. */
  recovery: { max: 30, windowMs: 10 * 60_000 },
  recoveryAccountAddress: { max: 5, windowMs: 60 * 60_000 },
  recoveryAccount: { max: 15, windowMs: 60 * 60_000 },
  /** Everything under /api/auth, per address, on top of the limits per route of Better Auth. */
  auth: { max: 600, windowMs: 60_000 },
  /** Looking up MCP clients nobody has connected yet: per signed-in user, per address, and for all strangers together. */
  clientLookupUser: { max: 60, windowMs: 10 * 60_000 },
  clientLookupAddress: { max: 30, windowMs: 10 * 60_000 },
  clientLookupAnonymous: { max: 300, windowMs: 10 * 60_000 },
  /** Requests to /mcp, per address and before the token is checked. */
  mcpAddress: { max: 1200, windowMs: 60_000 },
  /** Requests to /mcp, per user. */
  mcpUser: { max: 600, windowMs: 60_000 },
  /** Requests to /api/uploads, per address. */
  uploadAddress: { max: 600, windowMs: 10 * 60_000 },
  /** Uploaded files of any kind, per user. */
  uploadUser: { max: 300, windowMs: 10 * 60_000 },
  /** Exports, per user: each one is kept, and one with all documents is large. */
  exportUser: { max: 30, windowMs: 60 * 60_000 },
  /** Large requests to a page (server actions), per address: each one costs a session lookup. */
  largeRequest: { max: 600, windowMs: 10 * 60_000 },
  /** Receipts read by the language model, per administration: these cost money. */
  extractionHour: { max: 300, windowMs: 60 * 60_000 },
  extractionDay: { max: 1000, windowMs: 24 * 60 * 60_000 },
  /** Testing the key of an AI provider, per administration. */
  aiConnection: { max: 20, windowMs: 10 * 60_000 },
  /** Asking the Peppol provider something for a screen, per administration. */
  peppol: { max: 120, windowMs: 10 * 60_000 },
  /** Signing in to a mail account, listing its folders and test mails, per administration. */
  mailConnection: { max: 30, windowMs: 10 * 60_000 },
  /** Looking in the mailbox with purchase invoices, per administration. */
  mailCollect: { max: 20, windowMs: 10 * 60_000 },
} as const;
export type LimitName = keyof typeof LIMITS;

const MAX_ENTRIES = 50_000;

interface Entry {
  count: number;
  resetAt: number;
}

interface State {
  entries: Map<string, Entry>;
  enabled?: boolean;
}

const g = globalThis as unknown as { __daelderLimits?: State };
const state = (): State => (g.__daelderLimits ??= { entries: new Map() });

export function setRateLimitsForTests(enabled: boolean | undefined): void {
  g.__daelderLimits = { entries: new Map(), enabled };
}

function enabled(): boolean {
  return state().enabled ?? process.env.NODE_ENV === 'production';
}

/** Makes room: first what has expired, then the oldest entries. */
function prune(entries: Map<string, Entry>, now: number): void {
  for (const [k, e] of entries) if (e.resetAt <= now) entries.delete(k);
  for (const k of entries.keys()) {
    if (entries.size < MAX_ENTRIES) break;
    entries.delete(k);
  }
}

/** Counts one use. Returns 0 when it is allowed, otherwise the number of seconds until it is again. */
export function consume(name: LimitName, key: string, now = Date.now()): number {
  if (!enabled()) return 0;
  const { max, windowMs } = LIMITS[name];
  const { entries } = state();
  const id = `${name}|${key}`;
  const entry = entries.get(id);
  if (!entry || entry.resetAt <= now) {
    if (entries.size >= MAX_ENTRIES) prune(entries, now);
    entries.delete(id);
    entries.set(id, { count: 1, resetAt: now + windowMs });
    return 0;
  }
  if (entry.count >= max) return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  entry.count += 1;
  return 0;
}

/** One subscriber has a whole /64 of IPv6 addresses, so those count as one. Unknown addresses share one key. */
export function addressKey(ip: string | null): string {
  if (!ip) return 'unknown';
  if (isIP(ip) !== 6) return ip;
  const [left = '', right] = ip.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const groups = right === undefined ? head : [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  return `${groups.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** Per address of the visitor, and with `key` for that key only. */
export const consumeForAddress = (name: LimitName, key?: string) => consume(name, `${key ? `${key}|` : ''}${addressKey(currentIp())}`);

/** Starts counting again for a key, whatever visitors it was counted for. */
export function clearLimit(name: LimitName, key: string): void {
  const id = `${name}|${key}`;
  for (const k of state().entries.keys()) if (k === id || k.startsWith(`${id}|`)) state().entries.delete(k);
}

export function tooManyRequests(retryAfter: number, body: unknown = { error: 'Te veel verzoeken. Probeer het later opnieuw.' }): Response {
  return Response.json(body, { status: 429, headers: { 'retry-after': String(retryAfter) } });
}
