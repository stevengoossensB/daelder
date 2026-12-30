import '../helpers/storage';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as uploadViaUrl } from '../../src/app/api/uploads/route';
import { type ExtractorInput, setExtractor } from '../../src/lib/extraction';
import { closeVatQuarter } from '../../src/services/closing';
import { ServiceError } from '../../src/services/context';
import { readDocument } from '../../src/services/documents';
import { reverseJournalEntry } from '../../src/services/journal';
import { updateAdministration } from '../../src/services/administration';
import {
  DuplicatePurchaseError,
  bookPurchaseDocument,
  deletePurchaseDocumentDraft,
  getPurchaseDocument,
  listPurchaseDocuments,
  registerPrivatePayment,
  reversePrivatePayment,
  requestDocumentUpload,
  reversePurchaseDocument,
  updatePurchaseDocumentDraft,
  uploadPurchaseDocument,
} from '../../src/services/purchases';
import { getVatReport } from '../../src/services/reports';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';
import { answer, extractorAnswers, extractorFails, pdfBytes } from '../helpers/purchases';

// PLAN.md fase 4: upload and extraction book nothing, booking does; journal entries per case; the
// remembered category; deduplication and idempotency; B18; private payment; reversal; immutability.

const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));
type Tenant = Awaited<ReturnType<typeof createTenant>>;

afterEach(() => setExtractor(null));

/** Journal lines of the booking entry of a purchase document as [account code, amount, rubric, component]. */
async function bookingLines(purchaseDocumentId: string, sourceType = 'purchase_document') {
  const r = await asOwner<{ code: string; amount_cents: number; vat_rubric: string | null; vat_component: string | null }>(
    `select a.code, l.amount_cents::int, l.vat_rubric, l.vat_component
       from journal_lines l join journal_entries e on e.id = l.entry_id join ledger_accounts a on a.id = l.ledger_account_id
      where e.purchase_document_id = $1 and e.source_type = $2 and e.reverses_entry_id is null order by l.line_no`,
    [purchaseDocumentId, sourceType],
  );
  return r.rows.map((x) => [x.code, x.amount_cents, x.vat_rubric, x.vat_component]);
}

async function entryCount(administrationId: string): Promise<number> {
  return (await asOwner<{ n: number }>('select count(*)::int as n from journal_entries where administration_id = $1', [administrationId])).rows[0]!.n;
}

/** Uploads with the given answer, links a new supplier, sets the account of every line and books. */
async function uploadAndBook(T: Tenant, a = answer(), opts: { account?: string; supplier?: string; fxRateE6?: number } = {}) {
  extractorAnswers(a);
  const doc = await uploadPurchaseDocument(T.ctx, { filename: 'factuur.pdf', bytes: pdfBytes() });
  const account = await accountId(T.administrationId, opts.account ?? '4220');
  const updated = await updatePurchaseDocumentDraft(T.ctx, {
    id: doc.id,
    ...(doc.contactId ? {} : { newSupplier: { companyName: opts.supplier ?? a.supplier.name ?? 'Leverancier', vatId: a.supplier.vat_id, countryCode: a.supplier.country_code ?? 'NL' } }),
    ...(opts.fxRateE6 ? { fxRateE6: opts.fxRateE6 } : {}),
  });
  const lines = updated.lines.map((l) => ({
    description: l.description,
    ledgerAccountId: l.description === 'Verrekende vooruitbetaling' ? l.ledgerAccountId : account,
    vatCodeId: l.vatCodeId,
    ...(updated.currency === 'EUR' ? { amountCents: l.amountCents! } : { foreignAmountCents: l.foreignAmountCents! }),
    vatCents: l.vatCents,
  }));
  await updatePurchaseDocumentDraft(T.ctx, { id: doc.id, lines });
  return bookPurchaseDocument(T.ctx, { id: doc.id });
}

describe('a photo from an iPhone', () => {
  const heic = () => Buffer.from(readFileSync(path.resolve(import.meta.dirname, '../fixtures/images/small.heic')));

  it('is stored as it is, and one that is too large is refused with a reason', async () => {
    const T = await createTenant('Heic BV');
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'bon.heic', bytes: new Uint8Array(heic()) });
    expect(doc.id).toBeTruthy();
    const large = heic();
    large.writeUInt32BE(20_000, large.indexOf('ispe') + 8);
    large.writeUInt32BE(20_000, large.indexOf('ispe') + 12);
    const e = await uploadPurchaseDocument(T.ctx, { filename: 'groot.heic', bytes: new Uint8Array(large) }).then(() => null, (x: unknown) => x);
    expect(code(e)).toBe('validation');
    expect((e as Error).message).toMatch(/hooguit 50 megapixel/);
  });
});

describe('upload and extraction book nothing', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await createTenant('Inkoop upload');
  });

  it('VAT outside the rounding margin still gives a proposal, with a warning; booking refuses it (B8a)', async () => {
    extractorAnswers(answer({ total_amount: '60.52', amount_due: null, vat_lines: [{ rate_percent: '21', base_amount: '50.00', vat_amount: '10.52' }] }));
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'bon.pdf', bytes: pdfBytes() });
    expect(doc.extraction?.status).toBe('succeeded');
    expect(doc.lines).toMatchObject([{ amountCents: 5000, vatCents: 1052 }]);
    expect(doc.warnings.map((w) => w.code)).toContain('totals_mismatch');
    await updatePurchaseDocumentDraft(T.ctx, { id: doc.id, newSupplier: { companyName: 'Afronding BV', countryCode: 'NL' } });
    await expect(bookPurchaseDocument(T.ctx, { id: doc.id })).rejects.toSatisfy((e) => code(e) === 'validation');
  });

  it('an upload becomes a draft with the proposal of the extraction, without a journal entry', async () => {
    const before = await entryCount(T.administrationId);
    extractorAnswers(answer());
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'factuur.pdf', bytes: pdfBytes() });
    expect(doc).toMatchObject({
      status: 'draft',
      extractionStatus: 'succeeded',
      invoiceNumber: 'VH-2026-0042',
      invoiceDate: '2026-03-02',
      currency: 'EUR',
      subtotalCents: 10000,
      vatCents: 2100,
      totalCents: 12100,
      journalEntryId: null,
      contactId: null,
      duplicate: false,
    });
    expect(doc.extraction?.supplier).toMatchObject({ name: 'Voorbeeld Hosting B.V.', vatId: 'NL000099998B57' });
    expect(doc.lines).toMatchObject([{ vatCode: 'I21', amountCents: 10000, vatCents: 2100, ledgerAccountId: await accountId(T.administrationId, '4900') }]);
    expect(await entryCount(T.administrationId)).toBe(before);
    const ext = await asOwner<{ status: string; result: unknown }>('select status, result from extractions where id = (select extraction_id from purchase_documents where id = $1)', [doc.id]);
    expect(ext.rows[0]).toMatchObject({ status: 'succeeded', result: answer() });
  });

  it('an answer that the schema refuses is a failed extraction, never a partial proposal', async () => {
    const bad = { ...answer(), total_amount: 121, confidence: 'hoog' };
    extractorAnswers(bad);
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'bon.pdf', bytes: pdfBytes() });
    expect(doc.extractionStatus).toBe('failed');
    expect(doc.extraction?.error).toMatch(/total_amount/);
    expect(doc.extraction?.error).toMatch(/confidence|Unrecognized/);
    expect(doc).toMatchObject({ lines: [], contactId: null, invoiceDate: null, invoiceNumber: null, totalCents: null });
    const ext = await asOwner<{ result: unknown }>('select result from extractions where id = (select extraction_id from purchase_documents where id = $1)', [doc.id]);
    expect(ext.rows[0]?.result).toBeNull();
  });

  it('an API error is a failed extraction too; the draft can be filled in by hand', async () => {
    extractorFails('overloaded');
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'bon.pdf', bytes: pdfBytes() });
    expect(doc.extraction).toMatchObject({ status: 'failed', error: 'overloaded' });
    const filled = await updatePurchaseDocumentDraft(T.ctx, {
      id: doc.id,
      newSupplier: { companyName: 'Handmatig BV' },
      invoiceDate: '2026-03-05',
      lines: [{ ledgerAccountId: await accountId(T.administrationId, '4200'), vatCodeId: await vatCodeId(T.administrationId, 'I21'), amountCents: 5000 }],
    });
    expect(filled.totalCents).toBe(6050);
    const booked = await bookPurchaseDocument(T.ctx, { id: doc.id });
    expect(booked.status).toBe('booked');
  });

  it('refuses files that are not a pdf or photo, whatever their name', async () => {
    const e = await uploadPurchaseDocument(T.ctx, { filename: 'bon.pdf', bytes: new TextEncoder().encode('<html><script>alert(1)</script></html>') }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
  });

  it('takes a pdf with a byte order mark in front: the file is kept as it came, the AI gets it without', async () => {
    const pdf = pdfBytes();
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...pdf]);
    let sent: ExtractorInput | null = null;
    setExtractor({
      model: 'mock',
      promptVersion: 'test',
      async extract(input) {
        sent = input;
        return { raw: answer(), model: 'mock', inputTokens: 0, outputTokens: 0 };
      },
    });
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'Factuur 1.pdf', bytes });
    expect(doc.extractionStatus).toBe('succeeded');
    const stored = await readDocument(T.ctx, doc.documentId!);
    expect(stored.meta.mimeType).toBe('application/pdf');
    expect(Buffer.from(stored.bytes).equals(Buffer.from(bytes))).toBe(true);
    expect(Buffer.from(sent!.bytes).equals(Buffer.from(pdf))).toBe(true);
  });

  it('the same upload twice gives one document and the same draft', async () => {
    extractorAnswers(answer());
    const bytes = pdfBytes();
    const first = await uploadPurchaseDocument(T.ctx, { filename: 'a.pdf', bytes });
    const second = await uploadPurchaseDocument(T.ctx, { filename: 'kopie.pdf', bytes });
    expect(second.id).toBe(first.id);
    expect(second.duplicate).toBe(true);
    expect(second.documentId).toBe(first.documentId);
    const docs = await asOwner<{ n: number }>('select count(*)::int as n from documents where administration_id = $1 and id = $2', [T.administrationId, first.documentId]);
    expect(docs.rows[0]?.n).toBe(1);
    const extractions = await asOwner<{ n: number }>('select count(*)::int as n from extractions where document_id = $1', [first.documentId]);
    expect(extractions.rows[0]?.n).toBe(1);
  });

  it('the same idempotency key gives the same answer; with other bytes it is refused', async () => {
    extractorAnswers(answer());
    const bytes = pdfBytes();
    const a = await uploadPurchaseDocument(T.ctx, { filename: 'a.pdf', bytes, idempotencyKey: 'upload-1' });
    const b = await uploadPurchaseDocument(T.ctx, { filename: 'a.pdf', bytes, idempotencyKey: 'upload-1' });
    expect(b.id).toBe(a.id);
    expect(b.duplicate).toBe(false);
    const e = await uploadPurchaseDocument(T.ctx, { filename: 'a.pdf', bytes: pdfBytes(), idempotencyKey: 'upload-1' }).catch((x: unknown) => x);
    expect(code(e)).toBe('conflict');
  });

  it('a draft can be deleted; a booked document cannot be changed or deleted', async () => {
    extractorAnswers(answer());
    const d = await uploadPurchaseDocument(T.ctx, { filename: 'a.pdf', bytes: pdfBytes() });
    await deletePurchaseDocumentDraft(T.ctx, { id: d.id });
    expect(code(await getPurchaseDocument(T.ctx, d.id).catch((x: unknown) => x))).toBe('not_found');
    const booked = await uploadAndBook(T, answer(), { supplier: 'Verwijder BV' });
    expect(code(await deletePurchaseDocumentDraft(T.ctx, { id: booked.id }).catch((x: unknown) => x))).toBe('validation');
    expect(code(await updatePurchaseDocumentDraft(T.ctx, { id: booked.id, description: 'x' }).catch((x: unknown) => x))).toBe('validation');
    expect(code(await bookPurchaseDocument(T.ctx, { id: booked.id }).catch((x: unknown) => x))).toBe('validation');
  });

  it('lists purchase documents newest first, with paging and a status filter', async () => {
    const page1 = await listPurchaseDocuments(T.ctx, { limit: 2 });
    expect(page1.items).toHaveLength(2);
    const page2 = await listPurchaseDocuments(T.ctx, { limit: 2, cursor: page1.nextCursor! });
    expect(page2.items[0]!.id < page1.items[1]!.id).toBe(true);
    const booked = await listPurchaseDocuments(T.ctx, { status: 'booked' });
    expect(booked.items.length).toBeGreaterThan(0);
    expect(booked.items.every((i) => i.status === 'booked')).toBe(true);
  });
});

describe('booking: journal entries per case (PLAN.md 7)', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await createTenant('Inkoop boeken');
  });

  it('21%: D cost, D VAT receivable (5b), C creditors with contact and open item', async () => {
    const before = await entryCount(T.administrationId);
    const doc = await uploadAndBook(T);
    expect(await entryCount(T.administrationId)).toBe(before + 1);
    expect(doc).toMatchObject({ status: 'booked', totalCents: 12100, openCents: 12100, paid: false });
    expect(await bookingLines(doc.id)).toEqual([
      ['4220', 10000, null, null],
      ['1400', 2100, '5b', 'vat'],
      ['1600', -12100, null, null],
    ]);
    const cred = await asOwner<{ contact_id: string; purchase_document_id: string }>(
      `select l.contact_id, l.purchase_document_id from journal_lines l join ledger_accounts a on a.id = l.ledger_account_id where l.entry_id = $1 and a.code = '1600'`,
      [doc.journalEntryId],
    );
    expect(cred.rows[0]).toEqual({ contact_id: doc.contactId, purchase_document_id: doc.id });
    const entry = await asOwner<{ date: string; vat_date: string; source_type: string }>(`select date::text, vat_date::text, source_type from journal_entries where id = $1`, [doc.journalEntryId]);
    expect(entry.rows[0]).toEqual({ date: '2026-03-02', vat_date: '2026-03-02', source_type: 'purchase_document' });
  });

  it('two rates on one receipt', async () => {
    const doc = await uploadAndBook(
      T,
      answer({
        document_type: 'receipt',
        invoice_number: 'TT-1',
        total_amount: '34.55',
        vat_lines: [
          { rate_percent: '21', base_amount: '10.00', vat_amount: '2.10' },
          { rate_percent: '9', base_amount: '20.60', vat_amount: '1.85' },
        ],
      }),
      { supplier: 'Winkel Twee Tarieven' },
    );
    expect(await bookingLines(doc.id)).toEqual([
      ['4220', 1000, null, null],
      ['4220', 2060, null, null],
      ['1400', 210, '5b', 'vat'],
      ['1400', 185, '5b', 'vat'],
      ['1600', -3455, null, null],
    ]);
  });

  it('EU service with reverse charge, on the delivery date (O6)', async () => {
    const doc = await uploadAndBook(
      T,
      answer({
        supplier: { name: 'Beispiel GmbH', vat_id: 'DE999999999', kvk_number: null, country_code: 'DE', iban: null },
        delivery_date: '2026-02-27',
        total_amount: '100.00',
        vat_lines: [],
        vat_treatment: 'reverse_charge',
        supply_type: 'services',
      }),
      { account: '4210' },
    );
    expect(await bookingLines(doc.id)).toEqual([
      ['4210', 10000, '4b', 'base'],
      ['1400', 2100, '5b', 'vat'],
      ['1500', -2100, '4b', 'vat'],
      ['1600', -10000, null, null],
    ]);
    const entry = await asOwner<{ vat_date: string }>('select vat_date::text from journal_entries where id = $1', [doc.journalEntryId]);
    expect(entry.rows[0]?.vat_date).toBe('2026-02-27');
  });

  it('EU goods (intracommunautaire levering)', async () => {
    const doc = await uploadAndBook(
      T,
      answer({
        supplier: { name: 'Exemple SARL', vat_id: 'FR99999999999', kvk_number: null, country_code: 'FR', iban: null },
        total_amount: '1249.95',
        vat_lines: [{ rate_percent: '0', base_amount: '1249.95', vat_amount: '0.00' }],
        vat_treatment: 'intra_community',
        supply_type: 'goods',
      }),
      { account: '0100' },
    );
    expect(await bookingLines(doc.id)).toEqual([
      ['0100', 124995, '4b', 'base'],
      ['1400', 26249, '5b', 'vat'],
      ['1500', -26249, '4b', 'vat'],
      ['1600', -124995, null, null],
    ]);
  });

  it('service from outside the EU, in a foreign currency at the ECB rate', async () => {
    const doc = await uploadAndBook(
      T,
      answer({
        supplier: { name: 'Example Inc.', vat_id: null, kvk_number: null, country_code: 'US', iban: null },
        currency: 'USD',
        total_amount: '108.50',
        vat_lines: [],
        vat_treatment: 'none',
      }),
      { account: '4210', fxRateE6: 1_085_000 },
    );
    expect(doc).toMatchObject({ currency: 'USD', fxRateE6: 1_085_000, totalForeignCents: 10850, totalCents: 10000 });
    expect(doc.lines[0]).toMatchObject({ vatCode: 'IBEUD', foreignAmountCents: 10850, amountCents: 10000 });
    expect(await bookingLines(doc.id)).toEqual([
      ['4210', 10000, '4a', 'base'],
      ['1400', 2100, '5b', 'vat'],
      ['1500', -2100, '4a', 'vat'],
      ['1600', -10000, null, null],
    ]);
  });

  it('a service from outside the EU counts on the date of the service, and says so when that quarter is closed (B166)', async () => {
    const t = await createTenant('Dienst buiten de EU');
    const us = (invoice: string, date: string, delivery: string | null) => answer({ supplier: { name: 'Example Inc.', vat_id: null, kvk_number: null, country_code: 'US', iban: null }, invoice_number: invoice, invoice_date: date, delivery_date: delivery, total_amount: '50.00', amount_due: null, vat_lines: [], vat_treatment: 'none' });
    await uploadAndBook(t, us('A1', '2025-04-02', '2025-03-31'), { account: '4210' });
    expect((await getVatReport(t.ctx, { year: 2025, quarter: 1 })).rubrics['4a']).toEqual({ baseCents: 5000, vatCents: 1050 });
    await closeVatQuarter(t.ctx, { year: 2025, quarter: 1 });
    await expect(uploadAndBook(t, us('A2', '2025-04-03', '2025-03-30'), { account: '4210' })).rejects.toThrow('hoort bij de leverdatum 30-03-2025, en de btw van die periode is al afgesloten');
    await updateAdministration(t.ctx, { bookkeepingStartDate: '2025-01-01' });
    await expect(uploadAndBook(t, us('A4', '2025-04-03', '2024-12-31'), { account: '4210' })).rejects.toThrow('voor de start van je boekhouding');
    await uploadAndBook(t, us('A3', '2025-04-04', null), { account: '4210' });
    expect((await getVatReport(t.ctx, { year: 2025, quarter: 2 })).rubrics['4a']).toEqual({ baseCents: 5000, vatCents: 1050 });
  });

  it('a foreign currency document is not booked without a rate', async () => {
    extractorAnswers(answer({ supplier: { name: 'Example Ltd', vat_id: null, kvk_number: null, country_code: 'GB', iban: null }, currency: 'GBP', total_amount: '50.00', vat_lines: [], vat_treatment: 'none' }));
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'gbp.pdf', bytes: pdfBytes() });
    await updatePurchaseDocumentDraft(T.ctx, { id: doc.id, newSupplier: { companyName: 'Example Ltd', countryCode: 'GB' } });
    expect(doc.warnings.map((w) => w.code)).toContain('foreign_currency');
    expect(doc.lines[0]).toMatchObject({ foreignAmountCents: 5000, amountCents: null });
    const e = await bookPurchaseDocument(T.ctx, { id: doc.id }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
    expect((e as Error).message).toMatch(/koers/);
    const withRate = await updatePurchaseDocumentDraft(T.ctx, { id: doc.id, fxRateE6: 850_000 });
    expect(withRate.lines[0]).toMatchObject({ foreignAmountCents: 5000, amountCents: 5882 });
  });

  it('no VAT: gross on costs without rubric', async () => {
    const doc = await uploadAndBook(T, answer({ invoice_number: 'ZB-1', total_amount: '35.00', vat_lines: [], vat_treatment: 'none' }), { supplier: 'Vereniging Zonder Btw', account: '4600' });
    expect(await bookingLines(doc.id)).toEqual([
      ['4600', 3500, null, null],
      ['1600', -3500, null, null],
    ]);
  });

  it('an invoice with a settled prepayment: creditors get the amount due', async () => {
    const doc = await uploadAndBook(
      T,
      answer({ invoice_number: 'VB-1', total_amount: '36.91', amount_due: '31.66', vat_lines: [{ rate_percent: '21', base_amount: '30.50', vat_amount: '6.41' }] }),
      { supplier: 'Hosting Met Vooruitbetaling' },
    );
    expect(await bookingLines(doc.id)).toEqual([
      ['4220', 3050, null, null],
      ['1190', -525, null, null],
      ['1400', 641, '5b', 'vat'],
      ['1600', -3166, null, null],
    ]);
    expect(doc).toMatchObject({ subtotalCents: 2525, vatCents: 641, totalCents: 3166 });
    expect(doc.warnings.map((w) => w.code)).toContain('prepayment_settled');
  });

  it('refuses a booking in a closed period', async () => {
    await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2025-01-01', '2025-12-31')`, [T.administrationId]);
    const e = await uploadAndBook(T, answer({ invoice_number: 'TL-1', invoice_date: '2025-06-01' }), { supplier: 'Te Laat BV' }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
    expect((e as Error).message).toMatch(/afgesloten/);
  });

  it('refuses a stated VAT amount that is more than rounding off', async () => {
    extractorAnswers(answer());
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'a.pdf', bytes: pdfBytes() });
    await updatePurchaseDocumentDraft(T.ctx, {
      id: doc.id,
      newSupplier: { companyName: 'Rare Btw BV' },
      lines: [{ ledgerAccountId: await accountId(T.administrationId, '4200'), vatCodeId: await vatCodeId(T.administrationId, 'I21'), amountCents: 10000, vatCents: 2500 }],
    });
    const e = await bookPurchaseDocument(T.ctx, { id: doc.id }).catch((x: unknown) => x);
    expect(code(e)).toBe('validation');
    expect((e as Error).message).toMatch(/btw/);
  });
});

describe('the remembered category per supplier', () => {
  it('the second document of the same supplier gets the remembered account and VAT code as proposal', async () => {
    const T = await createTenant('Inkoop onthouden');
    const first = await uploadAndBook(T, answer(), { account: '4220' });
    const contact = await asOwner<{ default_expense_account_id: string; default_purchase_vat_code_id: string; is_supplier: boolean }>(
      'select default_expense_account_id, default_purchase_vat_code_id, is_supplier from contacts where id = $1',
      [first.contactId],
    );
    expect(contact.rows[0]).toEqual({ default_expense_account_id: await accountId(T.administrationId, '4220'), default_purchase_vat_code_id: await vatCodeId(T.administrationId, 'I21'), is_supplier: true });

    extractorAnswers(answer({ invoice_number: 'VH-2026-0043', invoice_date: '2026-04-02' }));
    const second = await uploadPurchaseDocument(T.ctx, { filename: 'april.pdf', bytes: pdfBytes() });
    expect(second.contactId).toBe(first.contactId);
    expect(second.lines).toMatchObject([{ ledgerAccountId: await accountId(T.administrationId, '4220'), vatCode: 'I21', amountCents: 10000 }]);
  });

  it('a horeca supplier remembered as "no deduction" keeps that over the rate on the receipt (B20)', async () => {
    const T = await createTenant('Inkoop horeca');
    const lunch = answer({ supplier: { name: 'Café De Hoek', vat_id: 'NL000000001B01', kvk_number: null, country_code: 'NL', iban: null }, document_type: 'receipt', total_amount: '21.80', vat_lines: [{ rate_percent: '9', base_amount: '20.00', vat_amount: '1.80' }] });
    extractorAnswers(lunch);
    const first = await uploadPurchaseDocument(T.ctx, { filename: 'lunch.pdf', bytes: pdfBytes() });
    await updatePurchaseDocumentDraft(T.ctx, {
      id: first.id,
      newSupplier: { companyName: 'Café De Hoek', vatId: 'NL000000001B01' },
      lines: [{ ledgerAccountId: await accountId(T.administrationId, '4320'), vatCodeId: await vatCodeId(T.administrationId, 'IGEEN'), amountCents: 2180 }],
    });
    await bookPurchaseDocument(T.ctx, { id: first.id });
    extractorAnswers(lunch);
    const second = await uploadPurchaseDocument(T.ctx, { filename: 'lunch2.pdf', bytes: pdfBytes() });
    expect(second.lines).toMatchObject([{ ledgerAccountId: await accountId(T.administrationId, '4320'), vatCode: 'IGEEN', amountCents: 2180, vatCents: null }]);
  });

  it('choosing a known supplier on a draft brings its remembered category', async () => {
    const T = await createTenant('Inkoop kiezen');
    const first = await uploadAndBook(T, answer(), { account: '4230' });
    extractorAnswers(answer({ supplier: { name: 'Andere naam op de bon', vat_id: null, kvk_number: null, country_code: 'NL', iban: null } }));
    const second = await uploadPurchaseDocument(T.ctx, { filename: 'x.pdf', bytes: pdfBytes() });
    expect(second.contactId).toBeNull();
    const linked = await updatePurchaseDocumentDraft(T.ctx, { id: second.id, contactId: first.contactId });
    expect(linked.lines).toMatchObject([{ ledgerAccountId: await accountId(T.administrationId, '4230') }]);
  });

  it('choosing a known supplier keeps lines that were changed by hand', async () => {
    const T = await createTenant('Inkoop kiezen na correctie');
    const first = await uploadAndBook(T, answer(), { account: '4230' });
    extractorAnswers(answer({ supplier: { name: 'Andere naam op de bon', vat_id: null, kvk_number: null, country_code: 'NL', iban: null } }));
    const second = await uploadPurchaseDocument(T.ctx, { filename: 'x.pdf', bytes: pdfBytes() });
    const own = { description: 'Eigen tekst', ledgerAccountId: await accountId(T.administrationId, '4210'), vatCodeId: await vatCodeId(T.administrationId, 'I21'), amountCents: 9000, vatCents: 1890 };
    await updatePurchaseDocumentDraft(T.ctx, { id: second.id, lines: [own] });
    const linked = await updatePurchaseDocumentDraft(T.ctx, { id: second.id, contactId: first.contactId });
    expect(linked.contactId).toBe(first.contactId);
    expect(linked.lines).toHaveLength(1);
    expect(linked.lines).toMatchObject([own]);
  });
});

describe('warnings', () => {
  it('a receipt above EUR 100 without customer details warns (B18) but can be booked', async () => {
    const T = await createTenant('Inkoop B18');
    const doc = await uploadAndBook(
      T,
      answer({ document_type: 'receipt', customer_details_on_document: false, total_amount: '125.35', vat_lines: [{ rate_percent: '9', base_amount: '115.00', vat_amount: '10.35' }] }),
      { supplier: 'Boekhandel', account: '4600' },
    );
    expect(doc.status).toBe('booked');
    expect(doc.warnings.map((w) => w.code)).toContain('simplified_invoice_over_limit');
    extractorAnswers(answer({ document_type: 'receipt', customer_details_on_document: false, total_amount: '99.00', vat_lines: [{ rate_percent: '9', base_amount: '90.83', vat_amount: '8.17' }] }));
    const small = await uploadPurchaseDocument(T.ctx, { filename: 'klein.pdf', bytes: pdfBytes() });
    expect(small.warnings.map((w) => w.code)).not.toContain('simplified_invoice_over_limit');
  });
});

describe('the same purchase invoice twice (B71)', () => {
  let T: Tenant;
  beforeEach(async () => {
    T = await createTenant('Inkoop dubbel');
  });
  /** Uploads other bytes (the photo of the pdf) with this answer; the supplier is matched. */
  async function uploadAgain(a = answer()) {
    extractorAnswers(a);
    return uploadPurchaseDocument(T.ctx, { filename: 'foto.pdf', bytes: pdfBytes() });
  }
  const duplicateWarnings = (d: { warnings: { code: string; purchaseDocumentId?: string }[] }) => d.warnings.filter((w) => w.code.startsWith('duplicate_')).map((w) => [w.code, w.purchaseDocumentId]);
  const inputVat = async () =>
    (await asOwner<{ n: number }>(`select coalesce(sum(amount_cents), 0)::int as n from journal_lines where administration_id = $1 and vat_rubric = '5b'`, [T.administrationId])).rows[0]!.n;

  it('warns on the draft, refuses to book, and books after confirmation with a trace in the audit log', async () => {
    const first = await uploadAndBook(T);
    const second = await uploadAgain(answer({ invoice_number: 'vh 2026 0042' }));
    expect(second.duplicate).toBe(false);
    expect(duplicateWarnings(second)).toEqual([['duplicate_invoice_number', first.id]]);

    const e = await bookPurchaseDocument(T.ctx, { id: second.id, idempotencyKey: 'dubbel-1' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(DuplicatePurchaseError);
    expect(code(e)).toBe('conflict');
    expect((e as DuplicatePurchaseError).duplicates).toMatchObject([{ purchaseDocumentId: first.id }]);
    expect((await getPurchaseDocument(T.ctx, second.id)).status).toBe('draft');
    expect(await inputVat()).toBe(2100);

    // A refusal does not use up the idempotency key.
    const booked = await bookPurchaseDocument(T.ctx, { id: second.id, confirmDuplicate: true, idempotencyKey: 'dubbel-1' });
    expect(booked.status).toBe('booked');
    const log = await asOwner<{ summary: { confirmedDuplicateOf?: string[] } }>(`select summary from audit_log where action = 'purchase_document.book' and entity_id = $1`, [second.id]);
    expect(log.rows.map((r) => r.summary.confirmedDuplicateOf)).toEqual([[first.id]]);
    // Both booked documents now point to each other.
    expect(duplicateWarnings(await getPurchaseDocument(T.ctx, first.id))).toEqual([['duplicate_invoice_number', second.id]]);
  });

  it('the same date and amount without a number warns, but books without confirmation', async () => {
    const receipt = answer({ document_type: 'receipt', invoice_number: null });
    const first = await uploadAndBook(T, receipt);
    const second = await uploadAgain(receipt);
    expect(duplicateWarnings(second)).toEqual([['duplicate_date_amount', first.id]]);
    expect((await bookPurchaseDocument(T.ctx, { id: second.id })).status).toBe('booked');
  });

  it('another draft with the same number warns only; the one booked last needs confirmation', async () => {
    const supplier = (await uploadAndBook(T, answer({ invoice_number: 'EERSTE', invoice_date: '2026-01-02' }))).contactId;
    const a = await uploadAgain();
    const b = await uploadAgain();
    expect([a.contactId, b.contactId]).toEqual([supplier, supplier]);
    expect(duplicateWarnings(b)).toEqual([['duplicate_invoice_number', a.id]]);
    expect((await bookPurchaseDocument(T.ctx, { id: a.id })).status).toBe('booked');
    expect(code(await bookPurchaseDocument(T.ctx, { id: b.id }).catch((x: unknown) => x))).toBe('conflict');
  });

  it('two bookings at the same time cannot both miss the other', async () => {
    await uploadAndBook(T, answer({ invoice_number: 'EERSTE', invoice_date: '2026-01-02' }));
    const drafts = [await uploadAgain(), await uploadAgain()];
    const results = await Promise.allSettled(drafts.map((d) => bookPurchaseDocument(T.ctx, { id: d.id })));
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(code((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason)).toBe('conflict');
  });

  it('a subscription, another supplier with the same number and a credit note give no warning', async () => {
    await uploadAndBook(T);
    expect(duplicateWarnings(await uploadAgain(answer({ invoice_number: 'VH-2026-0043', invoice_date: '2026-04-02' })))).toEqual([]);
    expect(duplicateWarnings(await uploadAgain(answer({ document_type: 'credit_note' })))).toEqual([]);
    const other = await uploadAndBook(T, answer({ supplier: { name: 'Andere Leverancier', vat_id: null, kvk_number: null, country_code: 'NL', iban: null } }));
    expect(duplicateWarnings(other)).toEqual([]);
  });

  it('a reversed document does not count: its replacement books without confirmation', async () => {
    const first = await uploadAndBook(T);
    const draft = await reversePurchaseDocument(T.ctx, { id: first.id, date: '2026-03-20' });
    expect(duplicateWarnings(draft)).toEqual([]);
    expect((await bookPurchaseDocument(T.ctx, { id: draft.id })).status).toBe('booked');
  });

  it('never compares with documents of another administration', async () => {
    const mine = await uploadAndBook(T);
    const O = await createTenant('Inkoop dubbel ander');
    const theirs = await uploadAndBook(O);
    expect(duplicateWarnings(mine)).toEqual([]);
    expect(duplicateWarnings(theirs)).toEqual([]);
  });
});

describe('private payment and reversal', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await createTenant('Inkoop privé');
  });

  it('a receipt paid privately: D creditors, C private deposits; the document is settled', async () => {
    const doc = await uploadAndBook(T, answer(), { supplier: 'Privé Winkel' });
    const paid = await registerPrivatePayment(T.ctx, { id: doc.id, date: '2026-03-03' });
    expect(paid).toMatchObject({ openCents: 0, paid: true });
    expect(paid.privatePaymentEntryIds).toHaveLength(1);
    expect(await bookingLines(doc.id, 'private_payment')).toEqual([
      ['1600', 12100, null, null],
      ['0510', -12100, null, null],
    ]);
    expect(code(await registerPrivatePayment(T.ctx, { id: doc.id }).catch((x: unknown) => x))).toBe('validation');
    // A paid document cannot be reversed until the payment is.
    const e = await reversePurchaseDocument(T.ctx, { id: doc.id, date: '2026-03-10' }).catch((x: unknown) => x);
    expect((e as Error).message).toMatch(/betaald/);
    await reverseJournalEntry(T.ctx, { entryId: paid.privatePaymentEntryIds[0]!, date: '2026-03-04' });
    const reopened = await getPurchaseDocument(T.ctx, doc.id);
    expect(reopened).toMatchObject({ openCents: 12100, paid: false, privatePaymentEntryIds: [] });
  });

  it('a private payment on the wrong document is taken back, after which the document can be reversed (B122)', async () => {
    const doc = await uploadAndBook(T, answer({ invoice_number: 'PR-2' }), { supplier: 'Verkeerde Bon' });
    const error = (e: unknown) => (e as Error).message;
    expect(await reversePrivatePayment(T.ctx, { id: doc.id, date: '2026-03-10' }).catch(error)).toMatch(/geen boeking 'Privé betaald'/);
    await registerPrivatePayment(T.ctx, { id: doc.id, date: '2026-03-05' });
    expect(await reversePurchaseDocument(T.ctx, { id: doc.id, date: '2026-03-10' }).catch(error)).toMatch(/Draai eerst 'Privé betaald' terug/);
    expect(await reversePrivatePayment(T.ctx, { id: doc.id, date: '2026-03-04' }).catch(error)).toMatch(/niet eerder gedateerd/);
    const open = await reversePrivatePayment(T.ctx, { id: doc.id, date: '2026-03-06' });
    expect(open).toMatchObject({ status: 'booked', openCents: 12100, paid: false, privatePaymentEntryIds: [] });
    const lines = await asOwner<{ code: string; total: number; n: number }>(
      `select a.code, sum(l.amount_cents)::int as total, count(*)::int as n from journal_entries e join journal_lines l on l.entry_id = e.id join ledger_accounts a on a.id = l.ledger_account_id
        where e.purchase_document_id = $1 and e.source_type = 'private_payment' group by a.code order by a.code`,
      [doc.id],
    );
    expect(lines.rows).toEqual([{ code: '0510', total: 0, n: 2 }, { code: '1600', total: 0, n: 2 }]);
    expect(await reversePrivatePayment(T.ctx, { id: doc.id, date: '2026-03-10' }).catch(error)).toMatch(/geen boeking/);
    // It can be paid privately again, and taken back again.
    await registerPrivatePayment(T.ctx, { id: doc.id, date: '2026-03-07' });
    expect((await reversePrivatePayment(T.ctx, { id: doc.id, date: '2026-03-07' })).openCents).toBe(12100);
    expect((await reversePurchaseDocument(T.ctx, { id: doc.id, date: '2026-03-10' })).status).toBe('draft');
  });

  it('reversing makes a reversal entry and a new draft with the same file and lines', async () => {
    const doc = await uploadAndBook(T, answer({ invoice_number: 'TB-1' }), { supplier: 'Tegenboek BV' });
    const draft = await reversePurchaseDocument(T.ctx, { id: doc.id, date: '2026-03-20' });
    expect(draft).toMatchObject({ status: 'draft', replacesId: doc.id, documentId: doc.documentId, contactId: doc.contactId, totalCents: 12100 });
    expect(draft.lines.map((l) => [l.vatCode, l.amountCents])).toEqual([['I21', 10000]]);
    const old = await getPurchaseDocument(T.ctx, doc.id);
    expect(old).toMatchObject({ status: 'reversed', replacedById: draft.id, openCents: 0 });
    const reversal = await asOwner<{ total: number; n: number; date: string }>(
      `select sum(l.amount_cents)::int as total, count(*)::int as n, min(e.date)::text as date from journal_entries e join journal_lines l on l.entry_id = e.id where e.reverses_entry_id = $1`,
      [doc.journalEntryId],
    );
    expect(reversal.rows[0]).toEqual({ total: 0, n: 3, date: '2026-03-20' });
    // The generic reversal refuses purchase bookings, the reversal itself cannot be reversed again.
    expect(code(await reverseJournalEntry(T.ctx, { entryId: doc.journalEntryId!, date: '2026-03-21' }).catch((x: unknown) => x))).toBe('validation');
    expect(code(await reversePurchaseDocument(T.ctx, { id: doc.id, date: '2026-03-21' }).catch((x: unknown) => x))).toBe('validation');
    const rebooked = await bookPurchaseDocument(T.ctx, { id: draft.id });
    expect(rebooked.status).toBe('booked');
  });
});

describe('upload through a one-time URL (request_document_upload)', () => {
  it('accepts one file, refuses other bytes and a tampered or foreign URL', async () => {
    const T = await createTenant('Inkoop upload-url');
    extractorAnswers(answer());
    const { uploadUrl } = await requestDocumentUpload(T.ctx, { idempotencyKey: 'url-1' });
    expect((await requestDocumentUpload(T.ctx, { idempotencyKey: 'url-1' })).uploadUrl).toBe(uploadUrl);
    const url = new URL(uploadUrl);
    url.searchParams.set('filename', 'factuur.pdf');
    const bytes = pdfBytes();
    const res = await uploadViaUrl(new Request(url, { method: 'POST', body: bytes }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; status: string; journalEntryId: string | null };
    expect(body).toMatchObject({ status: 'draft', journalEntryId: null });
    expect((await getPurchaseDocument(T.ctx, body.id)).id).toBe(body.id);
    expect((await uploadViaUrl(new Request(url, { method: 'POST', body: bytes }))).status).toBe(201);
    expect((await uploadViaUrl(new Request(url, { method: 'POST', body: pdfBytes() }))).status).toBe(409);
    const tampered = new URL(url);
    tampered.searchParams.set('a', (await createTenant('Ander')).administrationId);
    expect((await uploadViaUrl(new Request(tampered, { method: 'POST', body: pdfBytes() }))).status).toBe(403);
  });
});

describe('database: booked documents are immutable for the app role', () => {
  it('UPDATE and DELETE of a booked document and its lines fail; only the reversal transition passes', async () => {
    const T = await createTenant('Inkoop db');
    const doc = await uploadAndBook(T, answer(), { supplier: 'Db BV' });
    const ctx = { userId: T.userId, administrationId: T.administrationId };
    for (const stmt of [
      `update purchase_documents set total_cents = 1, subtotal_cents = 1, vat_cents = 0 where id = '${doc.id}'`,
      `update purchase_documents set invoice_number = 'X' where id = '${doc.id}'`,
      `delete from purchase_documents where id = '${doc.id}'`,
      `update purchase_document_lines set amount_cents = 1 where purchase_document_id = '${doc.id}'`,
      `delete from purchase_document_lines where purchase_document_id = '${doc.id}'`,
      `update purchase_documents set status = 'draft' where id = '${doc.id}'`,
      `update purchase_documents set status = 'reversed' where id = '${doc.id}'`,
    ]) {
      const e = await inAppTransaction(ctx, async (c) => {
        await c.query(stmt);
      });
      expect(e?.message, stmt).toMatch(/cannot be changed|cannot be deleted|reversal entry/);
    }
  });

  it('a finished extraction cannot be changed; a draft cannot be inserted as booked', async () => {
    const T = await createTenant('Inkoop db 2');
    extractorAnswers(answer());
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'a.pdf', bytes: pdfBytes() });
    const ctx = { userId: T.userId, administrationId: T.administrationId };
    const e1 = await inAppTransaction(ctx, async (c) => {
      await c.query(`update extractions set error = 'x', status = 'failed', result = null where id = (select extraction_id from purchase_documents where id = $1)`, [doc.id]);
    });
    expect(e1?.message).toMatch(/finished extraction/);
    const e2 = await inAppTransaction(ctx, async (c) => {
      await c.query(`insert into purchase_documents (administration_id, status, contact_id, invoice_date, subtotal_cents, vat_cents, total_cents, booked_at) values ($1, 'booked', null, '2026-01-01', 0, 0, 0, now())`, [T.administrationId]);
    });
    expect(e2).toBeDefined();
  });

  it('a journal entry cannot refer to a draft purchase document', async () => {
    const T = await createTenant('Inkoop db 3');
    extractorAnswers(answer());
    const doc = await uploadPurchaseDocument(T.ctx, { filename: 'a.pdf', bytes: pdfBytes() });
    const e = await inAppTransaction({ userId: T.userId, administrationId: T.administrationId }, async (c) => {
      await c.query(
        `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, purchase_document_id, created_via) values ($1, 999, '2026-01-01', '2026-01-01', 'x', 'purchase_document', $2, 'ui')`,
        [T.administrationId, doc.id],
      );
    });
    expect(e?.message).toMatch(/booked purchase document/);
  });
});
