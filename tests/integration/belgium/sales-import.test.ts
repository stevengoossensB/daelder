import '../../helpers/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePools } from '../../../src/db/pools';
import { closePdfBrowser } from '../../../src/lib/pdf/render';
import { updateAdministration } from '../../../src/services/administration';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../../src/services/bank';
import { closeVatPeriod } from '../../../src/services/belgium/closing';
import { getBelgianVatReport, getClientListing } from '../../../src/services/belgium/reports';
import { importSalesInvoices, previewSalesImport } from '../../../src/services/belgium/sales-import';
import { listContacts, updateContact } from '../../../src/services/contacts';
import { type Ctx } from '../../../src/services/context';
import { createLedgerAccount } from '../../../src/services/ledger-accounts';
import { createManualEntryDraft, postManualEntry } from '../../../src/services/manual-entries';
import { getProfitAndLoss, getTrialBalance, listOpenItems } from '../../../src/services/reports';
import { createCreditNoteDraft, finalizeSalesInvoice, getInvoiceNumbering, getSalesInvoice, getSalesInvoicePdf, listSalesInvoices, setInvoiceNumbering } from '../../../src/services/sales-invoices';
import { ingCsv } from '../../helpers/bank';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { accountId, asOwner, createTenant, inAppTransaction, vatCodeId } from '../../helpers/db';
import { finalInvoice } from '../../helpers/sales';
import { type UblOptions, ublBytes } from '../../helpers/ubl';

// BE55 and BE56: sales invoices from an earlier program. Every invoice here is invented.

const text = (s: string) => new TextEncoder().encode(s);
const pdf = (name: string) => ({ filename: `${name}.pdf`, bytes: text(`%PDF-1.4 ${name}`) });
const HEADER = 'Factuurnummer;Datum;Vervaldatum;Klant;Btw-nummer;Excl. btw;Btw;Totaal;Openstaand;Creditnota van factuur';
const csv = (...rows: string[]) => ({ filename: 'facturen.csv', bytes: text([HEADER, ...rows].join('\r\n')) });
/** An e-invoice that this administration sent. */
const sent = (o: UblOptions) => ({ filename: `${o.id}.xml`, bytes: ublBytes({ supplier: { name: 'Frugal Test', vatId: 'BE0999999922', enterprise: '0999999922' }, buyer: { name: 'Klant Een BV', vatId: 'BE0876543270' }, ...o }) });

type Files = Parameters<typeof previewSalesImport>[1]['files'];
type More = Partial<Omit<Parameters<typeof importSalesInvoices>[1], 'files' | 'token'>>;
async function importAll(ctx: Ctx, files: Files, { numbers, open, openAccountId, idempotencyKey, ...options }: More = {}) {
  const preview = await previewSalesImport(ctx, { files, ...options });
  const chosen = numbers ?? preview.rows.filter((r) => r.treatment !== 'refused').map((r) => r.number!);
  return { preview, result: await importSalesInvoices(ctx, { files, ...options, open, openAccountId, idempotencyKey, token: preview.token, numbers: chosen }) };
}

/** Books that start on 1 January 2026, with what customers owed on that day. */
async function tenant(name: string, owedCents = 0) {
  const T = await createBelgianTenant(name, 'owner', { legalForm: 'company' });
  await completeBelgianSeller(T.ctx, name);
  await updateAdministration(T.ctx, { bookkeepingStartDate: '2026-01-01' });
  if (owedCents) {
    await createLedgerAccount(T.ctx, { code: '400900', name: 'Handelsdebiteuren uit de vorige boekhouding', type: 'asset' });
    const line = async (code: string, amountCents: number) => ({ ledgerAccountId: await accountId(T.administrationId, code), amountCents });
    const d = await createManualEntryDraft(T.ctx, { date: '2026-01-01', description: 'Beginbalans', lines: [await line('400900', owedCents), await line('140000', -owedCents)] });
    await postManualEntry(T.ctx, { id: d.id });
  }
  return T;
}

const invoices = async (ctx: Ctx) => new Map((await listSalesInvoices(ctx, { limit: 100 })).items.map((i) => [i.number, i]));
const reports = async (ctx: Ctx) => ({
  trial: [await getTrialBalance(ctx, { year: 2025 }), await getTrialBalance(ctx, { year: 2026 })],
  result: [await getProfitAndLoss(ctx, { year: 2025 }), await getProfitAndLoss(ctx, { year: 2026 })],
  vat: [await getBelgianVatReport(ctx, { year: 2025, quarter: 4 }), await getBelgianVatReport(ctx, { year: 2026, quarter: 1 })],
  listing: [await getClientListing(ctx, { year: 2025 }), await getClientListing(ctx, { year: 2026 })],
});
async function entry(invoiceId: string) {
  const r = await asOwner<{ date: string; code: string; cents: number; vat_rubric: string | null }>(
    `select e.date::text, a.code, l.amount_cents::int as cents, l.vat_rubric from journal_entries e join journal_lines l on l.entry_id = e.id join ledger_accounts a on a.id = l.ledger_account_id
      where e.sales_invoice_id = $1 order by l.line_no`,
    [invoiceId],
  );
  return r.rows.map((x) => [x.date, x.code, x.cents, x.vat_rubric]);
}

afterAll(async () => {
  await closePdfBrowser();
  await closePools();
});

describe('paid invoices of the old books', () => {
  let T: Awaited<ReturnType<typeof tenant>>;
  const files = [
    csv('OUD-7;15/03/2024;14/04/2024;Klant Een BV;BE 0876.543.270;100,00;21,00;121,00;0;', 'OUD-8;20/11/2025;;Klant Twee BV;;1.000,05;210,01;1.210,06;0;', 'CN-1;01/12/2025;;Klant Twee BV;;-100,00;-21,00;-121,00;0;OUD-8'),
    pdf('Factuur OUD-7'),
    pdf('onbekend'),
  ];
  beforeAll(async () => {
    T = await tenant('Import oud');
  });

  it('come in with their number, date and amounts, and change no report, return or listing', async () => {
    const before = await reports(T.ctx);
    const numbering = await getInvoiceNumbering(T.ctx);
    const { preview, result } = await importAll(T.ctx, files);
    expect(preview.rows.map((r) => [r.number, r.kind, r.treatment, r.hasPdf])).toEqual([['OUD-7', 'invoice', 'reference', true], ['OUD-8', 'invoice', 'reference', false], ['CN-1', 'credit_note', 'reference', false]]);
    expect(preview.years).toEqual([
      { year: '2024', invoices: 1, creditNotes: 0, subtotalCents: 10000, vatCents: 2100, totalCents: 12100 },
      { year: '2025', invoices: 1, creditNotes: 1, subtotalCents: 90005, vatCents: 18901, totalCents: 108906 },
    ]);
    expect(preview.warnings.join()).toContain('onbekend.pdf');
    expect(result).toMatchObject({ reference: 3, open: 0, booked: 0, pdfs: 1, contactsCreated: 2, openEntryId: null });

    const all = await invoices(T.ctx);
    expect(all.get('OUD-7')).toMatchObject({ status: 'final', invoiceDate: '2024-03-15', dueDate: '2024-04-14', subtotalCents: 10000, vatCents: 2100, totalCents: 12100, openCents: 0, importTreatment: 'reference' });
    expect(all.get('OUD-8')).toMatchObject({ subtotalCents: 100005, vatCents: 21001, totalCents: 121006 });
    const credit = await getSalesInvoice(T.ctx, all.get('CN-1')!.id);
    expect(credit).toMatchObject({ kind: 'credit_note', totalCents: 12100 });
    expect(await reports(T.ctx)).toEqual(before);
    expect(await getInvoiceNumbering(T.ctx)).toEqual(numbering);
    expect((await listContacts(T.ctx, {})).items.map((c) => [c.companyName, c.vatId]).sort()).toEqual([['Klant Een BV', 'BE0876543270'], ['Klant Twee BV', null]]);
  });

  it('twice the same file adds nothing', async () => {
    const { preview, result } = await importAll(T.ctx, files);
    expect(preview.rows.map((r) => r.treatment)).toEqual(['existing', 'existing', 'existing']);
    expect(result).toEqual({ importId: null, reference: 0, open: 0, booked: 0, pdfs: 0, contactsCreated: 0, openEntryId: null });
    expect((await invoices(T.ctx)).size).toBe(3);
  });

  it('gives the original PDF and never makes one', async () => {
    const all = await invoices(T.ctx);
    const doc = await getSalesInvoicePdf(T.ctx, all.get('OUD-7')!.id);
    expect(new TextDecoder().decode(doc.bytes)).toBe('%PDF-1.4 Factuur OUD-7');
    await expect(getSalesInvoicePdf(T.ctx, all.get('OUD-8')!.id)).rejects.toThrow('vorig programma');
    // The PDF can follow later, and then the invoice has it.
    const { result } = await importAll(T.ctx, [files[0]!, pdf('OUD-8')]);
    expect(result).toMatchObject({ importId: null, pdfs: 1 });
    expect(new TextDecoder().decode((await getSalesInvoicePdf(T.ctx, all.get('OUD-8')!.id)).bytes)).toBe('%PDF-1.4 OUD-8');
  });

  it('refuses the number with other data, a number twice and amounts that do not add up, each with its reason', async () => {
    const p = await previewSalesImport(T.ctx, { files: [csv('OUD-7;15/03/2024;;Klant Een BV;;200,00;42,00;242,00;0;', 'X1;01/02/2024;;K;;10,00;2,10;12,10;0;', 'X1;01/02/2024;;K;;10,00;2,10;12,10;0;', 'X2;01/02/2024;;K;;10,00;2,10;13,00;0;')] });
    expect(p.rows.map((r) => [r.number, r.treatment, r.reason])).toEqual([
      ['OUD-7', 'refused', expect.stringContaining('bestaat al')],
      ['X1', 'refused', expect.stringContaining('twee keer')],
      ['X2', 'refused', expect.stringContaining('niet het totaal')],
    ]);
    await expect(importSalesInvoices(T.ctx, { files: [csv('X2;01/02/2024;;K;;10,00;2,10;13,00;0;')], token: '0'.repeat(64), numbers: ['X2'] })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('stays in its own administration', async () => {
    const other = await tenant('Import buur');
    expect((await previewSalesImport(other.ctx, { files })).rows.map((r) => r.treatment)).toEqual(['reference', 'reference', 'reference']);
    expect((await invoices(other.ctx)).size).toBe(0);
    let seen = -1;
    let own = -1;
    await inAppTransaction({ administrationId: other.administrationId }, async (c) => void (seen = (await c.query('select id from sales_invoice_imports')).rowCount!));
    await inAppTransaction({ administrationId: T.administrationId }, async (c) => void (own = (await c.query('select id from sales_invoice_imports')).rowCount!));
    expect([seen, own]).toEqual([0, 1]);
    const insert = await inAppTransaction({ administrationId: other.administrationId }, async (c) => void (await c.query(`insert into sales_invoice_imports (administration_id, invoice_count, created_by_user_id, created_via) values ($1, 1, 'x', 'ui')`, [T.administrationId])));
    expect(insert?.message).toMatch(/row-level security/);
  });

  it('is fixed in the database: no later addition, change or empty import', async () => {
    const as = (sql: string, values: unknown[] = []) => inAppTransaction({ administrationId: T.administrationId }, async (c) => void (await c.query(sql, values)));
    const [row] = (await asOwner<{ id: string; sales_import_id: string; contact_id: string }>(`select id, sales_import_id, contact_id from sales_invoices where administration_id = $1 and number = 'OUD-7'`, [T.administrationId])).rows;
    expect((await as(`update sales_invoices set total_cents = 1 where id = $1`, [row!.id]))?.message).toMatch(/cannot be changed/);
    expect((await as(`delete from sales_invoices where id = $1`, [row!.id]))?.message).toMatch(/cannot be deleted/);
    expect((await as(`delete from sales_invoice_imports where id = $1`, [row!.sales_import_id]))?.message).toMatch(/permission denied/);
    expect((await as(`insert into sales_invoices (administration_id, kind, contact_id, invoice_date, sales_import_id, import_treatment) values ($1, 'invoice', $2, '2026-01-02', $3, 'booked')`, [T.administrationId, row!.contact_id, row!.sales_import_id]))?.message).toMatch(/only created by their sales invoice import/);
    expect((await as(`insert into sales_invoice_imports (administration_id, invoice_count, created_by_user_id, created_via) values ($1, 1, 'x', 'ui')`, [T.administrationId]))?.message).toMatch(/incomplete/);
  });
});

describe('unpaid invoices of the old books', () => {
  it('get their open amount from the opening balance, and a bank payment closes them', async () => {
    const T = await tenant('Import open', 17100);
    const files = [csv('OUD-20;20/11/2025;20/12/2025;Klant Een BV;BE0876543270;100,00;21,00;121,00;121,00;', 'OUD-21;01/12/2025;;Klant Twee BV;;100,00;21,00;121,00;50,00;')];
    const before = await reports(T.ctx);
    const { preview, result } = await importAll(T.ctx, files);
    expect(preview.rows.map((r) => [r.treatment, r.openCents])).toEqual([['open', 12100], ['open', 5000]]);
    expect(result).toMatchObject({ open: 2, reference: 0, booked: 0 });
    const after = await reports(T.ctx);
    expect([after.result, after.vat, after.listing]).toEqual([before.result, before.vat, before.listing]);
    expect(after.trial[0]).toEqual(before.trial[0]);
    const lines = await asOwner<{ code: string; cents: number }>(`select a.code, l.amount_cents::int as cents from journal_entries e join journal_lines l on l.entry_id = e.id join ledger_accounts a on a.id = l.ledger_account_id where e.manual_entry_id = $1 order by l.line_no`, [result.openEntryId]);
    expect(lines.rows.map((l) => [l.code, l.cents])).toEqual([['400000', 12100], ['400000', 5000], ['400900', -17100]]);

    const inv = (await invoices(T.ctx)).get('OUD-20')!;
    expect(inv.openCents).toBe(12100);
    expect((await listOpenItems(T.ctx, {})).items).toHaveLength(2);
    const bank = await importBankFile(T.ctx, { filename: 'ing.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-01-15', amountCents: 12100, name: 'Klant Een BV', description: 'OUD-20' }]) });
    const [tx] = (await listBankTransactions(T.ctx, { bankAccountId: bank.bankAccountId, status: 'all' })).items;
    await bookBankTransaction(T.ctx, { id: tx!.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: inv.id }] } });
    expect((await invoices(T.ctx)).get('OUD-20')!.openCents).toBe(0);
  });

  it('take the open amount that the user fills in, and refuse more than the opening balance has', async () => {
    const T = await tenant('Import open zelf', 5000);
    const files = [csv('OUD-30;20/11/2025;;Klant BV;;100,00;21,00;121,00;;')];
    await expect(importAll(T.ctx, files, { open: { 'OUD-30': 12100 } })).rejects.toThrow('50,00');
    await expect(importAll(T.ctx, files, { open: { 'OUD-30': 12200 } })).rejects.toThrow('niet meer openstaan');
    expect((await invoices(T.ctx)).size).toBe(0);
    await importAll(T.ctx, files, { open: { 'OUD-30': 5000 } });
    expect((await invoices(T.ctx)).get('OUD-30')).toMatchObject({ totalCents: 12100, openCents: 5000, importTreatment: 'open' });
  });
});

describe('invoices that no books hold yet', () => {
  it('are booked on their own date, with their credit note, and count in VAT and listing', async () => {
    const T = await tenant('Import boeken');
    const files = [
      sent({ id: 'N-1', issueDate: '2026-01-10', vat: [['S', '21', '1000.00', '210.00'], ['S', '6', '100.00', '6.00']], total: '1316.00', pdf: text('%PDF-1.4 N-1') }),
      sent({ id: 'NC-1', creditNote: true, issueDate: '2026-02-05', extra: '', vat: [['S', '21', '200.00', '42.00']], total: '242.00' }),
    ];
    const { result } = await importAll(T.ctx, files);
    expect(result).toMatchObject({ booked: 2, reference: 0, open: 0, pdfs: 1, contactsCreated: 1 });
    const all = await invoices(T.ctx);
    expect(all.get('N-1')).toMatchObject({ invoiceDate: '2026-01-10', totalCents: 131600, openCents: 131600, importTreatment: 'booked' });
    expect(await entry(all.get('N-1')!.id)).toEqual([
      ['2026-01-10', '400000', 131600, null],
      ['2026-01-10', '700000', -100000, '03'],
      ['2026-01-10', '700000', -10000, '01'],
      ['2026-01-10', '451000', -21000, '54'],
      ['2026-01-10', '451000', -600, '54'],
    ]);
    expect(await entry(all.get('NC-1')!.id)).toEqual([
      ['2026-02-05', '400000', -24200, null],
      ['2026-02-05', '700000', 20000, '49'],
      ['2026-02-05', '451000', 4200, '64'],
    ]);
    expect((await getClientListing(T.ctx, { year: 2026 })).items).toMatchObject([{ turnoverCents: 90000, vatCents: 17400 }]);
    expect(new TextDecoder().decode((await getSalesInvoicePdf(T.ctx, all.get('N-1')!.id)).bytes)).toBe('%PDF-1.4 N-1');
    // The next own invoice still starts its series, and a booked one can be credited here.
    const customer = (await belgianCustomer(T.ctx)).id;
    expect((await finalInvoice(T.ctx, customer, { invoiceDate: '2026-02-01' })).number).toBe('2026-0001');
    await updateContact(T.ctx, { id: all.get('N-1')!.contactId, postalCode: '9000' });
    const credit = await createCreditNoteDraft(T.ctx, { invoiceId: all.get('N-1')!.id });
    expect((await finalizeSalesInvoice(T.ctx, { id: credit.id })).kind).toBe('credit_note');
  });

  it('are refused in a closed period, and an invoice to us or from another company too', async () => {
    const T = await tenant('Import gesloten');
    await closeVatPeriod(T.ctx, { year: 2026, quarter: 1 });
    const p = await previewSalesImport(T.ctx, { files: [sent({ id: 'G-1', issueDate: '2026-02-10' }), sent({ id: 'G-2', issueDate: '2025-02-10' }), { filename: 'inkoop.xml', bytes: ublBytes({ id: 'I-1' }) }] });
    expect(p.rows.map((r) => [r.number, r.treatment])).toEqual([['G-1', 'refused'], ['G-2', 'reference'], ['I-1', 'refused']]);
    expect(p.rows[0]!.reason).toContain('afgesloten');
    expect(p.rows[2]!.reason).toContain('Inkoop');
    await expect(importSalesInvoices(T.ctx, { files: [sent({ id: 'G-1', issueDate: '2026-02-10' })], token: (await previewSalesImport(T.ctx, { files: [sent({ id: 'G-1', issueDate: '2026-02-10' })] })).token, numbers: ['G-1'] })).rejects.toThrow('geweigerd');
  });

  it('may not take a number that Daelder still has to give', async () => {
    const T = await tenant('Import nummers');
    const files = [csv('2026-0003;05/01/2026;;Klant BV;;100,00;21,00;121,00;;')];
    const p = await previewSalesImport(T.ctx, { files });
    expect(p.blockers.join()).toContain('op 4 of hoger');
    await expect(importAll(T.ctx, files)).rejects.toThrow('op 4 of hoger');
    await setInvoiceNumbering(T.ctx, { nextValue: 4, invoiceDate: '2026-01-05' });
    expect((await importAll(T.ctx, files)).result.booked).toBe(1);
    const customer = (await belgianCustomer(T.ctx, { companyName: 'Andere BV' })).id;
    expect((await finalInvoice(T.ctx, customer, { invoiceDate: '2026-02-01' })).number).toBe('2026-0004');
  });

  it('are pointed out when their payment is already booked as revenue', async () => {
    const T = await tenant('Import dubbel');
    const bank = await importBankFile(T.ctx, { filename: 'ing.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-01-15', amountCents: 12100, name: 'Klant Een BV', description: 'Betaling' }]) });
    const [tx] = (await listBankTransactions(T.ctx, { bankAccountId: bank.bankAccountId, status: 'all' })).items;
    await bookBankTransaction(T.ctx, { id: tx!.id, booking: { type: 'direct', ledgerAccountId: await accountId(T.administrationId, '700000'), vatCodeId: await vatCodeId(T.administrationId, 'V21') } });
    const p = await previewSalesImport(T.ctx, { files: [csv('D-1;05/01/2026;;Klant Een BV;;100,00;21,00;121,00;;')] });
    expect(p.rows[0]).toMatchObject({ treatment: 'booked', attention: true, notes: [expect.stringContaining('dubbel')] });
  });

  it('need a reason when they have no VAT', async () => {
    const T = await tenant('Import nul');
    const files = [csv('Z-1;05/01/2026;;Klant BV;;100,00;0,00;100,00;;')];
    expect((await previewSalesImport(T.ctx, { files })).rows[0]).toMatchObject({ treatment: 'refused' });
    expect((await importAll(T.ctx, files, { zeroVatCode: 'VVRIJ' })).result.booked).toBe(1);
  });
});

describe('who and where', () => {
  it('needs a start date, a Belgian administration, and the app for anything with an entry', async () => {
    const files = [csv('A-1;05/01/2026;;Klant BV;;100,00;21,00;121,00;;', 'A-2;05/01/2025;;Klant BV;;100,00;21,00;121,00;;')];
    const fresh = await createBelgianTenant('Import leeg');
    expect((await previewSalesImport(fresh.ctx, { files })).blockers.join()).toContain('begindatum');
    const dutch = await createTenant('Import NL');
    await expect(previewSalesImport(dutch.ctx, { files })).rejects.toThrow('Belgische');
    const T = await tenant('Import MCP');
    const mcp: Ctx = { ...T.ctx, source: 'mcp' };
    await expect(importAll(mcp, files)).rejects.toThrow('in de app');
    expect((await importAll(mcp, files, { numbers: ['A-2'] })).result).toMatchObject({ reference: 1 });
  });

  it('repeats an import with the same key without adding anything', async () => {
    const T = await tenant('Import sleutel');
    const files = [csv('A-1;05/01/2025;;Klant BV;;100,00;21,00;121,00;;')];
    const { token } = await previewSalesImport(T.ctx, { files });
    const call = () => importSalesInvoices(T.ctx, { files, token, numbers: ['A-1'], idempotencyKey: 'import-1' });
    expect(await call()).toEqual(await call());
    expect((await invoices(T.ctx)).size).toBe(1);
  });
});
