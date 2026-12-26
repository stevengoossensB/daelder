import { z } from 'zod';
import { FIRST_ENTRY_YEAR } from '@/core/journal';
import { isIsoDate } from '@/core/sales-invoice';

/**
 * Values from the query string of a page. Anyone can change an address, so a value that a service or
 * the database would refuse counts as absent and the page shows as usual.
 */

export type SearchParams = Record<string, string | string[] | undefined>;

/** The last year the services that close a period accept. */
const LAST_YEAR = 2999;

/** The first value of a parameter, trimmed; undefined when empty. */
export function param(p: SearchParams, key: string): string | undefined {
  const v = p[key];
  const s = (Array.isArray(v) ? v[0] : v)?.trim();
  return s ? s : undefined;
}

/** A cursor or reference that is the id of a row. */
export function uuidParam(p: SearchParams, key = 'cursor'): string | undefined {
  const v = param(p, key);
  return v && z.uuid().safeParse(v).success ? v : undefined;
}

/** A cursor that is a number (an entry number or an offset), with at most `digits` digits. */
export function numberParam(p: SearchParams, key = 'cursor', digits = 9): string | undefined {
  const v = param(p, key);
  return v && v.length <= digits && /^\d+$/.test(v) ? v : undefined;
}

/** A date that exists, from 1900 on. */
export function dateParam(p: SearchParams, key: string): string | undefined {
  const v = param(p, key);
  return v && isIsoDate(v) && v >= '1900-01-01' ? v : undefined;
}

export function yearParam(p: SearchParams, key = 'jaar'): number | undefined {
  const v = Number(param(p, key));
  return Number.isInteger(v) && v >= FIRST_ENTRY_YEAR && v <= LAST_YEAR ? v : undefined;
}

/** Search text, without NUL characters (the database refuses them) and no longer than a service takes. */
export function searchParam(p: SearchParams, key = 'q'): string | undefined {
  const v = param(p, key)?.replaceAll('\u0000', '').slice(0, 100).trim();
  return v ? v : undefined;
}
