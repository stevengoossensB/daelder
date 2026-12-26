import { and, eq, isNull, sql } from 'drizzle-orm';
import { appropriatesResult } from '@/core/legal-form-profiles';
import { formatEuro } from '@/core/money';
import { fiscalYearClosings, ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx } from './context';
import { loadProfile } from './legal-form';

/** What is left on Onverdeeld resultaat of a bv (B117), for the appropriation and for memoriaal entries that touch it. */

/** Later than any booking: the whole balance. */
export const ALWAYS = '9999-12-31';

/** The credit balance of an account on a date, without the closing entries of years after `y`. */
export async function creditOn(tx: Tx, ctx: Ctx, accountId: string, date: string, y: number): Promise<number> {
  const r = await tx.execute<{ s: string }>(sql`
    select coalesce(-sum(l.amount_cents), 0)::text as s
      from journal_lines l
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
      left join fiscal_year_closings c on c.administration_id = e.administration_id and c.id = e.fiscal_year_closing_id
     where l.administration_id = ${ctx.administrationId} and l.ledger_account_id = ${accountId}::uuid
       and e.date <= ${date}::date and coalesce(c.year, 0) <= ${y}`);
  const n = Number(r.rows[0]?.s ?? 0);
  return n === 0 ? 0 : n;
}

/** The closed years, oldest first. */
async function closedYears(tx: Tx, ctx: Ctx): Promise<number[]> {
  const rows = await tx.select({ year: fiscalYearClosings.year }).from(fiscalYearClosings).where(and(eq(fiscalYearClosings.administrationId, ctx.administrationId), isNull(fiscalYearClosings.reopenedAt)));
  return rows.map((r) => r.year).sort((x, y) => x - y);
}

/**
 * The later closed year this result has to be appropriated with, or null. Once something else than a closing is
 * booked on the account after the next year was closed, it cannot be told which year that was about: only the
 * latest year then gives the whole of what is left.
 */
export async function appropriateWith(tx: Tx, ctx: Ctx, accountId: string, y: number): Promise<number | null> {
  const latest = (await closedYears(tx, ctx)).at(-1);
  if (latest === undefined || latest <= y || (await creditOn(tx, ctx, accountId, ALWAYS, y)) === 0) return null;
  const r = await tx.execute<{ found: boolean }>(sql`
    select exists (
      select 1 from journal_lines l
        join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
       where l.administration_id = ${ctx.administrationId} and l.ledger_account_id = ${accountId}::uuid
         and e.fiscal_year_closing_id is null and e.date > ${`${y + 1}-12-31`}::date) as found`);
  return r.rows[0]?.found ? latest : null;
}

/**
 * A warning for a draft that takes another amount from Onverdeeld resultaat than is left there for one of the
 * closed years, or while such a year is reopened: the books changed after the draft was made, or the lines were
 * edited. Null when it fits.
 */
export async function appropriationWarning(tx: Tx, ctx: Ctx, date: string, lines: readonly { ledgerAccountId: string; amountCents: number }[]): Promise<{ code: string; message: string } | null> {
  if (!appropriatesResult(await loadProfile(tx, ctx.administrationId))) return null;
  const [account] = await tx.select({ id: ledgerAccounts.id, name: ledgerAccounts.name }).from(ledgerAccounts).where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), eq(ledgerAccounts.systemRole, 'equity')));
  const own = lines.filter((l) => l.ledgerAccountId === account?.id);
  if (!account || own.length === 0) return null;
  const closed = await closedYears(tx, ctx);
  const all = await tx.selectDistinct({ year: fiscalYearClosings.year }).from(fiscalYearClosings).where(eq(fiscalYearClosings.administrationId, ctx.administrationId));
  const reopened = all.map((r) => r.year).filter((y) => !closed.includes(y) && date > `${y}-12-31`).sort((x, y) => x - y)[0];
  if (reopened !== undefined) {
    return { code: 'result_year_reopened', message: `Boekjaar ${reopened} is heropend, dus het resultaat kan nog veranderen. Sluit dat jaar eerst opnieuw af en controleer dan of deze boeking op ${account.name} nog klopt.` };
  }
  const years = closed.filter((y) => date > `${y}-12-31`);
  if (years.length === 0) return null;
  const taken = own.reduce((sum, l) => sum + l.amountCents, 0);
  let left = 0;
  for (const y of years) {
    left = await creditOn(tx, ctx, account.id, ALWAYS, y);
    if (left === taken) return null;
  }
  return { code: 'unappropriated_result_differs', message: `Door deze boeking wordt het saldo van ${account.name} ${formatEuro(left - taken)}. Na een resultaatbestemming hoort dat nul te zijn. Controleer of het resultaat niet al is bestemd of daarna is gewijzigd.` };
}
