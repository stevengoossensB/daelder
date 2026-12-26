import { and, eq, getTableColumns, gte, isNull, lte, sql } from 'drizzle-orm';
import type { DirectPayment } from '@/core/purchase-duplicates';
import { bankTransactions, contactIbans, periodLocks } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import type { Ctx } from './context';

/** Bank transactions booked as costs or revenue without a document, to compare with a document that comes in later (B71, B123). */

/** Which dates are closed. Without VAT on the booking a closed VAT quarter does not count. */
export async function closedPeriods(tx: Tx, ctx: Ctx): Promise<{ locks: number; isClosed: (date: string, hasVat?: boolean) => boolean }> {
  const locks = await tx
    .select({ kind: periodLocks.kind, startDate: periodLocks.startDate, endDate: periodLocks.endDate })
    .from(periodLocks)
    .where(and(eq(periodLocks.administrationId, ctx.administrationId), isNull(periodLocks.releasedAt)));
  return {
    locks: locks.length,
    // A closed fiscal year also closes everything before it (B75).
    isClosed: (date, hasVat = true) => locks.some((l) => (l.kind === 'full' ? date <= l.endDate : hasVat && l.startDate <= date && date <= l.endDate)),
  };
}

export async function ibansOf(tx: Tx, ctx: Ctx, contactId: string | null): Promise<string[]> {
  if (!contactId) return [];
  const rows = await tx.select({ iban: contactIbans.iban }).from(contactIbans).where(and(eq(contactIbans.administrationId, ctx.administrationId), eq(contactIbans.contactId, contactId)));
  return rows.map((r) => r.iban);
}

/**
 * The transactions in these dates whose current booking is on costs or on revenue. One that is matched to a
 * document, or booked as private, transfer or VAT payment, is not among them.
 */
export async function directlyBooked(tx: Tx, ctx: Ctx, side: 'costs' | 'revenue', from: string, to: string): Promise<(DirectPayment & { hasVat: boolean })[]> {
  const lines = sql`from journal_lines l where l.administration_id = ${ctx.administrationId} and l.entry_id = ${bankTransactions.journalEntryId}`;
  // Input VAT is rubric 5b, on costs and on assets.
  const vat = side === 'costs' ? sql`l.vat_rubric = '5b'` : sql`l.vat_component = 'vat' and l.vat_rubric <> '5b'`;
  const booked = side === 'costs' ? sql`(a.type = 'expense' or l.vat_rubric = '5b')` : sql`a.type = 'revenue'`;
  const rows = await tx
    .select({
      ...getTableColumns(bankTransactions),
      vatCents: sql<number>`(select coalesce(sum(l.amount_cents), 0)::int ${lines} and ${vat})`,
      hasVat: sql<boolean>`exists (select 1 ${lines} and l.vat_rubric is not null)`,
    })
    .from(bankTransactions)
    .where(
      and(
        eq(bankTransactions.administrationId, ctx.administrationId),
        gte(bankTransactions.bookingDate, from),
        lte(bankTransactions.bookingDate, to),
        sql`exists (select 1 from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
                     where l.administration_id = ${ctx.administrationId} and l.entry_id = ${bankTransactions.journalEntryId} and ${booked})`,
        sql`not exists (select 1 ${lines} and (l.purchase_document_id is not null or l.sales_invoice_id is not null))`,
      ),
    );
  return rows.map((t) => ({
    id: t.id,
    bookingDate: t.bookingDate,
    amountCents: t.amountCents,
    counterpartyName: t.counterpartyName,
    counterpartyIban: t.counterpartyIban,
    text: [t.description, t.paymentReference, t.endToEndId].filter(Boolean).join(' '),
    vatCents: t.vatCents,
    hasVat: t.hasVat,
  }));
}
