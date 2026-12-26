import { parseSharePercentage } from '@/core/partners';

/** Typed partners to what the services take; an unreadable percentage becomes NaN, which validatePartners refuses. */
export function partnersFromRows(rows: readonly { id?: string; name: string; percentage: string }[]) {
  return rows.map((r) => ({ ...(r.id ? { id: r.id } : {}), name: r.name.trim(), profitSharePpm: parseSharePercentage(r.percentage) ?? Number.NaN }));
}
