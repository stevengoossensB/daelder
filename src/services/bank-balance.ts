import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type LedgerComparison, type RoundImport, compareWithLedger, ledgerAdvice } from '@/core/bank-round';
import { today } from '@/core/today';
import { bankAccounts, bankImports, ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { bookkeepingStart } from './closing';
import { type Ctx } from './context';

/**
 * The balance of the bank against that of its ledger account (B230), for the bank round and for closing a period.
 * Only a signal: nothing here books or blocks anything.
 */

const cents = z.number().int();

/** What a user needs to find where a difference comes from. */
export const differenceCauseShape = {
  since: z.enum(['start', 'later']).describe('start: het verschil was er al op firstDay, dus het beginsaldo klopt niet of transacties van daarvoor ontbreken. later: het ontstond daarna.'),
  firstDay: z.string().describe('De eerste dag die te vergelijken is: van het oudste bankbestand, of van de beginbalans als die later is.'),
  advice: z.string().describe('Wat de gebruiker kan doen.'),
};

export const periodBankBalanceSchema = z.object({
  bankAccountId: z.uuid(),
  iban: z.string(),
  name: z.string(),
  archived: z.boolean(),
  date: z.string().describe('De laatste dag van de periode.'),
  ledgerCents: cents.describe('Saldo van de grootboekrekening van deze bankrekening.'),
  unbookedCents: cents.describe('Ingelezen transacties t/m die dag die nog niet zijn geboekt.'),
  bankCents: cents.nullable().describe('Saldo volgens de ingelezen bankbestanden; null als dat niet bekend is. Vergelijk ledgerCents dan met het bankafschrift.'),
  differenceCents: cents.nullable().describe('bankCents min ledgerCents min unbookedCents.'),
  cause: z.object(differenceCauseShape).nullable().describe('Alleen bij een verschil.'),
});
export type PeriodBankBalance = z.infer<typeof periodBankBalanceSchema>;

export interface BankDay {
  date: string;
  cents: number;
  unbookedCents: number;
  unbookedCount: number;
}

export interface BankBooks {
  /** The stored transactions of a bank account per day, without the duplicates (B231). */
  daysOf: (bankAccountId: string) => BankDay[];
  /** Null for a day before the bookkeeping starts: there is nothing to compare with yet. */
  compare: (bankAccountId: string, imports: readonly RoundImport[], date: string) => LedgerComparison | null;
  causeOf: (c: LedgerComparison) => PeriodBankBalance['cause'];
}

function groupById<T extends { id: string }>(rows: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.id);
    if (group) group.push(row);
    else groups.set(row.id, [row]);
  }
  return groups;
}

/** Everything stored and booked on the bank accounts, per day. */
export async function loadBankBooks(tx: Tx, ctx: Ctx): Promise<BankBooks> {
  const stored = await tx.execute<{ id: string; date: string; cents: string; unbooked: string; open: number }>(sql`
    select bank_account_id as id, booking_date::text as date, sum(amount_cents)::text as cents,
           coalesce(sum(amount_cents) filter (where journal_entry_id is null), 0)::text as unbooked,
           (count(*) filter (where journal_entry_id is null))::int as open
      from bank_transactions where administration_id = ${ctx.administrationId} and duplicate_of_id is null
     group by bank_account_id, booking_date`);
  const booked = await tx.execute<{ id: string; date: string; cents: string }>(sql`
    select b.id, e.date::text as date, sum(l.amount_cents)::text as cents
      from bank_accounts b
      join journal_lines l on l.administration_id = b.administration_id and l.ledger_account_id = b.ledger_account_id
      join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
     where b.administration_id = ${ctx.administrationId}
     group by b.id, e.date`);
  const start = await tx.execute<{ d: string | null }>(sql`
    select (max(period_end) + 1)::text as d from ledger_imports where administration_id = ${ctx.administrationId}`);
  const startedOn = start.rows[0]?.d ?? null;
  const booksFrom = await bookkeepingStart(tx, ctx);
  const days = groupById(stored.rows.map((r) => ({ id: r.id, date: r.date, cents: Number(r.cents), unbookedCents: Number(r.unbooked), unbookedCount: r.open })));
  const ledger = groupById(booked.rows.map((r) => ({ id: r.id, date: r.date, cents: Number(r.cents) })));
  const daysOf = (id: string) => days.get(id) ?? [];
  return {
    daysOf,
    compare: (id, imports, date) => (booksFrom !== null && date < booksFrom ? null : compareWithLedger({ imports, days: daysOf(id), ledger: ledger.get(id) ?? [], date, startedOn })),
    causeOf: ({ since, firstDay }) => (since && firstDay ? { since, firstDay, advice: ledgerAdvice({ since, firstDay, startedOn }) } : null),
  };
}

/**
 * Per bank account, also an archived one, the balances at the end of a period. Empty for a period that is not over
 * or that ends before the bookkeeping starts. An account without anything up to that day is left out.
 */
export async function loadPeriodBankBalances(tx: Tx, ctx: Ctx): Promise<(periodEnd: string) => PeriodBankBalance[]> {
  const accounts = await tx
    .select({ id: bankAccounts.id, iban: bankAccounts.iban, name: bankAccounts.name, archivedAt: bankAccounts.archivedAt })
    .from(bankAccounts)
    .innerJoin(ledgerAccounts, and(eq(ledgerAccounts.administrationId, bankAccounts.administrationId), eq(ledgerAccounts.id, bankAccounts.ledgerAccountId)))
    .where(eq(bankAccounts.administrationId, ctx.administrationId))
    .orderBy(asc(ledgerAccounts.code));
  if (accounts.length === 0) return () => [];
  const imports = groupById(
    await tx
      .select({ id: bankImports.bankAccountId, periodStart: bankImports.periodStart, periodEnd: bankImports.periodEnd, openingBalanceCents: bankImports.openingBalanceCents, closingBalanceCents: bankImports.closingBalanceCents })
      .from(bankImports)
      .where(eq(bankImports.administrationId, ctx.administrationId)),
  );
  const books = await loadBankBooks(tx, ctx);
  const now = today();
  return (periodEnd) => {
    if (periodEnd >= now) return [];
    return accounts.flatMap((a) => {
      const files = imports.get(a.id) ?? [];
      const c = books.compare(a.id, files, periodEnd);
      const used = c && (c.ledgerCents !== 0 || !!c.bankCents || files.some((f) => f.periodStart <= periodEnd) || books.daysOf(a.id).some((d) => d.date <= periodEnd));
      if (!c || !used) return [];
      const { date, ledgerCents, unbookedCents, bankCents, differenceCents } = c;
      return [{ bankAccountId: a.id, iban: a.iban, name: a.name, archived: a.archivedAt !== null, date, ledgerCents, unbookedCents, bankCents, differenceCents, cause: books.causeOf(c) }];
    });
  };
}
