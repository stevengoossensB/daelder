import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { validateJournalLines } from '@/core/journal';
import { isVatTransfer } from '@/core/manual-entry';
import { isVatAccountForRubric } from '@/core/belgium/vat-validation';
import { VAT_TAGS, type VatCodeDef, isDutchRubric } from '@/core/vat';
import { isRubricAllowed } from '@/core/vat-validation';
import { type JournalSourceType, insertJournalEntry } from '@/db/journal-store';
import { journalEntries, journalLines, ledgerAccounts, vatCodes } from '@/db/schema/public';
import { type Tx } from '@/db/types';
import { checkAdvanceLines } from './advances';
import { type Ctx, ServiceError, notFound } from './context';
import { reversalOf, vatOfEntry } from './reversals';
import { mutate, parseInput, read } from './run';
import { userNames } from './user-names';
import { type QuarterRef, placeReversal, quarterRef, recordVatCorrection } from './vat-corrections';

const lineInput = z
  .object({
    ledgerAccountId: z.uuid(),
    amountCents: z.number().int().refine((n) => n !== 0 && Number.isSafeInteger(n), 'Bedrag moet een geheel aantal centen zijn en niet 0'),
    description: z.string().max(500).nullable().optional(),
    vatCodeId: z.uuid().nullable().optional(),
    vatRubric: z.enum(VAT_TAGS).nullable().optional(),
    vatComponent: z.enum(['base', 'vat']).nullable().optional(),
  })
  .strict();

export const postJournalEntryInput = z
  .object({
    date: z.iso.date(),
    vatDate: z.iso.date().optional(),
    description: z.string().trim().min(1).max(500),
    lines: z.array(lineInput).min(2).max(500),
    idempotencyKey: z.string().min(1).max(200).optional(),
  })
  .strict();

export const journalEntrySchema = z.object({
  id: z.uuid(),
  entryNo: z.number().int(),
  date: z.string(),
  vatDate: z.string(),
  description: z.string(),
  sourceType: z.string(),
  reversesEntryId: z.uuid().nullable(),
  createdVia: z.string(),
  /** Who booked it; only from getJournalEntry. */
  createdByName: z.string().nullable().optional(),
  lines: z.array(
    z.object({
      lineNo: z.number().int(),
      ledgerAccountId: z.uuid(),
      amountCents: z.number().int(),
      description: z.string().nullable(),
      vatCodeId: z.uuid().nullable(),
      vatRubric: z.string().nullable(),
      vatComponent: z.string().nullable(),
    }),
  ),
});
export type JournalEntry = z.infer<typeof journalEntrySchema>;

/** Books a balanced journal entry (memoriaal-style, source "manual"). */
export async function postJournalEntry(ctx: Ctx, input: z.input<typeof postJournalEntryInput>): Promise<{ id: string; entryNo: number }> {
  const { idempotencyKey, ...data } = parseInput(postJournalEntryInput, input);
  const errors = validateJournalLines(data.lines.map((l) => ({ accountId: l.ledgerAccountId, amountCents: l.amountCents, vatCode: l.vatCodeId, vatRubric: l.vatRubric, vatComponent: l.vatComponent })));
  if (errors.length > 0) throw new ServiceError('validation', 'De journaalpost is niet in balans of onvolledig.', errors);
  return mutate(ctx, { action: 'journal_entry.post', entityType: 'journal_entry', input: data, idempotencyKey }, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(app.period_guard_key(${ctx.administrationId}::uuid))`);
    const codeIds = [...new Set(data.lines.flatMap((l) => (l.vatCodeId ? [l.vatCodeId] : [])))];
    const codes = codeIds.length
      ? await tx.select().from(vatCodes).where(and(eq(vatCodes.administrationId, ctx.administrationId), inArray(vatCodes.id, codeIds)))
      : [];
    for (const l of data.lines) {
      if (!l.vatRubric || !l.vatComponent) continue;
      const def = codes.find((c) => c.id === l.vatCodeId);
      if (!def || !isRubricAllowed(def as unknown as VatCodeDef, l.vatRubric, l.vatComponent)) {
        throw new ServiceError('validation', 'De rubriek hoort niet bij de btw-code van de regel.', { line: l });
      }
    }
    // The reverse holds too (B38): a line on a VAT account carries its VAT rubric, unless the whole entry
    // is a VAT transfer between the VAT accounts and Btw-afdracht. Otherwise the VAT accounts would no
    // longer match the returns.
    const roleRows = await tx
      .select({ id: ledgerAccounts.id, systemRole: ledgerAccounts.systemRole })
      .from(ledgerAccounts)
      .where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), inArray(ledgerAccounts.id, [...new Set(data.lines.map((l) => l.ledgerAccountId))])));
    const roleOf = (id: string) => roleRows.find((r) => r.id === id)?.systemRole ?? null;
    const transfer = isVatTransfer(data.lines.map((l) => ({ systemRole: roleOf(l.ledgerAccountId), hasVat: !!(l.vatCodeId || l.vatRubric) })));
    if (!transfer) {
      for (const l of data.lines) {
        const role = roleOf(l.ledgerAccountId);
        if ((role === 'vat_payable' || role === 'vat_receivable') && l.vatComponent !== 'vat') {
          throw new ServiceError('validation', 'Een regel op Te betalen of Te vorderen btw heeft een btw-rubriek nodig, behalve bij een overboeking tussen de btw-rekeningen.', { line: l });
        }
      }
    }
    // VAT amounts belong on the VAT accounts: 5b on VAT receivable, VAT due on VAT payable (Belgium: BE3).
    const vatLines = data.lines.filter((l) => l.vatComponent === 'vat');
    if (vatLines.length) {
      const roles = await tx
        .select({ id: ledgerAccounts.id, systemRole: ledgerAccounts.systemRole })
        .from(ledgerAccounts)
        .where(and(eq(ledgerAccounts.administrationId, ctx.administrationId), inArray(ledgerAccounts.id, vatLines.map((l) => l.ledgerAccountId))));
      for (const l of vatLines) {
        const role = roles.find((r) => r.id === l.ledgerAccountId)?.systemRole;
        if (!isDutchRubric(l.vatRubric!)) {
          if (isVatAccountForRubric(role ?? null, l.vatRubric!)) continue;
          throw new ServiceError('validation', `Een btw-bedrag met label ${l.vatRubric} hoort op de rekening ${l.vatRubric === '59' || l.vatRubric === '63' ? 'Terugvorderbare btw' : 'Verschuldigde btw'}.`, { line: l });
        }
        const expected = l.vatRubric === '5b' ? 'vat_receivable' : 'vat_payable';
        if (role !== expected) throw new ServiceError('validation', `Een btw-bedrag in rubriek ${l.vatRubric} hoort op de rekening ${expected === 'vat_receivable' ? 'Te vorderen btw' : 'Te betalen btw'}.`, { line: l });
      }
    }
    await checkAdvanceLines(tx, ctx, data.date, data.lines);
    const entry = await insertJournalEntry(tx, ctx.administrationId, {
      ...data,
      sourceType: 'manual',
      createdByUserId: ctx.userId,
      createdVia: ctx.source,
    });
    return { result: entry, entityId: entry.id, summary: { entryNo: entry.entryNo, lines: data.lines.length } };
  });
}

type EntryRow = typeof journalEntries.$inferSelect;

/**
 * Books the reversal of `original` inside the caller's transaction: same lines with opposite sign,
 * dated in an open period (the database refuses a closed one). VAT for a return goes out of the quarter it
 * is in, or when that takes no VAT any more, out of the quarter of `date` (B242). When the return of that quarter is
 * closed in the app, the reversal is a correction on it and refuses until `vatCorrection` is given (B254). Refuses source
 * types that have their own correction path, closing entries, imported history and an entry that is already reversed.
 */
export async function bookReversal(
  tx: Tx,
  ctx: Ctx,
  original: EntryRow,
  { date, description, vatCorrection }: { date: string; description?: string; vatCorrection?: boolean },
): Promise<{ id: string; entryNo: number; correctsQuarter: QuarterRef | null }> {
  if (date < original.date) throw new ServiceError('validation', 'Een tegenboeking kan niet eerder gedateerd zijn dan de oorspronkelijke boeking.');
  if (original.reversesEntryId) throw new ServiceError('validation', 'Een tegenboeking kan niet zelf worden tegengeboekt.');
  if (original.sourceType === 'sales_invoice') throw new ServiceError('validation', 'Corrigeer een verkoopfactuur met een creditfactuur.');
  if (original.sourceType === 'purchase_document') throw new ServiceError('validation', 'Boek een inkoopstuk tegen via het inkoopstuk zelf; dan volgt een nieuw concept.');
  if (original.sourceType === 'bank_transaction') throw new ServiceError('validation', 'Boek een banktransactie tegen via de transactie zelf; dan is ze weer onverwerkt.');
  if (original.sourceType === 'vat_return' || original.sourceType === 'year_close') throw new ServiceError('validation', 'Een afsluitboeking kan niet worden tegengeboekt; de periode is afgesloten.');
  if (original.sourceType === 'opening_balance' || original.sourceType === 'ledger_import' || original.ledgerImportId) {
    throw new ServiceError('validation', 'Geïmporteerde historie is alleen-lezen; corrigeer met een memoriaalboeking in een open periode.');
  }
  const [already] = await tx
    .select({ entryNo: journalEntries.entryNo })
    .from(journalEntries)
    .where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.reversesEntryId, original.id)));
  if (already) throw new ServiceError('conflict', `Deze boeking is al tegengeboekt (boeking ${already.entryNo}).`);
  const lines = await tx.select().from(journalLines).where(and(eq(journalLines.administrationId, ctx.administrationId), eq(journalLines.entryId, original.id))).orderBy(asc(journalLines.lineNo));
  await checkAdvanceLines(tx, ctx, date, lines.map((l) => ({ ...l, amountCents: -l.amountCents })), { reversal: true });
  const { vatDate } = await reversalOf(tx, ctx, original, 'boeking');
  const hasVat = (await vatOfEntry(tx, ctx, original.id)) === 'return';
  const placement = await placeReversal(tx, ctx, { original, hasVat, vatDate: vatDate ?? date, bookingDate: date, vatCorrection });
  const entry = await insertJournalEntry(tx, ctx.administrationId, {
    date,
    vatDate: placement.vatDate,
    description: description ?? `Tegenboeking van boeking ${original.entryNo}`,
    sourceType: original.sourceType as JournalSourceType,
    reversesEntryId: original.id,
    purchaseDocumentId: original.purchaseDocumentId,
    manualEntryId: original.manualEntryId,
    createdByUserId: ctx.userId,
    createdVia: ctx.source,
    lines: lines.map((l) => ({
      ledgerAccountId: l.ledgerAccountId,
      amountCents: -l.amountCents,
      description: l.description,
      vatCodeId: l.vatCodeId,
      vatRubric: l.vatRubric as (typeof VAT_TAGS)[number] | null,
      vatComponent: l.vatComponent as 'base' | 'vat' | null,
      contactId: l.contactId,
      salesInvoiceId: l.salesInvoiceId,
      purchaseDocumentId: l.purchaseDocumentId,
      customerVatId: l.customerVatId,
    })),
  });
  await recordVatCorrection(tx, ctx, { entryId: entry.id, placement, lines });
  return { ...entry, correctsQuarter: placement.corrects && quarterRef(placement.corrects) };
}

/** Books the reversal of an entry: same lines with opposite sign, dated in an open period. See `bookReversal` for `vatCorrection`. */
export async function reverseJournalEntry(
  ctx: Ctx,
  input: { entryId: string; date: string; description?: string; vatCorrection?: boolean; idempotencyKey?: string },
): Promise<{ id: string; entryNo: number }> {
  const { idempotencyKey, vatCorrection, ...data } = parseInput(
    z.object({ entryId: z.uuid(), date: z.iso.date(), description: z.string().trim().min(1).max(500).optional(), vatCorrection: z.boolean().optional(), idempotencyKey: z.string().min(1).max(200).optional() }).strict(),
    input,
  );
  return mutate(ctx, { action: 'journal_entry.reverse', entityType: 'journal_entry', input: { ...data, vatCorrection: vatCorrection || undefined }, idempotencyKey }, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(app.period_guard_key(${ctx.administrationId}::uuid))`);
    const [original] = await tx.select().from(journalEntries).where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.id, data.entryId)));
    if (!original) throw notFound('Journaalpost');
    const { correctsQuarter, ...entry } = await bookReversal(tx, ctx, original, { date: data.date, description: data.description, vatCorrection });
    return { result: entry, entityId: entry.id, summary: { reverses: original.id, entryNo: entry.entryNo, ...(correctsQuarter ? { correctsQuarter } : {}) } };
  });
}

export async function getJournalEntry(ctx: Ctx, id: string): Promise<JournalEntry> {
  return read(ctx, async (tx) => {
    const [e] = await tx.select().from(journalEntries).where(and(eq(journalEntries.administrationId, ctx.administrationId), eq(journalEntries.id, id)));
    if (!e) throw notFound('Journaalpost');
    const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, e.id)).orderBy(asc(journalLines.lineNo));
    const names = await userNames(tx, [e.createdByUserId]);
    return journalEntrySchema.parse({ ...e, createdByName: e.createdByUserId ? (names.get(e.createdByUserId) ?? null) : null, lines });
  });
}

/** Entries newest first; `cursor` is the entry number of the last item of the previous page. */
export async function listJournalEntries(ctx: Ctx, input: { limit?: number; cursor?: string } = {}): Promise<{ items: JournalEntry[]; nextCursor: string | null }> {
  const q = parseInput(z.object({ limit: z.number().int().min(1).max(100).default(50), cursor: z.string().regex(/^\d+$/).optional() }), input);
  return read(ctx, async (tx) => {
    const entries = await tx
      .select()
      .from(journalEntries)
      .where(and(eq(journalEntries.administrationId, ctx.administrationId), q.cursor ? lt(journalEntries.entryNo, Number(q.cursor)) : undefined))
      .orderBy(desc(journalEntries.entryNo))
      .limit(q.limit + 1);
    const page = entries.slice(0, q.limit);
    const lines = page.length ? await tx.select().from(journalLines).where(inArray(journalLines.entryId, page.map((e) => e.id))).orderBy(asc(journalLines.lineNo)) : [];
    const items = page.map((e) => journalEntrySchema.parse({ ...e, lines: lines.filter((l) => l.entryId === e.id) }));
    return { items, nextCursor: entries.length > q.limit ? String(page.at(-1)?.entryNo) : null };
  });
}
