import { and, eq, sql } from 'drizzle-orm';
import { assertEntryDate } from '@/core/journal';
import { today } from '@/core/today';
import { type VatComponent, type VatTag } from '@/core/vat';
import { journalEntries, journalLines } from './schema/public';
import { type Tx } from './types';

export type JournalSourceType =
  | 'sales_invoice'
  | 'purchase_document'
  | 'bank_transaction'
  | 'private_payment'
  | 'manual'
  | 'vat_return'
  | 'year_close'
  | 'opening_balance'
  | 'ledger_import';

export interface StoredLineInput {
  ledgerAccountId: string;
  amountCents: number;
  description?: string | null;
  vatCodeId?: string | null;
  vatRubric?: VatTag | null;
  vatComponent?: VatComponent | null;
  contactId?: string | null;
  salesInvoiceId?: string | null;
  purchaseDocumentId?: string | null;
  /** The VAT id of `contactId` at the moment of booking, for a manual entry whose VAT code needs it. */
  customerVatId?: string | null;
}

/** Next number of a gapless sequence, row-locked in the caller's transaction. */
export async function nextNumber(tx: Tx, administrationId: string, kind: 'sales_invoice' | 'journal_entry', seriesKey: string): Promise<number> {
  const r = await tx.execute<{ value: number }>(sql`
    insert into number_sequences (administration_id, kind, series_key, next_value)
    values (${administrationId}, ${kind}, ${seriesKey}, 2)
    on conflict (administration_id, kind, series_key) do update set next_value = number_sequences.next_value + 1
    returning next_value - 1 as value`);
  const value = r.rows[0]?.value;
  if (value === undefined) throw new Error('number sequence returned nothing');
  return Number(value);
}

/** Inserts an entry and its lines; refuses a date before 2000 (B74) or over a year ahead (B121). Balance and locks are enforced by the database at commit. */
export async function insertJournalEntry(
  tx: Tx,
  administrationId: string,
  input: {
    date: string;
    vatDate?: string;
    description: string;
    sourceType: JournalSourceType;
    reversesEntryId?: string | null;
    salesInvoiceId?: string | null;
    purchaseDocumentId?: string | null;
    bankTransactionId?: string | null;
    manualEntryId?: string | null;
    vatReturnId?: string | null;
    fiscalYearClosingId?: string | null;
    ledgerImportId?: string | null;
    createdByUserId?: string | null;
    createdVia: 'ui' | 'mcp' | 'system';
    lines: readonly StoredLineInput[];
  },
): Promise<{ id: string; entryNo: number }> {
  const [original] = input.reversesEntryId
    ? await tx
        .select({ date: sql<string>`greatest(${journalEntries.date}, ${journalEntries.vatDate})::text` })
        .from(journalEntries)
        .where(and(eq(journalEntries.administrationId, administrationId), eq(journalEntries.id, input.reversesEntryId)))
    : [];
  assertEntryDate(input.date, today(), original?.date);
  if (input.vatDate) assertEntryDate(input.vatDate, today(), original?.date);
  // Period guard first (shared), before any row lock, so booking and closing cannot deadlock.
  await tx.execute(sql`select pg_advisory_xact_lock_shared(app.period_guard_key(${administrationId}::uuid))`);
  const entryNo = await nextNumber(tx, administrationId, 'journal_entry', 'all');
  const [entry] = await tx
    .insert(journalEntries)
    .values({
      administrationId,
      entryNo,
      date: input.date,
      vatDate: input.vatDate ?? input.date,
      description: input.description,
      sourceType: input.sourceType,
      reversesEntryId: input.reversesEntryId ?? null,
      salesInvoiceId: input.salesInvoiceId ?? null,
      purchaseDocumentId: input.purchaseDocumentId ?? null,
      bankTransactionId: input.bankTransactionId ?? null,
      manualEntryId: input.manualEntryId ?? null,
      vatReturnId: input.vatReturnId ?? null,
      fiscalYearClosingId: input.fiscalYearClosingId ?? null,
      ledgerImportId: input.ledgerImportId ?? null,
      createdByUserId: input.createdByUserId ?? null,
      createdVia: input.createdVia,
    })
    .returning({ id: journalEntries.id, entryNo: journalEntries.entryNo });
  if (!entry) throw new Error('journal entry insert returned nothing');
  const rows = input.lines.map((l, i) => ({
    administrationId,
    entryId: entry.id,
    lineNo: i + 1,
    ledgerAccountId: l.ledgerAccountId,
    amountCents: l.amountCents,
    description: l.description ?? null,
    vatCodeId: l.vatCodeId ?? null,
    vatRubric: l.vatRubric ?? null,
    vatComponent: l.vatComponent ?? null,
    contactId: l.contactId ?? null,
    salesInvoiceId: l.salesInvoiceId ?? null,
    purchaseDocumentId: l.purchaseDocumentId ?? null,
    customerVatId: l.customerVatId ?? null,
  }));
  if (rows.length === 0) throw new Error('journal entry without lines');
  // Postgres takes 65,535 values in one statement; the balance is checked at the end of the transaction.
  for (let i = 0; i < rows.length; i += 1000) await tx.insert(journalLines).values(rows.slice(i, i + 1000));
  return entry;
}
