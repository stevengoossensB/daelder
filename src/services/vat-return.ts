import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { today } from '@/core/today';
import { RUBRICS } from '@/core/vat';
import { type VatClosingAccounts } from '@/core/vat-closing';
import { ledgerAccounts, vatReturns } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx, ServiceError } from './context';
import { missingAccount } from './legal-form';

/** What closing a VAT quarter (closing.ts) and closing a supplement over one (vat-supplement.ts) share. */

const amounts = z.object({ baseCents: z.number().int(), vatCents: z.number().int() });
const exactAndRounded = z.object({ exactCents: z.number().int(), roundedCents: z.number().int() });
export const vatReturnRubricsSchema = z.object({
  rubrics: z.record(z.enum(RUBRICS), z.object({ exact: amounts, rounded: amounts })),
  due5a: exactAndRounded,
  input5b: exactAndRounded,
  total: exactAndRounded,
});
/** Exact, per rubric: what the quarter itself and what the corrections on earlier quarters add (B251). */
export const vatReturnPartsSchema = z.record(z.enum(RUBRICS), z.object({ quarter: amounts, corrections: amounts }));

export type VatReturnRow = typeof vatReturns.$inferSelect;

/** What `rubrics` of a return or supplement holds. */
export function storedReturn(r: Pick<VatReturnRow, 'rubrics'>) {
  const { roundingCents, parts, ...vatReturn } = vatReturnRubricsSchema.extend({ roundingCents: z.number().int(), parts: vatReturnPartsSchema.optional() }).parse(r.rubrics);
  return { vatReturn, roundingCents, parts };
}

/** The return of the quarter that starts on this day: not a supplement, and not reopened. With `periodEnd` also a Belgian period, which can be a month. */
export async function findRegularReturn(tx: Tx, administrationId: string, periodStart: string, periodEnd?: string): Promise<VatReturnRow | undefined> {
  const [row] = await tx
    .select()
    .from(vatReturns)
    .where(and(eq(vatReturns.administrationId, administrationId), eq(vatReturns.periodStart, periodStart), periodEnd ? eq(vatReturns.periodEnd, periodEnd) : undefined, eq(vatReturns.kind, 'return'), isNull(vatReturns.reopenedAt)));
  return row;
}

/** A closing that was reopened since no longer answers a repeated call with the same idempotency key. */
export async function vatReturnCounts(tx: Tx, administrationId: string, r: { vatReturnId: string | null }): Promise<boolean> {
  const rows = await tx.select({ id: vatReturns.id }).from(vatReturns).where(and(eq(vatReturns.administrationId, administrationId), eq(vatReturns.id, r.vatReturnId!), isNull(vatReturns.reopenedAt)));
  return rows.length > 0;
}

/** Refuses a filing date on or before the last day of the quarter, and one after today. It is set once, so a typing error would stay. */
export function assertFilingDate(filedOn: string, periodEnd: string, kind: string): void {
  if (filedOn <= periodEnd) throw new ServiceError('validation', `De ${kind === 'supplement' ? 'suppletie' : 'aangifte'} kan pas na afloop van het kwartaal zijn ingediend.`);
  if (filedOn > today()) throw new ServiceError('validation', 'De indieningsdatum kan niet in de toekomst liggen.');
}

/** Holds off every booking of this administration until commit. First in a closing, before any row lock. */
export async function lockPeriods(tx: Tx): Promise<void> {
  await tx.execute(sql`select app.lock_periods_for_closing()`);
}

export async function systemAccount(tx: Tx, ctx: Ctx, role: string, name: string): Promise<string> {
  const [a] = await tx.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.systemRole, role)));
  if (!a) throw missingAccount(name, role !== 'equity');
  return a.id;
}

/** The accounts of the closing entry. */
export async function loadVatAccounts(tx: Tx, ctx: Ctx): Promise<VatClosingAccounts> {
  return {
    vatPayable: await systemAccount(tx, ctx, 'vat_payable', 'Te betalen btw'),
    vatReceivable: await systemAccount(tx, ctx, 'vat_receivable', 'Te vorderen btw'),
    vatSettlement: await systemAccount(tx, ctx, 'vat_settlement', 'Btw-afdracht'),
    vatRounding: await systemAccount(tx, ctx, 'vat_rounding', 'Afrondingsverschillen btw-aangifte'),
  };
}
