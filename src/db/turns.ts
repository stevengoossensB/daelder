import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Turns for work that shares something small, in memory: one container serves the app. At most `max` run at
 * the same time per key, the others wait in order.
 */
interface Line {
  active: number;
  waiting: (() => void)[];
}

// On globalThis: Next.js puts this module in the bundle of the pages and in that of the routes.
const g = globalThis as unknown as { __daelderTurns?: { lines: Map<string, Line>; holding: AsyncLocalStorage<true> } };
const state = (g.__daelderTurns ??= { lines: new Map(), holding: new AsyncLocalStorage() });

/** Too many are waiting already. */
export class BusyError extends Error {
  constructor() {
    super('Er lopen al te veel verzoeken tegelijk. Probeer het zo opnieuw.');
  }
}

/** More than a person or a program working in parallel needs. */
export const MAX_WAITING = 100;

/** Runs `fn` when there is a place for this key; refuses with BusyError when `maxWaiting` others wait already. */
export async function inTurn<T>(key: string, max: number, fn: () => Promise<T>, maxWaiting = MAX_WAITING): Promise<T> {
  const line = state.lines.get(key) ?? { active: 0, waiting: [] };
  if (line.active >= max && line.waiting.length >= maxWaiting) throw new BusyError();
  state.lines.set(key, line);
  // The one that is done hands its place to the next, so nobody gets in between.
  if (line.active >= max) await new Promise<void>((resolve) => line.waiting.push(resolve));
  else line.active++;
  try {
    return await fn();
  } finally {
    const next = line.waiting.shift();
    if (next) next();
    else if (--line.active === 0) state.lines.delete(key);
  }
}

/** Fewer than half of the pool (pools.ts), so one user or one administration cannot make the others wait. */
export const MAX_TRANSACTIONS = 4;
/** For all users together, so that the health check always finds a connection. */
export const MAX_ALL_TRANSACTIONS = 8;

/**
 * Runs a transaction when the user, the administration and the pool have a place, always taken in that order.
 * Inside another transaction it goes straight on. Only the line of the user needs a maximum: past it, a user
 * has at most four requests waiting.
 */
export function withPlace<T>(ctx: { userId: string; administrationId?: string }, fn: () => Promise<T>): Promise<T> {
  if (state.holding.getStore()) return fn();
  const run = () => inTurn('all', MAX_ALL_TRANSACTIONS, () => state.holding.run(true, fn), Infinity);
  const { administrationId } = ctx;
  return inTurn(`user:${ctx.userId}`, MAX_TRANSACTIONS, () => (administrationId ? inTurn(`administration:${administrationId.toLowerCase()}`, MAX_TRANSACTIONS, run, Infinity) : run()));
}

/** From this size on, a request waits for its turn before its body is read. */
export const LARGE_REQUEST_BYTES = 256 * 1024;

/**
 * For a request with a large body: at most four per user at the same time, so that the files of one user
 * cannot fill the memory. The others wait before they are read.
 */
export function inRequestTurn<T>(userId: string, headers: { length: string | null | undefined; chunked: boolean }, fn: () => Promise<T>): Promise<T> {
  if (!headers.chunked && Number(headers.length ?? 0) <= LARGE_REQUEST_BYTES) return fn();
  return inTurn(`request:${userId}`, 4, fn);
}
