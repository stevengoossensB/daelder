import '../helpers/storage';
import { afterEach, describe, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { setExtractor } from '../../src/lib/extraction';
import { updateAdministration } from '../../src/services/administration';
import { closeFiscalYear, closeVatQuarter, getVatQuarter } from '../../src/services/closing';
import { getJournalEntry } from '../../src/services/journal';
import { type PurchaseDocument, bookPurchaseDocument, getPurchaseDocument, reversePurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { getVatReport } from '../../src/services/reports';
import { finalizeSalesInvoice } from '../../src/services/sales-invoices';
import { asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, draft, dutchCustomer } from '../helpers/sales';

// PLAN.md fase 29, punt 1 t/m 3: reversing a purchase (B242), VAT rounded per line (B243) and Monaco (B244).

type Tenant = Awaited<ReturnType<typeof createTenant>>;
afterEach(() => setExtractor(null));

const DUTCH = { companyName: 'Voorbeeld Hosting B.V.', vatId: 'NL000099998B57', countryCode: 'NL' };
const GERMAN = { companyName: 'Beispiel GmbH', vatId: 'DE123456789', countryCode: 'DE' };
/** EUR 100 with 21% VAT, unless `over` says otherwise. */
async function upload(t: Tenant, date: string, over: Parameters<typeof answer>[0] = {}, supplier = DUTCH): Promise<PurchaseDocument> {
  extractorAnswers(answer({ invoice_date: date, due_date: date, supplier: { name: supplier.companyName, vat_id: supplier.vatId, kvk_number: null, country_code: supplier.countryCode, iban: null }, ...over }));
  const doc = await uploadPurchaseDocument(t.ctx, { filename: 'factuur.pdf', bytes: pdfBytes() });
  return updatePurchaseDocumentDraft(t.ctx, { id: doc.id, ...(doc.contactId ? {} : { newSupplier: supplier }) });
}
const book = async (t: Tenant, ...args: Parameters<typeof upload> extends [Tenant, ...infer R] ? R : never) => bookPurchaseDocument(t.ctx, { id: (await upload(t, ...args)).id });
const inputVat = async (t: Tenant, quarter: number) => (await getVatReport(t.ctx, { year: 2026, quarter })).rubrics['5b']!.vatCents;
/** Date and VAT date of the reversal of a document. */
async function reversalDates(id: string) {
  const r = await asOwner<{ date: string; vat_date: string }>('select date::text, vat_date::text from journal_entries where purchase_document_id = $1 and reverses_entry_id is not null', [id]);
  return r.rows[0];
}
const Q1 = { year: 2026, quarter: 1 };
/** What is still open to correct on the first quarter. */
const onQ1 = async (t: Tenant) => (await getVatQuarter(t.ctx, Q1)).openCorrections!.netVatCents;
const warning = (doc: PurchaseDocument, code: string) => doc.warnings.find((w) => w.code === code)?.message;
const service = { vat_lines: [], total_amount: '100.00', amount_due: null, vat_treatment: 'reverse_charge' as const, supply_type: 'services' as const };

describe('reversing a purchase (B242)', () => {
  it('an invoice of 20 March, reversed on 5 April and booked again: every return is right', async () => {
    const t = await createTenant('Tegenboeken open kwartaal');
    const doc = await book(t, '2026-03-20');
    expect(doc.reversal).toEqual({ date: '2026-03-20', vatDate: '2026-03-20', correctsQuarter: null, notice: null });
    const again = await reversePurchaseDocument(t.ctx, { id: doc.id, date: '2026-04-05' });
    expect(await reversalDates(doc.id)).toEqual({ date: '2026-04-05', vat_date: '2026-03-20' });
    expect(await inputVat(t, 1)).toBe(0);
    expect(again).toMatchObject({ status: 'draft', invoiceDate: '2026-03-20', reversal: null });
    expect(warning(again, 'replaces_filed_document')).toBeUndefined();
    await bookPurchaseDocument(t.ctx, { id: again.id });
    expect(await inputVat(t, 1)).toBe(2100);
    expect(await inputVat(t, 2)).toBe(0);
    // Closing the quarter afterwards changes nothing about where the VAT is.
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1 });
    expect((await getPurchaseDocument(t.ctx, doc.id)).reversal).toBeNull();
  });

  it('without a date it gets the date of the booking', async () => {
    const t = await createTenant('Tegenboeken zonder datum');
    const doc = await book(t, '2026-03-20');
    await reversePurchaseDocument(t.ctx, { id: doc.id });
    expect(await reversalDates(doc.id)).toEqual({ date: '2026-03-20', vat_date: '2026-03-20' });
    expect(await getPurchaseDocument(t.ctx, doc.id)).toMatchObject({ status: 'reversed', reversalCorrectsQuarter: null });
  });

  it('with the return of the quarter closed the reversal is a correction on it, said before and asked for (B254)', async () => {
    const t = await createTenant('Tegenboeken gesloten kwartaal');
    const doc = await book(t, '2026-03-20');
    const other = await book(t, '2026-03-21', { invoice_number: 'VH-2' });
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1, filedOn: '2026-04-20' });
    const { reversal } = await getPurchaseDocument(t.ctx, doc.id);
    expect(reversal).toEqual({ date: today(), vatDate: '2026-06-30', correctsQuarter: Q1, notice: expect.stringMatching(/^De btw van dit stuk zit in de afgesloten aangifte over het eerste kwartaal van 2026\. De tegenboeking wordt een correctie op die aangifte\./) });
    await expect(reversePurchaseDocument(t.ctx, { id: doc.id, date: '2026-04-21' })).rejects.toMatchObject({ code: 'validation', details: { vatCorrection: Q1 } });
    const again = await reversePurchaseDocument(t.ctx, { id: doc.id, date: '2026-04-21', vatCorrection: true });
    expect(await reversalDates(doc.id)).toEqual({ date: '2026-04-21', vat_date: '2026-04-21' });
    expect(warning(again, 'replaces_filed_document')).toMatch(/eerste kwartaal van 2026/);
    expect(await getPurchaseDocument(t.ctx, doc.id)).toMatchObject({ status: 'reversed', correctsQuarter: null, reversalCorrectsQuarter: Q1 });
    expect(again).toMatchObject({ status: 'draft', correctsQuarter: Q1, reversalCorrectsQuarter: null });
    expect(await onQ1(t)).toBe(2100);
    // Booked again with its own date it is a correction on the same quarter, and nothing is left to declare.
    expect(await bookPurchaseDocument(t.ctx, { id: again.id, vatCorrection: true })).toMatchObject({ invoiceDate: '2026-03-20', correctsQuarter: Q1 });
    expect(await onQ1(t)).toBe(0);
    // Without a date it is the proposed one: today, with the VAT date on the last day of the first quarter without a return.
    await reversePurchaseDocument(t.ctx, { id: other.id, vatCorrection: true });
    expect(await reversalDates(other.id)).toEqual({ date: today(), vat_date: '2026-06-30' });
  });

  it('a quarter that was closed after the reversal gives no warning: the VAT went out of that same quarter', async () => {
    const t = await createTenant('Tegenboeken daarna gesloten');
    const doc = await book(t, '2026-03-20');
    const again = await reversePurchaseDocument(t.ctx, { id: doc.id });
    // A draft in the quarter blocks closing, so it moves first.
    await updatePurchaseDocumentDraft(t.ctx, { id: again.id, invoiceDate: '2026-04-21' });
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1 });
    expect(warning(await getPurchaseDocument(t.ctx, again.id), 'replaces_filed_document')).toBeUndefined();
  });

  it('a service whose VAT is on the delivery date: 4b and 5b go out of that quarter', async () => {
    const t = await createTenant('Tegenboeken leverdatum');
    const doc = await book(t, '2026-04-02', { ...service, delivery_date: '2026-03-31' }, GERMAN);
    expect(doc.lines[0]!.vatCode).toBe('IEUD');
    expect(doc.reversal).toEqual({ date: '2026-04-02', vatDate: '2026-03-31', correctsQuarter: null, notice: null });
    await reversePurchaseDocument(t.ctx, { id: doc.id, date: '2026-04-10' });
    for (const quarter of [1, 2]) {
      const { rubrics } = await getVatReport(t.ctx, { year: 2026, quarter });
      expect([rubrics['4b'], rubrics['5b']!.vatCents], String(quarter)).toEqual([{ baseCents: 0, vatCents: 0 }, 0]);
    }
  });

  it('that service with its quarter closed: the reversal and the new booking are corrections on it (B254)', async () => {
    const t = await createTenant('Tegenboeken leverdatum gesloten');
    const doc = await book(t, '2026-04-02', { ...service, delivery_date: '2026-03-31' }, GERMAN);
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1, filedOn: '2026-04-20' });
    const { reversal } = await getPurchaseDocument(t.ctx, doc.id);
    expect(reversal).toMatchObject({ date: '2026-04-02', vatDate: '2026-04-02', correctsQuarter: Q1, notice: expect.stringContaining('het eerste kwartaal van 2026') });
    const again = await reversePurchaseDocument(t.ctx, { id: doc.id, vatCorrection: true });
    const refusal = bookPurchaseDocument(t.ctx, { id: again.id });
    await expect(refusal).rejects.toMatchObject({ code: 'validation', details: { vatCorrection: { year: 2026, quarter: 1 } } });
    await bookPurchaseDocument(t.ctx, { id: again.id, vatCorrection: true });
    expect((await getVatQuarter(t.ctx, Q1)).openCorrections).toMatchObject({ rubrics: [], verdict: 'nothing_to_declare' });
    expect(await getVatQuarter(t.ctx, { year: 2026, quarter: 2 })).toMatchObject({ payableCents: 0, waitingCorrections: [{ ...Q1, choiceNeeded: false }] });
  });

  it('reversed in the quarter itself, which was closed after that: the VAT is in no return, so it is a correction', async () => {
    const t = await createTenant('Tegenboeken leverdatum daarna gesloten');
    const doc = await book(t, '2026-04-02', { ...service, delivery_date: '2026-03-31' }, GERMAN);
    const again = await reversePurchaseDocument(t.ctx, { id: doc.id });
    await updatePurchaseDocumentDraft(t.ctx, { id: again.id, deliveryDate: null });
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1 });
    await updatePurchaseDocumentDraft(t.ctx, { id: again.id, deliveryDate: '2026-03-31' });
    expect(await bookPurchaseDocument(t.ctx, { id: again.id, vatCorrection: true })).toMatchObject({ status: 'booked', correctsQuarter: { year: 2026, quarter: 1 } });
  });

  it('a new document with that delivery date is a correction on its quarter, once confirmed (B250)', async () => {
    const t = await createTenant('Leverdatum nieuw stuk');
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1 });
    const doc = await upload(t, '2026-04-02', { ...service, delivery_date: '2026-03-31' }, GERMAN);
    await expect(bookPurchaseDocument(t.ctx, { id: doc.id })).rejects.toMatchObject({ message: expect.stringMatching(/^De btw van Q1 2026 is al afgesloten\. Deze boeking wordt een correctie op die aangifte\./) });
    const booked = await bookPurchaseDocument(t.ctx, { id: doc.id, vatCorrection: true });
    expect(booked.correctsQuarter).toEqual({ year: 2026, quarter: 1 });
    expect(await getJournalEntry(t.ctx, booked.journalEntryId!)).toMatchObject({ date: '2026-04-02', vatDate: '2026-04-02' });
  });

  it('with a VAT date before the start of the books, which was moved later: the correction is in the quarter of the reversal', async () => {
    const t = await createTenant('Tegenboeken voor de start');
    const doc = await book(t, '2026-03-20');
    await updateAdministration(t.ctx, { bookkeepingStartDate: '2026-04-01' });
    const { reversal } = await getPurchaseDocument(t.ctx, doc.id);
    expect(reversal).toMatchObject({ date: today(), vatDate: null });
    expect(reversal!.notice).toMatch(/het eerste kwartaal van 2026, maar die periode ligt voor de start van je boekhouding in Daelder\..*kwartaal waarin je tegenboekt/);
    await reversePurchaseDocument(t.ctx, { id: doc.id, date: '2026-04-10' });
    expect(await reversalDates(doc.id)).toEqual({ date: '2026-04-10', vat_date: '2026-04-10' });
    expect([await inputVat(t, 1), await inputVat(t, 2)]).toEqual([2100, -2100]);
  });

  it('is refused before the date of the booking', async () => {
    const t = await createTenant('Tegenboeken te vroeg');
    const doc = await book(t, '2026-03-20');
    await expect(reversePurchaseDocument(t.ctx, { id: doc.id, date: '2026-03-19' })).rejects.toMatchObject({ code: 'validation' });
  });

  it('without VAT there is nothing to correct; a closed year only moves the date', async () => {
    const t = await createTenant('Tegenboeken zonder btw');
    const doc = await book(t, '2025-11-10', { total_amount: '100.00', amount_due: null, vat_lines: [], vat_treatment: 'none' });
    expect(doc.reversal).toEqual({ date: '2025-11-10', vatDate: null, correctsQuarter: null, notice: null });
    await closeVatQuarter(t.ctx, { year: 2025, quarter: 4 });
    expect((await getPurchaseDocument(t.ctx, doc.id)).reversal).toEqual({ date: '2025-11-10', vatDate: null, correctsQuarter: null, notice: null });
    await closeFiscalYear(t.ctx, { year: 2025 });
    expect((await getPurchaseDocument(t.ctx, doc.id)).reversal).toEqual({ date: today(), vatDate: null, correctsQuarter: null, notice: null });
    await reversePurchaseDocument(t.ctx, { id: doc.id });
    expect((await reversalDates(doc.id))!.date).toBe(today());
  });
});

describe('VAT that the supplier rounds per line (B243)', () => {
  const PER_LINE = { total_amount: '60.52', amount_due: null, vat_lines: [{ rate_percent: '21', base_amount: '50.00', vat_amount: '10.52' }] };

  it('books once the line says it stands for four lines of the document', async () => {
    const t = await createTenant('Afronding per regel');
    const doc = await upload(t, '2026-03-02', PER_LINE);
    expect(doc.lines[0]).toMatchObject({ documentLineCount: 1, vatCents: 1052 });
    expect(warning(doc, 'totals_mismatch')).toMatch(/verschil van EUR 0,02\..*hoeveel regels van het stuk/);
    await expect(bookPurchaseDocument(t.ctx, { id: doc.id })).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('verschil van EUR 0,02') });

    const line = { ledgerAccountId: doc.lines[0]!.ledgerAccountId, vatCodeId: doc.lines[0]!.vatCodeId, amountCents: 5000 };
    const save = (vatCents: number, documentLineCount: number) => updatePurchaseDocumentDraft(t.ctx, { id: doc.id, lines: [{ ...line, vatCents, documentLineCount }] });
    // A misread amount stays refused with any count, and so does a count that is none.
    for (const count of [4, 450, 500]) {
      await save(1500, count);
      await expect(bookPurchaseDocument(t.ctx, { id: doc.id }), String(count)).rejects.toThrow(/verschil van EUR 4,50\. Controleer de btw\.$/);
    }
    await save(1052, 2);
    await expect(bookPurchaseDocument(t.ctx, { id: doc.id })).rejects.toThrow(/verschil van EUR 0,02/);
    for (const count of [0, 1.5, 501]) await expect(save(1052, count), String(count)).rejects.toMatchObject({ code: 'validation' });

    const saved = await save(1052, 4);
    expect(saved).toMatchObject({ totalCents: 6052, lines: [{ documentLineCount: 4 }] });
    expect(warning(saved, 'totals_mismatch')).toBeUndefined();
    const booked = await bookPurchaseDocument(t.ctx, { id: doc.id });
    expect((await getJournalEntry(t.ctx, booked.journalEntryId!)).lines.map((l) => [l.amountCents, l.vatRubric])).toEqual([[5000, null], [1052, '5b'], [-6052, null]]);
    // A replacing draft keeps the count.
    expect((await reversePurchaseDocument(t.ctx, { id: doc.id })).lines[0]).toMatchObject({ vatCents: 1052, documentLineCount: 4 });
  });

  it('the count of a booked document is fixed, and the database keeps it between 1 and 500', async () => {
    const t = await createTenant('Afronding onveranderlijk');
    const doc = await book(t, '2026-03-02');
    const set = (id: string, count: number) => inAppTransaction({ userId: t.userId, administrationId: t.administrationId }, async (c) => {
      await c.query('update purchase_document_lines set document_line_count = $2 where purchase_document_id = $1', [id, count]);
    });
    expect((await set(doc.id, 2))?.message).toMatch(/booked purchase document cannot be changed/);
    const open = await upload(t, '2026-03-03', { invoice_number: 'VH-3' });
    expect(await set(open.id, 500)).toBeUndefined();
    for (const count of [0, 501]) expect((await set(open.id, count))?.message, String(count)).toMatch(/document_line_count_check/);
    expect((await getPurchaseDocument(t.ctx, doc.id)).lines[0]!.documentLineCount).toBe(1);
  });
});

describe('Monaco counts as France (B244)', () => {
  it('a customer in Monaco with a French VAT id: rubric 3b and the ICP list, with Monaco as address', async () => {
    const t = await createTenant('Klant in Monaco');
    await completeSeller(t.ctx);
    const customer = await dutchCustomer(t.ctx, { companyName: 'Client SAM', addressLine1: 'Avenue Exemple 1', postalCode: '98000', city: 'Monaco', countryCode: 'MC', vatId: 'FR12345678901' });
    const d = await draft(t.ctx, customer.id, { code: 'VEUD', invoiceDate: '2026-02-10' });
    expect(d.notices).toEqual([]);
    const inv = await finalizeSalesInvoice(t.ctx, { id: d.id });
    expect(inv.status).toBe('final');
    const buyer = await asOwner<{ buyer: string }>('select buyer_snapshot::text as buyer from sales_invoices where id = $1', [inv.id]);
    expect(buyer.rows[0]!.buyer).toContain('"MC"');
    const report = await getVatReport(t.ctx, { year: 2026, quarter: 1 });
    expect(report.rubrics['3b']!.baseCents).toBe(10000);
    expect(report.icp).toMatchObject({ totalCents: 10000, missingVatIdCents: 0, items: [{ countryCode: 'FR', vatId: 'FR12345678901', servicesCents: 10000 }] });
  });

  it('a supplier in Monaco: 4b for a service and for goods', async () => {
    const t = await createTenant('Leverancier in Monaco');
    const MONACO = { companyName: 'Exemple SAM', vatId: 'FR12345678901', countryCode: 'MC' };
    const goods = await upload(t, '2026-02-11', { ...service, invoice_number: 'SAM-2', vat_treatment: 'intra_community', supply_type: 'goods' }, MONACO);
    expect(goods.lines[0]).toMatchObject({ vatCode: 'IEUG', vatCodeId: await vatCodeId(t.administrationId, 'IEUG') });
    const doc = await book(t, '2026-02-10', { ...service, vat_treatment: 'none' }, MONACO);
    expect(doc.lines[0]!.vatCode).toBe('IEUD');
    expect((await getVatReport(t.ctx, { year: 2026, quarter: 1 })).rubrics['4b']).toEqual({ baseCents: 10000, vatCents: 2100 });
  });
});
