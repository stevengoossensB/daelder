import '../helpers/storage';
import pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { ownerDb } from '../../src/db/admin';
import { getAdministration, updateAdministration } from '../../src/services/administration';
import { bookBankTransaction, createBookingRule, importBankFile, listBankTransactions, listBookingRules, updateBookingRule } from '../../src/services/bank';
import { closeFiscalYear, closeVatQuarter } from '../../src/services/closing';
import { createContact, getContact, updateContact } from '../../src/services/contacts';
import { createLedgerAccount, listLedgerAccounts, updateLedgerAccount } from '../../src/services/ledger-accounts';
import { confirmLedgerImport, uploadLedgerFile } from '../../src/services/ledger-import';
import { createManualEntryDraft, getManualEntry, postManualEntry } from '../../src/services/manual-entries';
import { createProduct, getProduct, updateProduct } from '../../src/services/products';
import { bookPurchaseDocument, getPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import { getBalanceSheet, getProfitAndLoss } from '../../src/services/reports';
import { type ReopenInput, reopenPeriod } from '../../src/services/reopen';
import { createSalesInvoiceDraft, deleteSalesInvoiceDraft, finalizeSalesInvoice, getSalesInvoice } from '../../src/services/sales-invoices';
import { listVatCodes } from '../../src/services/vat-codes';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, inAppTransaction, ownerUrl, vatCodeId } from '../helpers/db';
import { XAF_40, importAuditfile, suggestedMapping } from '../helpers/ledger-import';
import { miniXaf } from '../helpers/mini-xaf';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, dutchCustomer } from '../helpers/sales';

// PLAN.md fase 10: the choice for no VAT returns, in the services and in the database.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
const app = (t: Tenant) => ({ userId: t.userId, administrationId: t.administrationId });
const account = (t: Tenant, code: string) => accountId(t.administrationId, code);
const vat = (t: Tenant, code: string) => vatCodeId(t.administrationId, code);
/** The mini auditfile has no VAT account; this adds one, as packages name and classify it. */
const withVatAccount = (file: Uint8Array) =>
  new TextEncoder().encode(new TextDecoder().decode(file).replace('</generalLedger>', '<ledgerAccount><accID>1500</accID><accDesc>Te vorderen btw</accDesc><accTp>B</accTp><RGScode>BVorVbkTvo</RGScode></ledgerAccount></generalLedger>'));
const NO_RETURNS = { code: 'validation', message: expect.stringMatching(/deze administratie doet geen btw-aangifte/i) };

async function reopen(t: Tenant, target: ReopenInput['target']) {
  const { db, close } = ownerDb(ownerUrl());
  try {
    return await reopenPeriod(db, { administrationId: t.administrationId, email: `${t.userId}@example.test`, reason: 'Vergeten bon', target, notFiled: target.kind === 'quarter' }, { confirm: true });
  } finally {
    await close();
  }
}

async function withoutVat(name: string): Promise<Tenant> {
  const t = await createTenant(name);
  await completeSeller(t.ctx, name);
  await updateAdministration(t.ctx, { vatPeriod: 'none', vatId: null });
  return t;
}

/** A booking of two lines, straight in the database. */
async function addEntry(c: pg.Client, t: Tenant, rubric: string | null, component: string | null) {
  const no = await c.query<{ n: string }>(`select coalesce(max(entry_no), 0) + 1 as n from journal_entries where administration_id = $1`, [t.administrationId]);
  const e = await c.query<{ id: string }>(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, $2, '2026-03-01', '2026-03-01', 'x', 'manual', 'ui') returning id`, [t.administrationId, no.rows[0]!.n]);
  const line = `insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents, vat_code_id, vat_rubric, vat_component) values ($1, $2, $3, $4, $5, $6, $7, $8)`;
  await c.query(line, [t.administrationId, e.rows[0]!.id, 1, await account(t, '1000'), 100, null, null, null]);
  await c.query(line, [t.administrationId, e.rows[0]!.id, 2, await account(t, '8000'), -100, rubric ? await vat(t, 'V21') : null, rubric, component]);
}
const insertEntry = (t: Tenant, rubric: string | null, component: string | null) => inAppTransaction(app(t), (c) => addEntry(c, t, rubric, component));

describe('the database', () => {
  it('refuses a journal line with a VAT rubric only without VAT returns', async () => {
    const [none, quarter] = [await withoutVat('Db zonder'), await createTenant('Db met')];
    expect((await insertEntry(none, '1a', 'base'))?.message).toMatch(/files no VAT returns: a journal line cannot have a VAT rubric/);
    expect(await insertEntry(none, null, null)).toBeUndefined();
    expect(await insertEntry(quarter, '1a', 'base')).toBeUndefined();
  });

  it('refuses a rubric for the owner role too, and a VAT quarter', async () => {
    const t = await withoutVat('Db eigenaar');
    const c = new pg.Client({ connectionString: ownerUrl() });
    await c.connect();
    try {
      await c.query('begin');
      await expect(addEntry(c, t, '1a', 'base')).rejects.toThrow(/cannot have a VAT rubric/);
      await c.query('rollback');
    } finally {
      await c.end();
    }
    await expect(closeVatQuarter(t.ctx, { year: 2025, quarter: 1 })).rejects.toMatchObject(NO_RETURNS);
  });

  it('fixes the choice after the first booking, in both directions, also for the owner role', async () => {
    for (const t of [await withoutVat('Vast zonder'), await createTenant('Vast met')]) {
      const now = (await getAdministration(t.ctx)).vatPeriod;
      const other = now === 'none' ? 'quarter' : 'none';
      expect(await insertEntry(t, null, null)).toBeUndefined();
      expect((await inAppTransaction(app(t), async (c) => void (await c.query(`update administrations set vat_period = $1`, [other]))))?.message).toMatch(/choice for VAT returns .* is fixed/);
      await expect(asOwner(`update administrations set vat_period = $2 where id = $1`, [t.administrationId, other])).rejects.toThrow(/is fixed/);
      await expect(updateAdministration(t.ctx, { vatPeriod: other })).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('ligt vast') });
      // The same choice again is no change.
      expect((await updateAdministration(t.ctx, { vatPeriod: now, city: 'Gouda' })).vatPeriod).toBe(now);
    }
  });

  it('knows no other choice', async () => {
    const t = await createTenant('Maand');
    await expect(updateAdministration(t.ctx, { vatPeriod: 'month' as never })).rejects.toMatchObject({ code: 'validation' });
    await expect(asOwner(`update administrations set vat_period = 'month' where id = $1`, [t.administrationId])).rejects.toThrow(/administrations_vat_period_check/);
  });

  it('fixes the choice after a closed VAT quarter without bookings', async () => {
    const t = await createTenant('Leeg kwartaal');
    await updateAdministration(t.ctx, { bookkeepingStartDate: '2025-01-01' });
    await closeVatQuarter(t.ctx, { year: 2025, quarter: 1 });
    await expect(updateAdministration(t.ctx, { vatPeriod: 'none' })).rejects.toMatchObject({ code: 'validation' });
    await expect(asOwner(`update administrations set vat_period = 'none' where id = $1`, [t.administrationId])).rejects.toThrow(/is fixed/);
  });

  it('lets a booking and a change of the choice wait for each other', async () => {
    const t = await createTenant('Tegelijk');
    // The booking has a rubric and is not committed yet when the choice changes.
    let changed: Promise<unknown> | undefined;
    const booking = await inAppTransaction(app(t), async (c) => {
      await addEntry(c, t, '1a', 'base');
      changed = updateAdministration(t.ctx, { vatPeriod: 'none' }).then(() => 'changed', (e2: { code?: string }) => e2.code);
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(booking).toBeUndefined();
    expect(await changed).toBe('validation');
  });
});

describe('the VAT accounts', () => {
  it('take no booking without VAT returns: not in the database, the bank, a rule or a memoriaal', async () => {
    const t = await withoutVat('Btw-rekeningen');
    const imp = await importBankFile(t.ctx, { filename: 'b.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-03-05', amountCents: -10500, name: 'Belastingdienst' }]) });
    const tx = (await listBankTransactions(t.ctx, { bankAccountId: imp.bankAccountId, status: 'all' })).items[0]!;
    for (const role of ['vat_payable', 'vat_receivable', 'vat_settlement']) {
      const id = (await asOwner<{ id: string }>('select id from ledger_accounts where administration_id = $1 and system_role = $2', [t.administrationId, role])).rows[0]!.id;
      const err = await inAppTransaction(app(t), async (c) => {
        const e = await c.query<{ id: string }>(`insert into journal_entries (administration_id, entry_no, date, vat_date, description, source_type, created_via) values ($1, 1, '2026-03-01', '2026-03-01', 'x', 'manual', 'ui') returning id`, [t.administrationId]);
        await c.query(`insert into journal_lines (administration_id, entry_id, line_no, ledger_account_id, amount_cents) values ($1, $2, 1, $3, 100)`, [t.administrationId, e.rows[0]!.id, id]);
      });
      expect(err?.message, role).toMatch(/cannot be on a VAT account/);
      await expect(bookBankTransaction(t.ctx, { id: tx.id, booking: { type: 'direct', ledgerAccountId: id } }), role).rejects.toMatchObject(NO_RETURNS);
      await expect(createBookingRule(t.ctx, { name: 'x', matchField: 'description', matchValue: 'x', ledgerAccountId: id }), role).rejects.toMatchObject(NO_RETURNS);
      await expect(createManualEntryDraft(t.ctx, { date: '2026-01-01', description: 'x', lines: [{ ledgerAccountId: id, amountCents: 2100 }, { ledgerAccountId: await account(t, '4200'), amountCents: -2100 }] }), role).rejects.toMatchObject(NO_RETURNS);
    }
  });
});

describe('defaults and drafts from before the choice', () => {
  let t: Tenant;
  let ids: { product: string; contact: string; rule: string; sale: string; purchase: string; manual: string };

  beforeAll(async () => {
    t = await createTenant('Wissel');
    await completeSeller(t.ctx, 'Wissel');
    const contact = await dutchCustomer(t.ctx, { defaultSalesVatCodeId: await vat(t, 'V21'), defaultPurchaseVatCodeId: await vat(t, 'I21'), defaultExpenseAccountId: await account(t, '4200') });
    const product = await createProduct(t.ctx, { name: 'Dag', unitPriceCents: 10000, vatCodeId: await vat(t, 'V21'), revenueAccountId: await account(t, '8000') });
    const rule = await createBookingRule(t.ctx, { name: 'Hosting', matchField: 'counterparty_name', matchValue: 'Hoster', ledgerAccountId: await account(t, '4220'), vatCodeId: await vat(t, 'I21') });
    const sale = await createSalesInvoiceDraft(t.ctx, { contactId: contact.id, invoiceDate: '2026-02-01', lines: [{ productId: product.id }] });
    expect(sale.totalCents).toBe(12100);
    extractorAnswers(answer());
    const upload = await uploadPurchaseDocument(t.ctx, { filename: 'bon.pdf', bytes: pdfBytes() });
    const lines = [500, 500, 2].map(async (amountCents) => ({ ledgerAccountId: await account(t, '4200'), vatCodeId: await vat(t, 'I21'), amountCents }));
    const purchase = await updatePurchaseDocumentDraft(t.ctx, { id: upload.id, contactId: contact.id, lines: await Promise.all(lines) });
    // 21% of 1002 is 210,42.
    expect(purchase.totalCents).toBe(1212);
    const manual = await createManualEntryDraft(t.ctx, { date: '2026-01-31', description: 'Correctie', lines: [
      { ledgerAccountId: await account(t, '4200'), amountCents: 100, vatCodeId: await vat(t, 'IGEEN') },
      { ledgerAccountId: await account(t, '4900'), amountCents: -100 },
    ] });
    ids = { product: product.id, contact: contact.id, rule: rule.id, sale: sale.id, purchase: purchase.id, manual: manual.id };
    await updateAdministration(t.ctx, { vatPeriod: 'none' });
  });

  it('takes the VAT into the amounts of the drafts, with the same purchase total', async () => {
    expect(await getSalesInvoice(t.ctx, ids.sale)).toMatchObject({ subtotalCents: 10000, vatCents: 0, totalCents: 10000 });
    const p = await getPurchaseDocument(t.ctx, ids.purchase);
    expect(p).toMatchObject({ vatCents: 0, totalCents: 1212 });
    expect(p.lines.reduce((a, l) => a + l.amountCents!, 0)).toBe(1212);
    expect((await getManualEntry(t.ctx, ids.manual)).lines.map((l) => l.vatCodeId)).toEqual([null, null]);
  });

  it('ignores the stored codes without VAT returns, and has them back after a change', async () => {
    const none = await vat(t, 'VGEEN');
    expect((await getProduct(t.ctx, ids.product)).vatCodeId).toBe(none);
    expect(await getContact(t.ctx, ids.contact)).toMatchObject({ defaultSalesVatCodeId: null, defaultPurchaseVatCodeId: null });
    expect((await listBookingRules(t.ctx)).items[0]!.vatCodeId).toBeNull();
    expect((await listLedgerAccounts(t.ctx, {})).items.every((a) => a.defaultVatCodeId === null)).toBe(true);
    // Saving a form does not lose them.
    await updateProduct(t.ctx, { id: ids.product, name: 'Dagdeel', vatCodeId: none });
    await updateContact(t.ctx, { id: ids.contact, city: 'Delft', defaultSalesVatCodeId: null, defaultPurchaseVatCodeId: null });
    await updateBookingRule(t.ctx, { id: ids.rule, name: 'Hoster', vatCodeId: null });
    await updateLedgerAccount(t.ctx, { id: await account(t, '4200'), name: 'Kantoor', defaultVatCodeId: null });

    await expect(updateAdministration(t.ctx, { vatPeriod: 'quarter' })).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('concepten') });
    await deleteSalesInvoiceDraft(t.ctx, { id: ids.sale });
    await updatePurchaseDocumentDraft(t.ctx, { id: ids.purchase, lines: [] });
    await updateAdministration(t.ctx, { vatPeriod: 'quarter' });
    expect(await getProduct(t.ctx, ids.product)).toMatchObject({ name: 'Dagdeel', vatCodeId: await vat(t, 'V21') });
    expect(await getContact(t.ctx, ids.contact)).toMatchObject({ city: 'Delft', defaultSalesVatCodeId: await vat(t, 'V21'), defaultPurchaseVatCodeId: await vat(t, 'I21') });
    expect((await listBookingRules(t.ctx)).items[0]).toMatchObject({ name: 'Hoster', vatCodeId: await vat(t, 'I21') });
    expect((await listLedgerAccounts(t.ctx, {})).items.find((a) => a.code === '4200')).toMatchObject({ name: 'Kantoor', defaultVatCodeId: await vat(t, 'I21') });
  });
});

describe('changing the choice', () => {
  it('takes the VAT into every kind of purchase draft', async () => {
    const t = await createTenant('Concepten');
    const make = async (lines: object[], patch: object = {}) => {
      extractorAnswers(answer());
      const d = await uploadPurchaseDocument(t.ctx, { filename: 'c.pdf', bytes: pdfBytes() });
      return (await updatePurchaseDocumentDraft(t.ctx, { id: d.id, ...patch, lines: lines as never })).id;
    };
    const cost = { ledgerAccountId: await account(t, '4200') };
    const [i21, i9, reverse] = [await vat(t, 'I21'), await vat(t, 'I9'), await vat(t, 'IVERL')];
    const stated = await make([{ ...cost, vatCodeId: i21, amountCents: 10000, vatCents: 2101 }, { ...cost, vatCodeId: i9, amountCents: 5000 }]);
    const credit = await make([{ ...cost, vatCodeId: i21, amountCents: -1000 }]);
    const reversed = await make([{ ...cost, vatCodeId: reverse, amountCents: 50000 }]);
    const dollars = await make([{ ...cost, vatCodeId: i21, foreignAmountCents: 1000 }], { currency: 'USD', fxRateE6: 1_300_000 });
    const noRate = await make([{ ...cost, vatCodeId: i21, foreignAmountCents: 1000 }], { currency: 'USD', fxRateE6: null });
    await updateAdministration(t.ctx, { vatPeriod: 'none' });
    const amounts = async (id: string) => {
      const d = await getPurchaseDocument(t.ctx, id);
      return { lines: d.lines.map((l) => l.amountCents), foreign: d.lines.map((l) => l.foreignAmountCents), total: d.totalCents, vat: d.vatCents };
    };
    expect(await amounts(stated)).toEqual({ lines: [12101, 5450], foreign: [null, null], total: 17551, vat: 0 });
    expect(await amounts(credit)).toEqual({ lines: [-1210], foreign: [null], total: -1210, vat: 0 });
    expect(await amounts(reversed)).toEqual({ lines: [50000], foreign: [null], total: 50000, vat: 0 });
    // USD 12,10 / 1,30 = 9,3077, and saving the same rate again changes nothing.
    expect(await amounts(dollars)).toEqual({ lines: [931], foreign: [1210], total: 931, vat: 0 });
    await updatePurchaseDocumentDraft(t.ctx, { id: dollars, fxRateE6: 1_300_000 });
    expect(await amounts(dollars)).toMatchObject({ lines: [931], total: 931 });
    expect(await amounts(noRate)).toMatchObject({ lines: [null], foreign: [1210], total: null });
  });

  it('back to VAT returns is refused while a product has the code without VAT', async () => {
    const t = await withoutVat('Producten');
    const p = await createProduct(t.ctx, { name: 'Cursusdag', unitPriceCents: 50000, revenueAccountId: await account(t, '8000') });
    await expect(updateAdministration(t.ctx, { vatPeriod: 'quarter' })).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('Cursusdag') });
    await updateProduct(t.ctx, { id: p.id, archived: true });
    await updateAdministration(t.ctx, { vatPeriod: 'quarter' });
    expect(await updateProduct(t.ctx, { id: p.id, archived: false, vatCodeId: await vat(t, 'V21') })).toMatchObject({ archived: false, vatCodeId: await vat(t, 'V21') });
  });

  it('back to VAT returns waits for a booking that is being made', async () => {
    const t = await withoutVat('Tegelijk terug');
    let changed: Promise<unknown> | undefined;
    expect(await inAppTransaction(app(t), async (c) => {
      await addEntry(c, t, null, null);
      changed = updateAdministration(t.ctx, { vatPeriod: 'quarter' }).then(() => 'changed', (e: { code?: string }) => e.code);
      await new Promise((r) => setTimeout(r, 300));
    })).toBeUndefined();
    expect(await changed).toBe('validation');
  });

  it('stays impossible after a closed quarter is reopened', async () => {
    const t = await createTenant('Heropend kwartaal');
    await updateAdministration(t.ctx, { bookkeepingStartDate: '2025-01-01' });
    await closeVatQuarter(t.ctx, { year: 2025, quarter: 1 });
    await reopen(t, { kind: 'quarter', year: 2025, quarter: 1 });
    await expect(updateAdministration(t.ctx, { vatPeriod: 'none' })).rejects.toMatchObject({ code: 'validation' });
  });
});

describe('reopening a year', () => {
  it('works without VAT quarters, and closing it again gives the same result', async () => {
    const t = await withoutVat('Heropenen');
    await updateAdministration(t.ctx, { bookkeepingStartDate: '2024-01-01' });
    const book = async (cents: number) => {
      const d = await createManualEntryDraft(t.ctx, { date: '2024-06-01', description: 'x', lines: [{ ledgerAccountId: await account(t, '4200'), amountCents: cents }, { ledgerAccountId: await account(t, '1690'), amountCents: -cents }] });
      await postManualEntry(t.ctx, { id: d.id });
    };
    await book(12100);
    expect(await closeFiscalYear(t.ctx, { year: 2024 })).toMatchObject({ resultCents: -12100 });
    const report = await reopen(t, { kind: 'year', year: 2024 });
    expect(report.notes.join(' ')).not.toMatch(/btw/i);
    await book(1210);
    expect(await closeFiscalYear(t.ctx, { year: 2024 })).toMatchObject({ resultCents: -13310 });
  });
});

describe('without VAT returns', () => {
  let t: Tenant;
  beforeAll(async () => {
    t = await withoutVat('Zonder');
  });

  it('refuses a code that belongs in a return everywhere, and accepts none', async () => {
    const [v21, i21, cost, revenue] = [await vat(t, 'V21'), await vat(t, 'I21'), await account(t, '4200'), await account(t, '8000')];
    const contact = await dutchCustomer(t.ctx);
    extractorAnswers(answer());
    const doc = await uploadPurchaseDocument(t.ctx, { filename: 'a.pdf', bytes: pdfBytes() });
    const imp = await importBankFile(t.ctx, { filename: 'b.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-03-05', amountCents: -12100, name: 'Winkel' }, { date: '2026-03-06', amountCents: -500, name: 'Belastingdienst' }]) });
    const [tax, shop] = (await listBankTransactions(t.ctx, { bankAccountId: imp.bankAccountId, status: 'all' })).items;
    const attempts: [string, () => Promise<unknown>][] = [
      ['sales', () => createSalesInvoiceDraft(t.ctx, { contactId: contact.id, lines: [{ description: 'x', unitPriceCents: 100, vatCodeId: v21 }] })],
      ['product', () => createProduct(t.ctx, { name: 'x', unitPriceCents: 1, vatCodeId: v21, revenueAccountId: revenue })],
      ['contact', () => createContact(t.ctx, { companyName: 'x', defaultPurchaseVatCodeId: i21 })],
      ['purchase', () => updatePurchaseDocumentDraft(t.ctx, { id: doc.id, lines: [{ ledgerAccountId: cost, vatCodeId: i21, amountCents: 100 }] })],
      ['bank', () => bookBankTransaction(t.ctx, { id: shop!.id, booking: { type: 'direct', ledgerAccountId: cost, vatCodeId: i21 } })],
      ['bank VAT', () => bookBankTransaction(t.ctx, { id: tax!.id, booking: { type: 'vat_payment' } })],
      ['rule', () => createBookingRule(t.ctx, { name: 'x', matchField: 'description', matchValue: 'x', ledgerAccountId: cost, vatCodeId: i21 })],
      ['account', () => createLedgerAccount(t.ctx, { code: '4999', name: 'x', type: 'expense', defaultVatCodeId: i21 })],
      ['manual', () => createManualEntryDraft(t.ctx, { date: '2026-01-01', description: 'x', lines: [{ ledgerAccountId: cost, amountCents: 1, vatCodeId: i21 }] })],
      ['codes', () => listVatCodes(t.ctx, {})],
    ];
    for (const [name, attempt] of attempts) await expect(attempt(), name).rejects.toMatchObject(NO_RETURNS);

    const booked = await bookBankTransaction(t.ctx, { id: shop!.id, booking: { type: 'direct', ledgerAccountId: cost } });
    expect(booked.warnings).toEqual([]);
    const lines = await asOwner<{ cents: string }>('select amount_cents::text as cents from journal_lines where entry_id = $1 order by amount_cents', [booked.journalEntryId]);
    expect(lines.rows.map((l) => l.cents)).toEqual(['-12100', '12100']);
  });

  it('finalizes an invoice without a VAT id and shows no VAT on it', async () => {
    const d = await createSalesInvoiceDraft(t.ctx, { contactId: (await dutchCustomer(t.ctx)).id, invoiceDate: '2026-02-01', lines: [{ description: 'Les', unitPriceCents: 5000 }] });
    expect(await finalizeSalesInvoice(t.ctx, { id: d.id })).toMatchObject({ status: 'final', vatCents: 0, totalCents: 5000 });
  });

  it('writes off a payment difference without a remark about VAT', async () => {
    const d = await createSalesInvoiceDraft(t.ctx, { contactId: (await dutchCustomer(t.ctx)).id, invoiceDate: '2026-02-01', lines: [{ description: 'Les', unitPriceCents: 12100 }] });
    const invoice = await finalizeSalesInvoice(t.ctx, { id: d.id });
    const imp = await importBankFile(t.ctx, { filename: 'd.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-04-05', amountCents: 12000, name: 'Klant BV' }]) });
    const tx = (await listBankTransactions(t.ctx, { bankAccountId: imp.bankAccountId, status: 'unprocessed' })).items.find((x) => x.amountCents === 12000)!;
    const booked = await bookBankTransaction(t.ctx, { id: tx.id, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: invoice.id }], difference: 'payment_difference', differenceCents: -100 } });
    expect(booked.warnings).toEqual([]);
  });

  it('gives the same answer for the same idempotency key', async () => {
    const input = { name: 'Eenmaal', unitPriceCents: 100, revenueAccountId: await account(t, '8000'), idempotencyKey: 'eenmaal' };
    expect(await createProduct(t.ctx, input)).toEqual(await createProduct(t.ctx, input));
  });

  it('warns for a supplier in another EU country without an extraction, also after booking', async () => {
    extractorAnswers({ broken: true });
    const d = await uploadPurchaseDocument(t.ctx, { filename: 'eu.pdf', bytes: pdfBytes() });
    const ready = await updatePurchaseDocumentDraft(t.ctx, { id: d.id, newSupplier: { companyName: 'Fournisseur', countryCode: 'FR' }, invoiceDate: '2026-02-03', lines: [{ ledgerAccountId: await account(t, '4200'), amountCents: 2400 }] });
    const booked = await bookPurchaseDocument(t.ctx, { id: ready.id });
    for (const x of [ready, booked]) expect(x.warnings.find((w) => w.code === 'separate_vat_return')?.message).toContain('EUR 10.000');
  });

  it('warns without mentioning VAT when the payment of a document is already booked as costs', async () => {
    const t = await withoutVat('Betaling eerst');
    const cost = await account(t, '4200');
    const imp = await importBankFile(t.ctx, { filename: 'b.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-03-05', amountCents: -12100, name: 'Voorbeeld Winkel' }]) });
    const [paid] = (await listBankTransactions(t.ctx, { bankAccountId: imp.bankAccountId, status: 'all' })).items;
    await bookBankTransaction(t.ctx, { id: paid!.id, booking: { type: 'direct', ledgerAccountId: cost } });
    extractorAnswers({ broken: true });
    const d = await uploadPurchaseDocument(t.ctx, { filename: 'w.pdf', bytes: pdfBytes() });
    const ready = await updatePurchaseDocumentDraft(t.ctx, { id: d.id, newSupplier: { companyName: 'Voorbeeld Winkel', countryCode: 'NL' }, invoiceDate: '2026-03-04', lines: [{ ledgerAccountId: cost, amountCents: 12100 }] });
    const refused = await bookPurchaseDocument(t.ctx, { id: ready.id }).catch((e: unknown) => e as Error);
    const booked = await bookPurchaseDocument(t.ctx, { id: ready.id, confirmDuplicate: true });
    expect(refused).toMatchObject({ code: 'conflict' });
    for (const x of [ready, booked]) {
      const w = x.warnings.find((y) => y.code === 'payment_booked_directly');
      expect(w).toMatchObject({ bankTransactionId: paid!.id });
      expect(w!.message).not.toMatch(/btw|kwartaal/);
    }
  });

  it('imports an auditfile without VAT, and refuses one with VAT', async () => {
    const a = await withoutVat('Xaf zonder');
    await importAuditfile(a.ctx, miniXaf({ txs: [{ date: '2025-02-01', lines: [['4000', 121], ['1600', -121]] }] }));
    const b = await withoutVat('Xaf met');
    const preview = await uploadLedgerFile(b.ctx, { filename: 'met.xaf', bytes: XAF_40 });
    expect(preview.blockers.join(' ')).toContain('boekingen met btw');
    await expect(importAuditfile(b.ctx, XAF_40)).rejects.toMatchObject({ code: 'validation' });
    // VAT on a VAT account without a VAT code: no mapping is suggested, and a VAT account is refused.
    const file = miniXaf({ txs: [{ date: '2025-02-01', lines: [['4000', 10000], ['1500', 2100], ['1600', -12100]] }] });
    const p = await uploadLedgerFile(b.ctx, { filename: 'los.xaf', bytes: withVatAccount(file) });
    expect(p.blockers).toEqual([]);
    expect(p.accounts.find((x) => x.xafId === '1500')!.suggestion).toBeNull();
    const { accountMapping, vatCodeMapping } = suggestedMapping(p);
    const receivable = (await asOwner<{ id: string }>(`select id from ledger_accounts where administration_id = $1 and system_role = 'vat_receivable'`, [b.administrationId])).rows[0]!.id;
    const confirm = (id: string) => confirmLedgerImport(b.ctx, { documentId: p.documentId, accountMapping: { ...accountMapping, 1500: { kind: 'existing', ledgerAccountId: id } }, vatCodeMapping, startsAtZero: true });
    await expect(confirm(receivable)).rejects.toMatchObject(NO_RETURNS);
    expect((await asOwner<{ n: number }>('select count(*)::int as n from journal_entries where administration_id = $1', [b.administrationId])).rows[0]!.n).toBe(0);
    // Another balance sheet account is the user's own choice, and shows up as that.
    await confirm(await account(b, '1690'));
    expect((await getProfitAndLoss(b.ctx, { year: 2025 })).expenseTotalCents).toBe(10000);
    expect((await getBalanceSheet(b.ctx, { date: '2025-12-31' })).liabilities.find((x) => x.code === '1690')!.amountCents).toBe(-2100);
  });
});

describe('with VAT returns nothing changes', () => {
  it('keeps the quarterly return as the default and still needs a code', async () => {
    const t = await createTenant('Met btw');
    expect((await getAdministration(t.ctx)).vatPeriod).toBe('quarter');
    await expect(createProduct(t.ctx, { name: 'x', unitPriceCents: 1, revenueAccountId: await account(t, '8000') })).rejects.toMatchObject({ code: 'validation' });
    extractorAnswers(answer({ supplier: { name: 'Beispiel', vat_id: null, kvk_number: null, country_code: 'DE', iban: null } }));
    const d = await uploadPurchaseDocument(t.ctx, { filename: 'x.pdf', bytes: pdfBytes() });
    expect(d.warnings.some((w) => w.code === 'separate_vat_return')).toBe(false);
    await expect(updatePurchaseDocumentDraft(t.ctx, { id: d.id, lines: [{ ledgerAccountId: await account(t, '4200'), amountCents: 1 }] })).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('btw-code') });
  });
});
