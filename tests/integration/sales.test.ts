import '../helpers/storage';
import { extractText } from 'unpdf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePdfBrowser } from '../../src/lib/pdf/render';
import { ServiceError } from '../../src/services/context';
import { getJournalEntry, reverseJournalEntry } from '../../src/services/journal';
import {
  createCreditNoteDraft,
  deleteSalesInvoiceDraft,
  finalizeSalesInvoice,
  getInvoiceNumbering,
  getSalesInvoice,
  getSalesInvoicePdf,
  listSalesInvoices,
  setInvoiceNumbering,
  updateSalesInvoiceDraft,
} from '../../src/services/sales-invoices';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../helpers/db';
import { completeSeller, draft, dutchCustomer, finalInvoice, germanCustomer } from '../helpers/sales';

// PLAN.md fase 3: numbering, immutability, journal entries, credit notes, PDF and refusals.

const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));

afterAll(async () => {
  await closePdfBrowser();
});

/** Journal lines of an entry as [account code, amount, rubric, component]. */
async function entryLines(entryId: string) {
  const r = await asOwner<{ code: string; amount_cents: number; vat_rubric: string | null; vat_component: string | null; sales_invoice_id: string | null; contact_id: string | null }>(
    `select a.code, l.amount_cents::int, l.vat_rubric, l.vat_component, l.sales_invoice_id, l.contact_id
       from journal_lines l join ledger_accounts a on a.id = l.ledger_account_id where l.entry_id = $1 order by l.line_no`,
    [entryId],
  );
  return r.rows;
}

describe('numbering (B13)', () => {
  let T: Awaited<ReturnType<typeof createTenant>>;
  let customer: string;
  beforeAll(async () => {
    T = await createTenant('Nummering BV');
    await completeSeller(T.ctx);
    customer = (await dutchCustomer(T.ctx)).id;
  });

  it('a draft has no number; finalizing gives the first number of the year of the invoice date', async () => {
    const d = await draft(T.ctx, customer, { invoiceDate: '2025-12-31' });
    expect(d.number).toBeNull();
    expect(d.status).toBe('draft');
    const f = await finalizeSalesInvoice(T.ctx, { id: d.id });
    expect(f.number).toBe('2025-0001');
    expect(f.status).toBe('final');
    const next = await finalInvoice(T.ctx, customer, { invoiceDate: '2026-01-01' });
    expect(next.number).toBe('2026-0001');
  });

  it('two invoices finalized at the same time get consecutive numbers', async () => {
    const a = await draft(T.ctx, customer, { invoiceDate: '2026-02-01' });
    const b = await draft(T.ctx, customer, { invoiceDate: '2026-02-01' });
    const c = await draft(T.ctx, customer, { invoiceDate: '2026-02-01' });
    const done = await Promise.all([a, b, c].map((d) => finalizeSalesInvoice(T.ctx, { id: d.id })));
    expect(done.map((d) => d.number).sort()).toEqual(['2026-0002', '2026-0003', '2026-0004']);
  });

  it('a failed attempt leaves no gap', async () => {
    await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'vat', '2026-01-01', '2026-03-31')`, [T.administrationId]);
    const locked = await draft(T.ctx, customer, { invoiceDate: '2026-03-10' });
    const err = await finalizeSalesInvoice(T.ctx, { id: locked.id }).catch((e: unknown) => e);
    expect(code(err)).toBe('validation');
    expect((err as ServiceError).message).toBe('De btw-periode van deze boeking is afgesloten.');
    expect((await getSalesInvoice(T.ctx, locked.id)).status).toBe('draft');
    const ok = await finalInvoice(T.ctx, customer, { invoiceDate: '2026-04-02' });
    expect(ok.number).toBe('2026-0005');
  });

  it('a full lock refuses an invoice date in a closed year', async () => {
    await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', '2024-01-01', '2024-12-31')`, [T.administrationId]);
    const d = await draft(T.ctx, customer, { invoiceDate: '2024-11-01', code: 'VVRIJ' });
    const err = await finalizeSalesInvoice(T.ctx, { id: d.id }).catch((e: unknown) => e);
    expect((err as ServiceError).message).toBe('De periode van deze boeking is afgesloten.');
    expect((await getInvoiceNumbering(T.ctx, { invoiceDate: '2024-11-01' })).nextValue).toBe(1);
  });

  it('the next number can be set before the first invoice of a series, and is fixed after', async () => {
    const U = await createTenant('Doornummeren BV');
    await completeSeller(U.ctx);
    const cust = (await dutchCustomer(U.ctx)).id;
    const set = await setInvoiceNumbering(U.ctx, { nextValue: 43, invoiceDate: '2026-05-01' });
    expect(set).toMatchObject({ seriesKey: '2026', nextValue: 43, nextNumber: '2026-0043', editable: true });
    expect((await finalInvoice(U.ctx, cust, { invoiceDate: '2026-05-01' })).number).toBe('2026-0043');
    await expect(setInvoiceNumbering(U.ctx, { nextValue: 10, invoiceDate: '2026-05-01' })).rejects.toSatisfy((e) => code(e) === 'validation');
    expect(await getInvoiceNumbering(U.ctx, { invoiceDate: '2026-05-01' })).toMatchObject({ nextValue: 44, editable: false });
    await setInvoiceNumbering(U.ctx, { format: 'F{jj}.{nnn}', invoiceDate: '2027-01-05' });
    expect((await finalInvoice(U.ctx, cust, { invoiceDate: '2027-01-05' })).number).toBe('F27.001');
    await expect(setInvoiceNumbering(U.ctx, { format: '{jjjj}' })).rejects.toSatisfy((e) => code(e) === 'validation');
  });
});

describe('immutability in the database (as the app role)', () => {
  let T: Awaited<ReturnType<typeof createTenant>>;
  let invoiceId: string;
  beforeAll(async () => {
    T = await createTenant('Onveranderlijk BV');
    await completeSeller(T.ctx);
    invoiceId = (await finalInvoice(T.ctx, (await dutchCustomer(T.ctx)).id)).id;
  });
  const asApp = (sql: string, values: unknown[] = []) => inAppTransaction({ userId: T.userId, administrationId: T.administrationId }, async (c) => void (await c.query(sql, values)));

  it.each([
    ['UPDATE of the invoice', `update sales_invoices set notes = 'x' where id = $1`],
    ['UPDATE of the status back to draft', `update sales_invoices set status = 'draft', number = null, finalized_at = null where id = $1`],
    ['DELETE of the invoice', `delete from sales_invoices where id = $1`],
    ['UPDATE of a line', `update sales_invoice_lines set description = 'x' where invoice_id = $1`],
    ['DELETE of a line', `delete from sales_invoice_lines where invoice_id = $1`],
    [
      'INSERT of a line',
      `insert into sales_invoice_lines (administration_id, invoice_id, position, description, quantity_milli, unit_price_cents, line_total_cents, vat_code_id, vat_rate_bps, revenue_account_id)
       select administration_id, invoice_id, 99, 'x', 1000, 1, 1, vat_code_id, vat_rate_bps, revenue_account_id from sales_invoice_lines where invoice_id = $1 limit 1`,
    ],
  ])('%s fails', async (_, sql) => {
    const err = await asApp(sql, [invoiceId]);
    expect(err?.message).toMatch(/final sales invoice|cannot be (changed|deleted)/i);
    const r = await asOwner<{ status: string; notes: string | null }>('select status, notes from sales_invoices where id = $1', [invoiceId]);
    expect(r.rows[0]).toEqual({ status: 'final', notes: null });
  });

  it('a final invoice without journal entry fails at commit', async () => {
    const d = await draft(T.ctx, (await dutchCustomer(T.ctx, { companyName: 'Zonder boeking' })).id);
    const err = await asApp(
      `update sales_invoices set status = 'final', number = 'X-1', due_date = invoice_date, seller_snapshot = '{}', buyer_snapshot = '{}', vat_snapshot = '{}',
              subtotal_cents = 10000, vat_cents = 2100, total_cents = 12100, finalized_at = now() where id = $1`,
      [d.id],
    );
    expect(err?.message).toMatch(/needs exactly one journal entry/);
  });

  it('a journal entry cannot refer to a draft invoice', async () => {
    const d = await draft(T.ctx, (await dutchCustomer(T.ctx, { companyName: 'Concept-ref' })).id);
    const err = await asApp(
      `insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, sales_invoice_id, created_via) values ($1, 999, '2026-06-01', '2026-06-01', 'x', 'sales_invoice', $2, 'ui')`,
      [T.administrationId, d.id],
    );
    expect(err?.message).toMatch(/final sales invoice/);
  });

  it('the services refuse to edit, delete or reverse a final invoice', async () => {
    await expect(updateSalesInvoiceDraft(T.ctx, { id: invoiceId, notes: 'x' })).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(deleteSalesInvoiceDraft(T.ctx, { id: invoiceId })).rejects.toSatisfy((e) => code(e) === 'validation');
    await expect(finalizeSalesInvoice(T.ctx, { id: invoiceId })).rejects.toSatisfy((e) => code(e) === 'validation');
    const inv = await getSalesInvoice(T.ctx, invoiceId);
    await expect(reverseJournalEntry(T.ctx, { entryId: inv.journalEntryId!, date: '2026-07-01' })).rejects.toThrow('creditfactuur');
  });

  it('a save or finalize based on an older version of the draft is refused and changes nothing', async () => {
    const opened = await draft(T.ctx, (await dutchCustomer(T.ctx, { companyName: 'Twee schermen' })).id);
    // Meanwhile someone else (another tab, or the MCP connector) sets the delivery date.
    const newer = await updateSalesInvoiceDraft(T.ctx, { id: opened.id, deliveryDate: '2026-06-10' });
    expect(newer.version).not.toBe(opened.version);

    const stale = { id: opened.id, deliveryDate: null, reference: 'oud scherm', expectedVersion: opened.version };
    await expect(updateSalesInvoiceDraft(T.ctx, stale)).rejects.toSatisfy((e) => code(e) === 'conflict');
    await expect(finalizeSalesInvoice(T.ctx, { id: opened.id, expectedVersion: opened.version })).rejects.toSatisfy((e) => code(e) === 'conflict');
    expect(await getSalesInvoice(T.ctx, opened.id)).toEqual(newer);

    // With the current version both go through.
    const saved = await updateSalesInvoiceDraft(T.ctx, { id: opened.id, reference: 'nieuw scherm', expectedVersion: newer.version });
    expect(saved).toMatchObject({ deliveryDate: '2026-06-10', reference: 'nieuw scherm' });
    expect((await finalizeSalesInvoice(T.ctx, { id: opened.id, expectedVersion: saved.version })).status).toBe('final');
  });

  it('a draft can be edited and deleted', async () => {
    const d = await draft(T.ctx, (await dutchCustomer(T.ctx, { companyName: 'Wegwerp' })).id);
    const u = await updateSalesInvoiceDraft(T.ctx, { id: d.id, reference: 'PO-1', lines: [{ description: 'Uur', quantityMilli: 1500, unitPriceCents: 8000 }] });
    expect(u).toMatchObject({ reference: 'PO-1', subtotalCents: 12000, vatCents: 2520, totalCents: 14520 });
    await deleteSalesInvoiceDraft(T.ctx, { id: d.id });
    await expect(getSalesInvoice(T.ctx, d.id)).rejects.toSatisfy((e) => code(e) === 'not_found');
  });
});

describe('journal entries (paragraph 7) and credit notes', () => {
  let T: Awaited<ReturnType<typeof createTenant>>;
  beforeAll(async () => {
    T = await createTenant('Journaal BV');
    await completeSeller(T.ctx);
  });

  it('an invoice at 21% books D Debtors, C Revenue (1a base), C VAT payable (1a VAT)', async () => {
    const c = await dutchCustomer(T.ctx);
    const inv = await finalInvoice(T.ctx, c.id, { quantityMilli: 2000, amountCents: 10000 });
    expect(inv).toMatchObject({ subtotalCents: 20000, vatCents: 4200, totalCents: 24200, openCents: 24200, paid: false });
    const entry = await getJournalEntry(T.ctx, inv.journalEntryId!);
    expect(entry).toMatchObject({ date: '2026-06-15', vatDate: '2026-06-15', sourceType: 'sales_invoice' });
    expect(await entryLines(inv.journalEntryId!)).toEqual([
      { code: '1100', amount_cents: 24200, vat_rubric: null, vat_component: null, sales_invoice_id: inv.id, contact_id: c.id },
      { code: '8000', amount_cents: -20000, vat_rubric: '1a', vat_component: 'base', sales_invoice_id: null, contact_id: null },
      { code: '1500', amount_cents: -4200, vat_rubric: '1a', vat_component: 'vat', sales_invoice_id: null, contact_id: null },
    ]);
  });

  it('EU services: no VAT, rubric 3b, VAT date is the delivery date (B6, O6), reverse charge note', async () => {
    const c = await germanCustomer(T.ctx);
    const inv = await finalInvoice(T.ctx, c.id, { code: 'VEUD', invoiceDate: '2026-07-03', deliveryDate: '2026-06-30' });
    expect(inv).toMatchObject({ subtotalCents: 10000, vatCents: 0, totalCents: 10000 });
    const entry = await getJournalEntry(T.ctx, inv.journalEntryId!);
    expect(entry).toMatchObject({ date: '2026-07-03', vatDate: '2026-06-30' });
    expect((await entryLines(inv.journalEntryId!)).map((l) => [l.code, l.amount_cents, l.vat_rubric])).toEqual([
      ['1100', 10000, null],
      ['8100', -10000, '3b'],
    ]);
  });

  it('a credit note is the mirror image and settles the open item of the original', async () => {
    const c = await dutchCustomer(T.ctx, { companyName: 'Credit BV' });
    const inv = await finalInvoice(T.ctx, c.id, { amountCents: 12345 });
    const cn = await createCreditNoteDraft(T.ctx, { invoiceId: inv.id, invoiceDate: '2026-08-01' });
    expect(cn).toMatchObject({ kind: 'credit_note', status: 'draft', creditedInvoiceId: inv.id, creditedInvoiceNumber: inv.number, totalCents: inv.totalCents });
    const done = await finalizeSalesInvoice(T.ctx, { id: cn.id });
    expect(done.number).toMatch(/^2026-\d{4}$/);
    const original = await entryLines(inv.journalEntryId!);
    const credit = await entryLines(done.journalEntryId!);
    expect(credit.map((l) => [l.code, -l.amount_cents, l.vat_rubric, l.vat_component])).toEqual(original.map((l) => [l.code, l.amount_cents, l.vat_rubric, l.vat_component]));
    expect(credit[0]?.sales_invoice_id).toBe(inv.id);
    expect((await getJournalEntry(T.ctx, done.journalEntryId!)).vatDate).toBe('2026-08-01');
    expect((await getSalesInvoice(T.ctx, inv.id)).openCents).toBe(0);
    expect((await getSalesInvoice(T.ctx, inv.id)).paid).toBe(true);
    expect((await getSalesInvoice(T.ctx, done.id)).openCents).toBe(0);
    // Nothing left to credit.
    const again = await createCreditNoteDraft(T.ctx, { invoiceId: inv.id });
    await expect(finalizeSalesInvoice(T.ctx, { id: again.id })).rejects.toSatisfy((e) => code(e) === 'validation');
  });

  it('a partial credit note reduces the open amount', async () => {
    const c = await dutchCustomer(T.ctx, { companyName: 'Deels BV' });
    const inv = await finalInvoice(T.ctx, c.id, { amountCents: 10000 });
    const cn = await createCreditNoteDraft(T.ctx, { invoiceId: inv.id });
    await updateSalesInvoiceDraft(T.ctx, { id: cn.id, lines: [{ description: 'Korting', quantityMilli: 1000, unitPriceCents: 2500, vatCodeId: await vatCodeId(T.administrationId, 'V21') }] });
    await finalizeSalesInvoice(T.ctx, { id: cn.id });
    expect((await getSalesInvoice(T.ctx, inv.id)).openCents).toBe(12100 - 3025);
  });

  it.each([
    { cents: 1250, vat: [263, 262] },
    { cents: 1002, vat: [210, 211] },
  ])('two credit notes of half an invoice settle it to the cent: 2 x $cents (B73)', async ({ cents, vat }) => {
    const c = await dutchCustomer(T.ctx, { companyName: `Helften ${cents} BV` });
    const inv = await finalInvoice(T.ctx, c.id, { quantityMilli: 2000, amountCents: cents });
    const half = async () => [{ description: 'Helft', quantityMilli: 1000, unitPriceCents: cents, vatCodeId: await vatCodeId(T.administrationId, 'V21') }];
    // Both drafts are saved before either is final: finalizing recomputes the VAT.
    const first = await createCreditNoteDraft(T.ctx, { invoiceId: inv.id });
    const second = await createCreditNoteDraft(T.ctx, { invoiceId: inv.id });
    await updateSalesInvoiceDraft(T.ctx, { id: first.id, lines: await half() });
    await updateSalesInvoiceDraft(T.ctx, { id: second.id, lines: await half() });
    expect(await finalizeSalesInvoice(T.ctx, { id: first.id })).toMatchObject({ vatCents: vat[0], creditedBefore: [] });
    expect((await getSalesInvoice(T.ctx, second.id)).creditedBefore).toEqual([{ vatCode: 'V21', rateBps: 2100, baseCents: cents, vatCents: vat[0] }]);
    expect((await updateSalesInvoiceDraft(T.ctx, { id: second.id, lines: await half() })).vatCents).toBe(vat[1]);
    const done = await finalizeSalesInvoice(T.ctx, { id: second.id });
    expect(done.vatCents).toBe(vat[1]);
    expect((await entryLines(done.journalEntryId!)).find((l) => l.vat_component === 'vat')?.amount_cents).toBe(vat[1]);
    expect((await getSalesInvoice(T.ctx, inv.id)).openCents).toBe(0);
  });

  it('VAT that was never invoiced cannot be credited (B77)', async () => {
    const c = await dutchCustomer(T.ctx, { companyName: 'Nultarief BV' });
    const inv = await finalInvoice(T.ctx, c.id, { code: 'V0', amountCents: 121000 });
    const cn = await createCreditNoteDraft(T.ctx, { invoiceId: inv.id });
    const line = async (vat: string, unitPriceCents: number) => [{ description: 'Credit', quantityMilli: 1000, unitPriceCents, vatCodeId: await vatCodeId(T.administrationId, vat) }];
    await updateSalesInvoiceDraft(T.ctx, { id: cn.id, lines: await line('V21', 100000) });
    await expect(finalizeSalesInvoice(T.ctx, { id: cn.id })).rejects.toThrow('btw-code V21');
    await updateSalesInvoiceDraft(T.ctx, { id: cn.id, lines: await line('V0', 121000) });
    expect(await finalizeSalesInvoice(T.ctx, { id: cn.id })).toMatchObject({ vatCents: 0, totalCents: 121000 });
  });

  it('a credit note on a paid invoice is its own negative open item', async () => {
    const c = await dutchCustomer(T.ctx, { companyName: 'Betaald BV' });
    const inv = await finalInvoice(T.ctx, c.id, { amountCents: 10000 });
    // Payment received (phase 5 books this from the bank): D Bank, C Debtors for this invoice.
    await asOwner(
      `with e as (insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 900001, '2026-06-20', '2026-06-20', 'Ontvangst', 'manual', 'system') returning id)
       insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents, sales_invoice_id)
       select $1, e.id, x.n, x.acc, x.amt, x.inv from e, (values (1, $2::uuid, 12100, null::uuid), (2, $3::uuid, -12100, $4::uuid)) as x(n, acc, amt, inv)`,
      [T.administrationId, await accountId(T.administrationId, '1000'), await accountId(T.administrationId, '1100'), inv.id],
    );
    expect((await getSalesInvoice(T.ctx, inv.id)).paid).toBe(true);
    const cn = await finalizeSalesInvoice(T.ctx, { id: (await createCreditNoteDraft(T.ctx, { invoiceId: inv.id })).id });
    expect((await entryLines(cn.journalEntryId!))[0]).toMatchObject({ code: '1100', amount_cents: -12100, sales_invoice_id: cn.id });
    expect((await getSalesInvoice(T.ctx, cn.id)).openCents).toBe(-12100);
  });

  it('lists show final documents with their open amount', async () => {
    const page = await listSalesInvoices(T.ctx, { status: 'final', kind: 'credit_note' });
    expect(page.items.length).toBeGreaterThanOrEqual(3);
    expect(page.items.every((i) => i.kind === 'credit_note' && i.number !== null && i.openCents !== null)).toBe(true);
  });
});

describe('finalization refusals', () => {
  let T: Awaited<ReturnType<typeof createTenant>>;
  beforeAll(async () => {
    T = await createTenant('Weigering BV');
  });

  it('refuses without the mandatory seller data, with Dutch messages per problem', async () => {
    const d = await draft(T.ctx, (await dutchCustomer(T.ctx)).id);
    const err = (await finalizeSalesInvoice(T.ctx, { id: d.id }).catch((e: unknown) => e)) as ServiceError;
    expect(err.code).toBe('validation');
    expect((err.details as { code: string }[]).map((e) => e.code)).toEqual(expect.arrayContaining(['seller_address', 'seller_vat_id', 'seller_kvk']));
    expect(err.message).toContain('KVK-nummer');
    expect((await getSalesInvoice(T.ctx, d.id)).number).toBeNull();
  });

  it('refuses a reverse charge code without the customer VAT id (B14)', async () => {
    await completeSeller(T.ctx);
    const d = await draft(T.ctx, (await dutchCustomer(T.ctx, { companyName: 'Geen btw-id BV' })).id, { code: 'VVERL' });
    const err = (await finalizeSalesInvoice(T.ctx, { id: d.id }).catch((e: unknown) => e)) as ServiceError;
    expect(err.code).toBe('validation');
    expect((err.details as { code: string }[]).map((e) => e.code)).toEqual(['buyer_vat_id']);
    expect((await getInvoiceNumbering(T.ctx, { invoiceDate: '2026-06-15' })).nextValue).toBe(1);
  });
});

describe('PDF', () => {
  let T: Awaited<ReturnType<typeof createTenant>>;
  beforeAll(async () => {
    T = await createTenant('Pdf BV');
    await completeSeller(T.ctx, 'Pdf Studio');
  });
  const text = async (bytes: Uint8Array) => (await extractText(new Uint8Array(bytes), { mergePages: true })).text.replace(/\s+/g, ' ');

  it('contains every mandatory invoice field (B11, B12, B16) and is stored once', async () => {
    const c = await dutchCustomer(T.ctx, { companyName: 'Afnemer BV' });
    const inv = await finalInvoice(T.ctx, c.id, { quantityMilli: 1500, amountCents: 8000, deliveryDate: '2026-06-10' });
    const pdf = await getSalesInvoicePdf(T.ctx, inv.id);
    expect(Buffer.from(pdf.bytes.subarray(0, 5)).toString()).toBe('%PDF-');
    expect(pdf.filename).toBe(`factuur-${inv.number}.pdf`);
    const t = await text(pdf.bytes);
    for (const expected of [
      'Pdf Studio Eenmanszaak', // seller name
      'Kanaalweg 1',
      '3526 KL',
      'Utrecht',
      'Afnemer BV', // buyer name and address
      'Marktplein 2',
      'Gouda',
      'Btw-id: NL123456789B01', // B16
      'KVK: 12345678', // B12
      'Factuurdatum 15-06-2026',
      `Factuurnummer ${inv.number}`,
      'Leverdatum 10-06-2026',
      'Ontwikkelwerk', // nature of the service
      '1,5', // quantity
      'EUR 80,00', // unit price
      '21%',
      'EUR 120,00', // amount excl. VAT
      'EUR 25,20', // VAT amount
      'EUR 145,20',
    ]) {
      expect(t, expected).toContain(expected);
    }
    const again = await getSalesInvoicePdf(T.ctx, inv.id);
    expect(again.documentId).toBe(pdf.documentId);
    expect((await getSalesInvoice(T.ctx, inv.id)).pdfDocumentId).toBe(pdf.documentId);
  });

  it('reverse charge: the text and both VAT ids (B14)', async () => {
    const inv = await finalInvoice(T.ctx, (await germanCustomer(T.ctx)).id, { code: 'VEUD' });
    const t = await text((await getSalesInvoicePdf(T.ctx, inv.id)).bytes);
    expect(t).toContain('Btw verlegd');
    expect(t).toContain('DE123456789');
    expect(t).toContain('NL123456789B01');
    expect(t).toContain('Duitsland');
  });

  it('a credit note names the original invoice (B15) and shows negative amounts', async () => {
    const inv = await finalInvoice(T.ctx, (await dutchCustomer(T.ctx, { companyName: 'Retour BV' })).id);
    const cn = await finalizeSalesInvoice(T.ctx, { id: (await createCreditNoteDraft(T.ctx, { invoiceId: inv.id, invoiceDate: '2026-06-20' })).id });
    const pdf = await getSalesInvoicePdf(T.ctx, cn.id);
    const t = await text(pdf.bytes);
    expect(t).toContain('Creditfactuur');
    expect(t).toContain(`Creditering van factuur ${inv.number} van 15-06-2026`);
    expect(t).toContain('EUR -121,00');
    expect(pdf.filename).toBe(`creditfactuur-${cn.number}.pdf`);
  });

  it('a draft renders as a preview and is not stored', async () => {
    const d = await draft(T.ctx, (await dutchCustomer(T.ctx, { companyName: 'Concept BV' })).id);
    const pdf = await getSalesInvoicePdf(T.ctx, d.id);
    expect(pdf.documentId).toBeNull();
    expect(await text(pdf.bytes)).toContain('CONCEPT');
  });
});
