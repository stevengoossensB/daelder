import { eq } from 'drizzle-orm';
import { type BookkeepingCountry } from '@/core/countries';
import { administrations } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError, notFound } from './context';
import { read } from './run';

/** Whose bookkeeping and VAT rules the administration follows (docs/beslissingen-belgie.md BE1). */
export async function countryOf(tx: Tx, administrationId: string): Promise<BookkeepingCountry> {
  const [row] = await tx.select({ country: administrations.bookkeepingCountry }).from(administrations).where(eq(administrations.id, administrationId));
  if (!row) throw notFound('Administratie');
  return row.country;
}

export async function getBookkeepingCountry(ctx: Ctx): Promise<BookkeepingCountry> {
  return read(ctx, (tx) => countryOf(tx, ctx.administrationId));
}

/** Refuses what only exists for the other country. `what` starts the sentence. */
export async function requireCountry(tx: Tx, ctx: Ctx, country: BookkeepingCountry, what: string): Promise<void> {
  if ((await countryOf(tx, ctx.administrationId)) !== country) {
    throw new ServiceError('validation', `${what} is er alleen voor een ${country === 'BE' ? 'Belgische' : 'Nederlandse'} administratie.`);
  }
}
