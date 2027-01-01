import { sql } from 'drizzle-orm';
import { type PossibleDuplicate, possibleDuplicates } from '@/core/bank-duplicates';
import { type bankTransactions } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { type Ctx } from './context';

/**
 * Per transaction the other one it may be a duplicate of, oldest first: for one that is not booked (B231), and for one
 * that is booked while the other one is too (B241). `ids`: only for these.
 */
export async function loadPossibleDuplicates(tx: Tx, ctx: Ctx, ids?: readonly string[]): Promise<Map<string, PossibleDuplicate>> {
  if (ids?.length === 0) return new Map();
  const payment = sql`bank_account_id, booking_date, amount_cents`;
  const counting = sql`administration_id = ${ctx.administrationId} and duplicate_of_id is null`;
  // Without `ids` only the payments that can give a hint are loaded: from more than one file, and with different counter
  // accounts, because one that has an IBAN and one that has none always differ.
  const r = await tx.execute<{ id: string; import_id: string; bank_account_id: string; date: string; cents: string; iban: string | null; booked: boolean }>(sql`
    select id, import_id, bank_account_id, booking_date::text as date, amount_cents::text as cents, counterparty_iban as iban, journal_entry_id is not null as booked
      from bank_transactions
     where ${counting} and (${payment}) in (
       select ${payment} from bank_transactions
        where ${counting} ${ids ? sql`and id = any(${sql.param([...ids])}::uuid[])` : sql``}
        group by ${payment} ${ids ? sql`` : sql`having count(distinct import_id) > 1 and count(distinct coalesce(counterparty_iban, '')) > 1`})
     order by booking_date, id`);
  const hints = possibleDuplicates(
    r.rows.map((t) => ({ id: t.id, importId: t.import_id, bankAccountId: t.bank_account_id, bookingDate: t.date, amountCents: Number(t.cents), counterpartyIban: t.iban, booked: t.booked })),
  );
  return ids ? new Map(ids.flatMap((id) => (hints.has(id) ? [[id, hints.get(id)!]] : []))) : hints;
}

export interface DuplicateCandidate {
  id: string;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  description: string | null;
  booked: boolean;
  filename: string | null;
  sameFile: boolean;
}

/**
 * The transactions that the user can choose from to mark this one as a duplicate (B241): the same account, booking date
 * and amount, and not marked themselves. Empty when this one cannot be marked. Those from another file come first.
 */
export async function loadDuplicateCandidates(tx: Tx, ctx: Ctx, t: typeof bankTransactions.$inferSelect): Promise<DuplicateCandidate[]> {
  if (t.journalEntryId || t.duplicateOfId) return [];
  const r = await tx.execute<{ id: string; name: string | null; iban: string | null; description: string | null; booked: boolean; filename: string | null; same_file: boolean }>(sql`
    select o.id, o.counterparty_name as name, o.counterparty_iban as iban, o.description, o.journal_entry_id is not null as booked,
           d.original_filename as filename, o.import_id = ${t.importId}::uuid as same_file
      from bank_transactions o
      join bank_imports i on i.administration_id = o.administration_id and i.id = o.import_id
      left join documents d on d.administration_id = i.administration_id and d.id = i.document_id
     where o.administration_id = ${ctx.administrationId} and o.bank_account_id = ${t.bankAccountId}::uuid
       and o.booking_date = ${t.bookingDate}::date and o.amount_cents = ${t.amountCents}
       and o.duplicate_of_id is null and o.id <> ${t.id}::uuid
       and not exists (select 1 from bank_transactions p where p.administration_id = ${ctx.administrationId} and p.duplicate_of_id = ${t.id}::uuid)
     order by same_file, o.id
     limit 20`);
  return r.rows.map((o) => ({ id: o.id, counterpartyName: o.name, counterpartyIban: o.iban, description: o.description, booked: o.booked, filename: o.filename, sameFile: o.same_file }));
}
