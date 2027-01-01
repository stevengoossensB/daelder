import { BusyError, inTurn } from '@/db/turns';
import { consume } from '@/lib/rate-limit';
import { type Ctx, ServiceError } from './context';

/** The largest file the app takes as a receipt or another document. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/** Counts one uploaded file of any kind for this user; refuses past the limit. */
export function limitUploads(ctx: Ctx): void {
  const wait = consume('uploadUser', ctx.userId);
  if (wait) throw new ServiceError('rate_limited', `Er zijn te veel bestanden achter elkaar geüpload. Probeer het over ${Math.ceil(wait / 60)} minuten opnieuw.`);
}

/** `inTurn` with an error that the user gets to see. */
export async function inUserTurn<T>(ctx: Ctx, name: string, max: number, fn: () => Promise<T>, maxWaiting?: number): Promise<T> {
  try {
    return await inTurn(`${name}:${ctx.userId}`, max, fn, maxWaiting);
  } catch (e) {
    if (e instanceof BusyError) throw new ServiceError('rate_limited', e.message);
    throw e;
  }
}

/** Reads and stores at most two files per user at a time: what was read stays in memory until it is stored. */
export function inUploadTurn<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  return inUserTurn(ctx, 'upload', 2, fn);
}
