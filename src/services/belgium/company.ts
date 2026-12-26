import { eq } from 'drizzle-orm';
import { administrations } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError } from '../context';
import { requireCountry } from '../country';

/** The administration, when it is a Belgian company: only a company files annual accounts and a corporate tax return. */
export async function requireBelgianCompany(tx: Tx, ctx: Ctx, what: string): Promise<typeof administrations.$inferSelect> {
  await requireCountry(tx, ctx, 'BE', what);
  const [a] = await tx.select().from(administrations).where(eq(administrations.id, ctx.administrationId));
  if (a?.legalForm !== 'company') throw new ServiceError('validation', `${what} is er alleen voor een vennootschap.`);
  return a;
}
