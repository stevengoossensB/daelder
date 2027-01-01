import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CLEARING_ROLES, clearingNotice } from '@/core/clearing-balance';
import { today } from '@/core/today';
import { journalEntries, journalLines, ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { bookkeepingStart } from './closing';
import { type Ctx } from './context';

export const clearingBalanceSchema = z.object({
  ledgerAccountId: z.uuid(),
  code: z.string(),
  name: z.string(),
  role: z.enum(CLEARING_ROLES).describe('transfers: Kruisposten. suspense: Vraagposten.'),
  date: z.string().describe('De laatste dag van de periode.'),
  balanceCents: z.number().int().describe('Positief: debet. Negatief: credit.'),
  message: z.string().describe('Wat het saldo betekent en wat de gebruiker kan nakijken.'),
});
export type ClearingBalance = z.infer<typeof clearingBalanceSchema>;

/**
 * What stays on Kruisposten and Vraagposten at the end of a period (B247). Empty for a period that is not over or that
 * ends before the bookkeeping starts. Only a signal: a balance can be right, and it does not hold up closing.
 */
export async function loadClearingBalances(tx: Tx, ctx: Ctx): Promise<(periodEnd: string) => ClearingBalance[]> {
  const rows = await tx
    .select({ ledgerAccountId: ledgerAccounts.id, code: ledgerAccounts.code, name: ledgerAccounts.name, role: ledgerAccounts.systemRole, date: journalEntries.date, cents: sql<string>`sum(${journalLines.amountCents})::text` })
    .from(ledgerAccounts)
    .innerJoin(journalLines, and(eq(journalLines.administrationId, ledgerAccounts.administrationId), eq(journalLines.ledgerAccountId, ledgerAccounts.id)))
    .innerJoin(journalEntries, and(eq(journalEntries.administrationId, journalLines.administrationId), eq(journalEntries.id, journalLines.entryId)))
    .where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), inArray(ledgerAccounts.systemRole, [...CLEARING_ROLES])))
    .groupBy(ledgerAccounts.id, ledgerAccounts.code, ledgerAccounts.name, ledgerAccounts.systemRole, journalEntries.date)
    .orderBy(asc(ledgerAccounts.code));
  if (rows.length === 0) return () => [];
  const booksFrom = await bookkeepingStart(tx, ctx);
  const now = today();
  return (periodEnd) => {
    if (periodEnd >= now || (booksFrom !== null && periodEnd < booksFrom)) return [];
    return [...new Map(rows.map((r) => [r.ledgerAccountId, r])).values()].flatMap(({ ledgerAccountId, code, name, role }) => {
      const balanceCents = rows.reduce((sum, r) => (r.ledgerAccountId === ledgerAccountId && r.date <= periodEnd ? sum + Number(r.cents) : sum), 0);
      const message = clearingNotice({ role, name, balanceCents, date: periodEnd });
      return message ? [{ ledgerAccountId, code, name, role: role as ClearingBalance['role'], date: periodEnd, balanceCents, message }] : [];
    });
  };
}
