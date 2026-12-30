import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { bankOfIban, guideFor, longDate } from '@/core/bank-guides';
import { belgianBankGuide } from '@/core/belgium/bank-guides';
import { belgianVatReturnDueDate, previousVatPeriod, vatPeriodName, vatPeriodOf } from '@/core/belgium/periods';
import { type BalanceCheck, type ImportedDays, type RoundImport, UPDATE_REMINDERS, type UpdateReminder, checkBalance, reminderDue, updatedThrough } from '@/core/bank-round';
import { quarterPeriod, vatReturnDueDate } from '@/core/reports';
import { addDays } from '@/core/sales-invoice';
import { today as todayInNl } from '@/core/today';
import { bankAccounts, bankImports, ledgerAccounts } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { countProposals, lockedThroughDate } from './bank';
import { type Ctx, ServiceError, notFound } from './context';
import { countryOf } from './country';
import { mutate, parseInput, read } from './run';
import { loadVatPeriod } from './vat-period';

/**
 * Bringing the bank up to date by hand (PLAN.md fase 23): per account until which day it is, how to download the rest
 * at that bank, and whether the balances connect. Nothing here books anything.
 */

const date = z.string().describe('JJJJ-MM-DD');
const vatReturnSchema = z.object({ year: z.number().int(), quarter: z.number().int(), dueDate: date, period: z.string().optional().describe('Alleen in België: de maand of het kwartaal van de aangifte.') });
const dueSchema = z.object({
  through: date.describe('De laatste dag van de maand of het kwartaal dat nog niet compleet is.'),
  vatReturn: vatReturnSchema.nullable().describe('De btw-aangifte die op deze transacties wacht, als het kwartaal nog open staat.'),
});

export const bankRoundAccountSchema = z.object({
  id: z.uuid(),
  iban: z.string(),
  name: z.string(),
  updatedThrough: date.nullable().describe('Tot en met welke dag de bank is bijgewerkt; null als er nog geen bestand is ingelezen.'),
  fileThrough: date.nullable().describe('De laatste dag van de ingelezen bestanden.'),
  missingDays: z.number().int().nullable().describe('Dagen tot en met gisteren die nog ontbreken.'),
  reminder: z.enum(UPDATE_REMINDERS),
  due: dueSchema.nullable().describe('Gevuld als het tijd is om bij te werken.'),
  balance: z
    .discriminatedUnion('status', [
      z.object({ status: z.literal('ok'), date, balanceCents: z.number().int() }),
      z.object({ status: z.literal('mismatch'), from: date, to: date, differenceCents: z.number().int() }),
      z.object({ status: z.literal('unknown') }),
    ])
    .describe('Of alles aansluit op de saldi van de bank. Bij mismatch is from t/m to de periode die opnieuw gedownload moet worden.'),
  unprocessedCount: z.number().int(),
  proposalCount: z.number().int().nullable().describe('Onverwerkte transacties met een voorstel (boekingsregel of open factuur of bon); null als het er te veel zijn om te tellen.'),
  guide: z.object({ name: z.string(), steps: z.array(z.string()), note: z.string().nullable(), url: z.string().nullable(), readable: z.boolean() }).describe('Hoe je het bestand bij deze bank downloadt.'),
});
export type BankRoundAccount = z.infer<typeof bankRoundAccountSchema>;

export const bankRoundSchema = z.object({ items: z.array(bankRoundAccountSchema) });

type AccountRow = typeof bankAccounts.$inferSelect;
type ImportRow = RoundImport & ImportedDays & { bankAccountId: string };

/** The day on which a file was imported, and whether everything in it was from before the start (see `ImportedDays`). */
const importedDays = {
  periodEnd: bankImports.periodEnd,
  importedOn: sql<string>`(${bankImports.createdAt} at time zone 'Europe/Amsterdam')::date::text`,
  onlyBefore: sql<boolean>`${bankImports.periodStart} = ${bankImports.periodEnd} and ${bankImports.skippedCount} > 0 and ${bankImports.insertedCount} + ${bankImports.duplicateCount} = 0`,
};

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

/** The accounts that are not archived, with their files. */
async function loadRound(tx: Tx, ctx: Ctx): Promise<{ accounts: AccountRow[]; importsOf: (id: string) => ImportRow[]; dueOf: (a: AccountRow) => BankRoundAccount['due']; belgian: boolean }> {
  const rows = await tx
    .select({ a: bankAccounts })
    .from(bankAccounts)
    .innerJoin(ledgerAccounts, and(eq(ledgerAccounts.administrationId, bankAccounts.administrationId), eq(ledgerAccounts.id, bankAccounts.ledgerAccountId)))
    .where(and(eq(bankAccounts.administrationId, ctx.administrationId), isNull(bankAccounts.archivedAt)))
    .orderBy(asc(ledgerAccounts.code));
  const imports = await tx
    .select({
      bankAccountId: bankImports.bankAccountId,
      ...importedDays,
      periodStart: bankImports.periodStart,
      openingBalanceCents: bankImports.openingBalanceCents,
      closingBalanceCents: bankImports.closingBalanceCents,
    })
    .from(bankImports)
    .where(eq(bankImports.administrationId, ctx.administrationId));
  const byAccount = groupBy(imports, (i) => i.bankAccountId);
  const importsOf = (id: string) => byAccount.get(id) ?? [];

  const lockedThrough = await lockedThroughDate(tx, ctx);
  const vatPeriod = await loadVatPeriod(tx, ctx.administrationId);
  const withVat = vatPeriod !== 'none';
  const belgian = (await countryOf(tx, ctx.administrationId)) === 'BE';
  const locks = await tx.execute<{ end_date: string }>(sql`
    select end_date::text from period_locks where administration_id = ${ctx.administrationId} and kind = 'vat' and released_at is null`);
  const vatClosed = new Set(locks.rows.map((l) => l.end_date));
  const today = todayInNl();
  const dueOf = (a: AccountRow): BankRoundAccount['due'] => {
    const through = updatedThrough(importsOf(a.id), a.confirmedThrough);
    const due = reminderDue({ updatedThrough: through, reminder: a.updateReminder as UpdateReminder, today });
    // Nothing can be added any more to a year that is closed or was imported.
    if (!due || (lockedThrough && lockedThrough >= due.through)) return null;
    if (belgian) {
      // Per month or per quarter, with the due dates of Belgium (BE85).
      const p = previousVatPeriod(vatPeriodOf(today, vatPeriod === 'month' ? 'month' : 'quarter'));
      const waits = withVat && through! < p.end && !vatClosed.has(p.end) && !(lockedThrough && lockedThrough >= p.end);
      return { through: due.through, vatReturn: waits ? { year: p.year, quarter: Math.ceil(Number(p.end.slice(5, 7)) / 3), dueDate: belgianVatReturnDueDate(p), period: vatPeriodName(p) } : null };
    }
    const q = due.quarter;
    const end = q && quarterPeriod(q.year, q.quarter).to;
    const waits = withVat && q && !vatClosed.has(end!) && !(lockedThrough && lockedThrough >= end!);
    return { through: due.through, vatReturn: waits ? { ...q, dueDate: vatReturnDueDate(q.year, q.quarter) } : null };
  };
  return { accounts: rows.map((r) => r.a), importsOf, dueOf, belgian };
}

export async function getBankRound(ctx: Ctx): Promise<{ items: BankRoundAccount[] }> {
  const { accounts, importsOf, dueOf, belgian, days, unprocessed } = await read(ctx, async (tx) => {
    const round = await loadRound(tx, ctx);
    const totals = await tx.execute<{ id: string; date: string; cents: string; open: number }>(sql`
      select bank_account_id as id, booking_date::text as date, sum(amount_cents)::text as cents,
             (count(*) filter (where journal_entry_id is null))::int as open
        from bank_transactions where administration_id = ${ctx.administrationId}
       group by bank_account_id, booking_date`);
    const days = groupBy(totals.rows, (r) => r.id);
    return { ...round, days, unprocessed: (id: string) => (days.get(id) ?? []).reduce((n, d) => n + d.open, 0) };
  });
  const proposals = await countProposals(ctx);
  const yesterday = addDays(todayInNl(), -1);
  const guide = (iban: string, from: string | null) => {
    const bank = bankOfIban(iban);
    return belgian && !bank ? belgianBankGuide(from) : guideFor(bank, from);
  };
  return {
    items: accounts.map((a) => {
      const files = importsOf(a.id);
      const through = updatedThrough(files, a.confirmedThrough);
      const fileThrough = updatedThrough(files, null);
      const balance: BalanceCheck = checkBalance(files, (days.get(a.id) ?? []).map((d) => ({ date: d.date, cents: Number(d.cents) })));
      return {
        id: a.id,
        iban: a.iban,
        name: a.name,
        updatedThrough: through,
        fileThrough,
        missingDays: through === null ? null : Math.max(0, Math.round((Date.parse(yesterday) - Date.parse(through)) / 86_400_000)),
        reminder: a.updateReminder as UpdateReminder,
        due: dueOf(a),
        balance,
        unprocessedCount: unprocessed(a.id),
        proposalCount: proposals ? (proposals.get(a.id) ?? 0) : null,
        // From the last day of the files: that day may not have been over, and too much does no harm. When something is
        // missing before that, from there.
        guide: guide(a.iban, balance.status === 'mismatch' ? balance.from : (fileThrough ?? a.importStartDate)),
      };
    }),
  };
}

/** For the dashboard: the accounts for which it is time, without the work of the whole round. */
export async function dueBankAccounts(ctx: Ctx): Promise<{ id: string; name: string; updatedThrough: string; due: NonNullable<BankRoundAccount['due']> }[]> {
  return read(ctx, async (tx) => {
    const { accounts, importsOf, dueOf } = await loadRound(tx, ctx);
    return accounts.flatMap((a) => {
      const due = dueOf(a);
      return due ? [{ id: a.id, name: a.name, updatedThrough: updatedThrough(importsOf(a.id), a.confirmedThrough)!, due }] : [];
    });
  });
}

export const confirmBankUpToDateInput = z.object({ bankAccountId: z.uuid(), through: z.iso.date().optional(), idempotencyKey: z.string().min(1).max(200).optional() }).strict();
export const confirmBankUpToDateSchema = z.object({ bankAccountId: z.uuid(), updatedThrough: date });

/**
 * "Nothing happened after the last file" (B219): a file of some banks ends at the last transaction, so only the user
 * knows. Up to and including yesterday at most, because today is not over.
 */
export async function confirmBankUpToDate(ctx: Ctx, input: z.input<typeof confirmBankUpToDateInput>): Promise<z.infer<typeof confirmBankUpToDateSchema>> {
  const { idempotencyKey, ...data } = parseInput(confirmBankUpToDateInput, input);
  return mutate(ctx, { action: 'bank_account.confirm_through', entityType: 'bank_account', input: data, idempotencyKey }, async (tx) => {
    const mine = and(eq(bankAccounts.administrationId, ctx.administrationId), eq(bankAccounts.id, data.bankAccountId));
    const [account] = await tx.select().from(bankAccounts).where(mine).for('update');
    if (!account) throw notFound('Bankrekening');
    if (account.archivedAt) throw new ServiceError('validation', 'Deze bankrekening is gearchiveerd.');
    const files = await tx
      .select(importedDays)
      .from(bankImports)
      .where(and(eq(bankImports.administrationId, ctx.administrationId), eq(bankImports.bankAccountId, account.id)));
    if (files.length === 0) throw new ServiceError('validation', 'Lees eerst een bankbestand van deze rekening in.');
    const yesterday = addDays(todayInNl(), -1);
    const through = data.through ?? yesterday;
    if (through > yesterday) throw new ServiceError('validation', 'Bevestigen kan t/m gisteren: vandaag is nog niet voorbij.');
    const now = updatedThrough(files, account.confirmedThrough)!;
    if (through < now) throw new ServiceError('validation', `De bank is al bijgewerkt t/m ${longDate(now)}.`);
    if (through > now) await tx.update(bankAccounts).set({ confirmedThrough: through }).where(mine);
    return { result: { bankAccountId: account.id, updatedThrough: through }, entityId: account.id, summary: { through } };
  });
}
