import '../../helpers/storage';
import { mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { updateAdministration } from '../../../src/services/administration';
import { listBankAccounts } from '../../../src/services/bank';
import { type ExpertmPreview, compareExpertmBalance, confirmExpertmImport, expertmProgress, getExpertmHistory, listPaidExpertmInvoices, previewExpertmImport, uploadExpertmFile } from '../../../src/services/belgium/expertm-import';
import { getPayroll } from '../../../src/services/belgium/payroll';
import { importSalesInvoices, previewSalesImport } from '../../../src/services/belgium/sales-import';
import { getAnnualAccounts } from '../../../src/services/belgium/annual-accounts';
import { closeFiscalYear } from '../../../src/services/closing';
import { createContact, listContacts } from '../../../src/services/contacts';
import { type Ctx, ServiceError } from '../../../src/services/context';
import { createLedgerAccount } from '../../../src/services/ledger-accounts';
import { createManualEntryDraft, postManualEntry } from '../../../src/services/manual-entries';
import { uploadLedgerFile } from '../../../src/services/ledger-import';
import { confirmOpeningBalance, getOpeningBalanceSetup, previewOpeningBalance } from '../../../src/services/opening-balance';
import { getBalanceSheet, getProfitAndLoss, getTrialBalance, listOpenItems } from '../../../src/services/reports';
import { listPurchaseDocuments, reversePurchaseDocument } from '../../../src/services/purchases';
import { getSalesInvoicePdf, listSalesInvoices, setInvoiceNumbering } from '../../../src/services/sales-invoices';
import { TOOL_MANIFEST } from '../../../src/mcp/tool-manifest';
import { completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { getTurnoverCheck } from '../../../src/services/belgium/turnover-check';
import { getYearCheck } from '../../../src/services/year-check';
import { accountId, asOwner, createTenant, inAppTransaction, ownerUrl } from '../../helpers/db';
import { bookingLine, exampleDossier } from '../../helpers/expertm';

// BE57 to BE59: financial years from Expert/M, with an invented dossier (tests/helpers/expertm.ts).

const chunks = async function* (...parts: (string | Uint8Array)[]) {
  for (const p of parts) yield typeof p === 'string' ? new TextEncoder().encode(p) : p;
};
const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));

async function upload(ctx: Ctx, text = exampleDossier().text()): Promise<string> {
  const r = await uploadExpertmFile(ctx, { filename: 'dossier.ndjson', chunks: chunks(text) });
  if (r.kind !== 'document') throw new Error('expected a document');
  return r.documentId;
}

const mappingOf = (p: ExpertmPreview) =>
  Object.fromEntries(p.accounts.map((a) => [a.code, a.suggestion.kind === 'existing' ? { kind: 'existing' as const, ledgerAccountId: a.suggestion.ledgerAccountId } : a.suggestion]));

async function importAll(ctx: Ctx, documentId: string, years: { firstYear?: number; lastYear?: number } = {}) {
  const p = await previewExpertmImport(ctx, { documentId, ...years });
  const input = { documentId, firstYear: p.selection!.firstYear, lastYear: p.selection!.lastYear, accountMapping: mappingOf(p) };
  return { preview: p, input, result: await confirmExpertmImport(ctx, input) };
}

const balances = async (administrationId: string, until: string) => {
  const r = await asOwner<{ code: string; sum: string }>(
    `select a.code, sum(l.amount_cents)::text as sum from journal_lines l
       join journal_entries e on e.administration_id = l.administration_id and e.id = l.entry_id
       join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
      where l.administration_id = $1 and e.date <= $2 group by a.code having sum(l.amount_cents) <> 0 order by 1`,
    [administrationId, until],
  );
  return Object.fromEntries(r.rows.map((x) => [x.code, Number(x.sum)]));
};

describe('all closed years of a company', () => {
  let T: Awaited<ReturnType<typeof createBelgianTenant>>;
  let done: Awaited<ReturnType<typeof importAll>>;
  let documentId: string;

  beforeAll(async () => {
    T = await createBelgianTenant('Expert/M vennootschap', 'owner', { legalForm: 'company' });
    await updateAdministration(T.ctx, { name: 'Voorbeeld BV', enterpriseNumber: '0123456749' });
    await createContact(T.ctx, { companyName: 'Bakkerij Janssens BV', vatId: 'BE0403170701', enterpriseNumber: '0403170701', countryCode: 'BE' });
    documentId = await upload(T.ctx);
    done = await importAll(T.ctx, documentId);
  });

  it('shows what will happen before anything is booked', () => {
    const p = done.preview;
    expect(p.blockers).toEqual([]);
    expect(p.years.map((y) => [y.label, y.closed, y.resultCents])).toEqual([['2022-2023', true, 120000], ['2024', true, 150000], ['2025', false, 0]]);
    expect(p.selection).toEqual({ firstYear: 1, lastYear: 2, periodStart: '2022-11-01', periodEnd: '2024-12-31' });
    expect(p.openItems.map((i) => [i.relationName, i.number, i.openCents])).toEqual([['Bakkerij Janssens', '2023-01', 21000], ['Atelier Zuid', '2024001', 242000], ['Kantoorhuis', 'KH-91', 48400]]);
    expect(p.warnings.join(' ')).toContain('De 2 vaste activa');
    expect(p.warnings.join(' ')).toContain('Alles vanaf 01-01-2025 boek je in Daelder');
  });

  it('books every year once', async () => {
    expect(done.result).toMatchObject({ entryCount: 10, contactsCreated: 2, contactsMatched: 1, salesInvoicesImported: 2, purchaseDocumentsImported: 1, salesInvoicesListed: 2, purchaseDocumentsListed: 1, bankAccountsCreated: 1, bookkeepingStartDate: '2025-01-01' });
    // The balances with which the dossier opens 2025.
    expect(await balances(T.administrationId, '2024-12-31')).toMatchObject({ '100000': -1000000, '140000': -270000, '400000': 250900, '411000': 14700, '440000': -48400, '451000': -71400, '550000': 1124200 });
    expect(await balances(T.administrationId, '2023-12-31')).toMatchObject({ '400000': 21000, '140000': -120000 });
  });

  it('shows the result per year, not where it went', async () => {
    const result = async (year: number) => (await getProfitAndLoss(T.ctx, { year })).resultCents;
    expect([await result(2022), await result(2023), await result(2024)]).toEqual([-30000, 150000, 150000]);
    const pl = await getProfitAndLoss(T.ctx, { year: 2024 });
    expect(pl.expenses.map((r) => r.code)).toEqual(['612000']);
    const sheet = await getBalanceSheet(T.ctx, { date: '2024-12-31' });
    expect(sheet).toMatchObject({ balanced: true, resultCents: 0 });
    expect(JSON.stringify(await getTrialBalance(T.ctx, { from: '2024-01-01', to: '2024-12-31' }))).toContain('693000');
  });

  it('keeps open invoices with their own number and date, for later payments', async () => {
    const debtors = await listOpenItems(T.ctx, {});
    expect(JSON.stringify(debtors)).toContain('2023-01');
    const r = await asOwner<Record<string, string>>(`select number, invoice_date::text, due_date::text, total_cents::text, vat_cents::text from sales_invoices where administration_id = $1 and import_treatment is null order by number`, [T.administrationId]);
    expect(r.rows).toEqual([
      { number: '2023-01', invoice_date: '2023-03-10', due_date: '2023-04-09', total_cents: '121000', vat_cents: '21000' },
      { number: '2024001', invoice_date: '2024-05-02', due_date: '2024-06-01', total_cents: '242000', vat_cents: '42000' },
    ]);
  });

  it('adds the bank account, and one contact for one company', async () => {
    expect((await listBankAccounts(T.ctx)).items).toMatchObject([{ iban: 'BE68539007547034', name: 'KBC' }]);
    const names = (await listContacts(T.ctx, {})).items.map((c) => c.companyName).sort();
    expect(names).toEqual(['Atelier Zuid', 'Bakkerij Janssens BV', 'Kantoorhuis']);
  });

  it('is compared with a trial balance of Expert/M', async () => {
    const row = (a: string, debit: string, credit: string) => `<Rekening><RekeningNummer>${a}</RekeningNummer><BedragDebet>${debit}</BedragDebet><BedragCredit>${credit}</BedragCredit></Rekening>`;
    const rows = [['100000', '0', '10000,00'], ['140000', '0', '2700,00'], ['400000', '2509,00', '0'], ['411000', '147,00', '0'], ['440000', '0', '484,00'], ['451000', '0', '714,00'], ['550000', '11242,00', '0'], ['612000', '400,00', '0'], ['693000', '1500,00', '0'], ['700000', '0', '1901,00']];
    const xml = `<TussentijdseStaat><Rekeningen>${rows.map((r) => row(r[0]!, r[1]!, r[2]!)).join('')}</Rekeningen></TussentijdseStaat>`;
    const r = await compareExpertmBalance(T.ctx, { documentId, firstYear: 1, lastYear: 2, year: 2, xml });
    expect(r).toEqual({ year: '2024', accounts: 10, differences: [{ code: '700000', name: 'Omzet', importCents: -190000, trialBalanceCents: -190100 }] });
  });

  it('keeps the VAT returns to look at, and leaves none to file', async () => {
    expect(await getExpertmHistory(T.ctx)).toEqual({
      notListed: { sales: 0, purchases: 0 },
      years: [{ label: '2022-2023', from: '2022-11-01', to: '2023-12-31' }, { label: '2024', from: '2024-01-01', to: '2024-12-31' }],
      vatReturns: [{ label: 'Kwartaal 1 2024', date: '2024-04-20', final: true, dueCents: 10000, refundCents: 0 }],
    });
  });

  it('does not compare the turnover of those years with VAT returns', async () => {
    expect(await getTurnoverCheck(T.ctx, { year: 2024 })).toMatchObject({ comparable: false, groups: [], notices: [expect.stringContaining('ander programma')] });
    expect((await getYearCheck(T.ctx, { year: 2024 })).steps.flatMap((s) => s.findings.map((f) => f.key))).not.toContain('vat_turnover');
    expect(await getTurnoverCheck(T.ctx, { year: 2025 })).toMatchObject({ comparable: true, differenceCents: 0 });
  });

  it('refuses a second import and later changes in those years', async () => {
    await expect(confirmExpertmImport(T.ctx, done.input).catch(code)).resolves.toBe('conflict');
    expect((await previewExpertmImport(T.ctx, { documentId })).blockers[0]).toContain('al geïmporteerde boekjaren');
    const lines = [{ ledgerAccountId: await accountId(T.administrationId, '612000'), amountCents: 100 }, { ledgerAccountId: await accountId(T.administrationId, '499000'), amountCents: -100 }];
    const draft = await createManualEntryDraft(T.ctx, { date: '2024-06-01', description: 'Te laat', lines });
    await expect(postManualEntry(T.ctx, { id: draft.id })).rejects.toThrow('alleen-lezen');
  });

  it('is invisible to another administration', async () => {
    const B = await createBelgianTenant('Expert/M buren', 'owner', { legalForm: 'company' });
    await expect(previewExpertmImport(B.ctx, { documentId }).catch(code)).resolves.toBe('not_found');
    expect(await getExpertmHistory(B.ctx)).toBeNull();
    const seen = await inAppTransaction(B.ctx, async (c) => {
      expect((await c.query('select 1 from ledger_imports')).rowCount).toBe(0);
    });
    expect(seen).toBeUndefined();
  });

  it('has the same result in the annual accounts', async () => {
    const rubric = (a: Awaited<ReturnType<typeof getAnnualAccounts>>, code: string) => a.rubrics.filter((r) => r.code === code).map((r) => [r.currentCents, r.priorCents]);
    const a = await getAnnualAccounts(T.ctx, { year: 2024 });
    expect([rubric(a, '9905'), rubric(a, '14P'), rubric(a, '14')]).toEqual([[[150000, 150000]], [[120000, -30000]], [[270000, 120000]]]);
    expect(a.missing.join(' ')).not.toContain('overgedragen winst');
    expect(rubric(await getAnnualAccounts(T.ctx, { year: 2025 }), '9905')).toEqual([[0, 150000]]);
  });

  it('lets the user close the years afterwards, oldest first', async () => {
    const closed = [];
    for (const year of [2022, 2023, 2024]) closed.push((await closeFiscalYear(T.ctx, { year })).resultCents);
    expect(closed).toEqual([-30000, 150000, 150000]);
    // Nothing moves at the end: Expert/M had already brought every result to equity.
    expect(await balances(T.administrationId, '2024-12-31')).toEqual({ '100000': -1000000, '140000': -270000, '400000': 250900, '411000': 14700, '440000': -48400, '451000': -71400, '550000': 1124200 });
    expect((await getProfitAndLoss(T.ctx, { year: 2024 })).resultCents).toBe(150000);
  });
});

/** As an import was before BE62: without the invoices that were paid. */
async function forgetListed(administrationId: string): Promise<void> {
  const c = new pg.Client({ connectionString: ownerUrl() });
  await c.connect();
  try {
    await c.query('begin');
    for (const t of ['sales_invoices', 'purchase_documents']) {
      await c.query(`alter table ${t} disable trigger user`);
      await c.query(`delete from ${t} where administration_id = $1 and ledger_import_id is not null and import_treatment is not null`, [administrationId]);
      await c.query(`alter table ${t} enable trigger user`);
    }
    await c.query('commit');
  } finally {
    await c.end();
  }
}

describe('invoices that were already paid (BE62)', () => {
  const lists = async (ctx: Ctx) => ({
    sales: (await listSalesInvoices(ctx, {})).items.map((i) => ({ number: i.number, kind: i.kind, paid: i.paid, open: i.openCents, total: i.totalCents, contact: i.contactName })),
    purchases: (await listPurchaseDocuments(ctx, {})).items.map((d) => ({ number: d.invoiceNumber, status: d.status, paid: d.paid, open: d.openCents, total: d.totalCents, contact: d.contactName })),
  });
  const ALL = {
    sales: [
      { number: '2024002', kind: 'credit_note', paid: false, open: 0, total: 12100, contact: 'Bakkerij Janssens' },
      { number: '2023002', kind: 'invoice', paid: true, open: 0, total: 60500, contact: 'Atelier Zuid' },
    ],
    purchases: [{ number: 'KH-77', status: 'booked', paid: true, open: 0, total: 36300, contact: 'Kantoorhuis' }],
  };
  const lines = async (id: string) => (await asOwner<{ n: number }>('select count(*)::int as n from journal_lines where administration_id = $1', [id])).rows[0]!.n;

  it('stand in the lists of sales and purchases, after the newer ones', async () => {
    const T = await createBelgianTenant('Expert/M lijsten', 'owner', { legalForm: 'company' });
    const { preview } = await importAll(T.ctx, await upload(T.ctx));
    expect(preview.counts).toMatchObject({ openItems: 3, listedItems: 3 });
    const now = await lists(T.ctx);
    expect(now.sales).toEqual(expect.arrayContaining(ALL.sales));
    expect(now.sales.slice(-2)).toEqual(ALL.sales);
    expect(now.sales).toHaveLength(4);
    expect(now.purchases.map((d) => d.number)).toEqual(['KH-91', 'KH-77']);
    expect(now.purchases[1]).toEqual(ALL.purchases[0]);
    const r = await asOwner<{ text: string }>(
      `select notes as text from sales_invoices where administration_id = $1 and import_treatment is not null union all select description from purchase_documents where administration_id = $1 and import_treatment is not null order by 1`,
      [T.administrationId],
    );
    expect(r.rows.map((x) => x.text).join('\n')).toMatch(/2022-2023 t\/m 2024.*boeking.*121,00 nog niet verrekend/s);
  });

  it('come with years that were imported before, once and without a booking', async () => {
    const T = await createBelgianTenant('Expert/M achteraf', 'owner', { legalForm: 'company' });
    await importAll(T.ctx, await upload(T.ctx));
    await forgetListed(T.administrationId);
    const before = { lines: await lines(T.administrationId), balances: await balances(T.administrationId, '2025-12-31'), open: await listOpenItems(T.ctx, {}), contacts: (await listContacts(T.ctx, {})).items.length };
    expect((await getExpertmHistory(T.ctx))?.notListed).toEqual({ sales: 2, purchases: 1 });
    // Two clicks at once.
    const both = await Promise.all([listPaidExpertmInvoices(T.ctx), listPaidExpertmInvoices(T.ctx)]);
    expect(both).toEqual(expect.arrayContaining([{ sales: 2, purchases: 1 }, { sales: 0, purchases: 0 }]));
    expect((await getExpertmHistory(T.ctx))?.notListed).toEqual({ sales: 0, purchases: 0 });
    const now = await lists(T.ctx);
    expect([now.sales.length, now.purchases.length]).toEqual([4, 2]);
    expect(now.sales).toEqual(expect.arrayContaining(ALL.sales));
    expect(now.purchases).toEqual(expect.arrayContaining(ALL.purchases));
    expect({ lines: await lines(T.administrationId), balances: await balances(T.administrationId, '2025-12-31'), open: await listOpenItems(T.ctx, {}), contacts: (await listContacts(T.ctx, {})).items.length }).toEqual(before);
  });

  it('are only added to an own import, never to one of somebody else', async () => {
    const A = await createBelgianTenant('Expert/M eigen', 'owner', { legalForm: 'company' });
    const B = await createBelgianTenant('Expert/M ander', 'owner', { legalForm: 'company' });
    await importAll(A.ctx, await upload(A.ctx));
    await expect(listPaidExpertmInvoices(B.ctx).catch(code)).resolves.toBe('not_found');
    const id = (await asOwner<{ id: string }>('select id from ledger_imports where administration_id = $1', [A.administrationId])).rows[0]!.id;
    const contact = (await createContact(B.ctx, { companyName: 'Leverancier', countryCode: 'BE' })).id;
    const error = await inAppTransaction({ userId: B.userId, administrationId: B.administrationId }, async (c) => {
      await c.query(
        `insert into purchase_documents (administration_id, contact_id, status, invoice_date, invoice_number, total_cents, is_imported, ledger_import_id, import_treatment) values ($1, $2, 'booked', '2024-01-01', 'X', 100, true, $3, 'reference')`,
        [B.administrationId, contact, id],
      );
    });
    expect(error?.message).toContain('ledger import');
  });

  it('get a number that the app does not give itself', async () => {
    const T = await createBelgianTenant('Expert/M nummers', 'owner', { legalForm: 'company' });
    await importAll(T.ctx, await upload(T.ctx));
    await forgetListed(T.administrationId);
    await setInvoiceNumbering(T.ctx, { format: '{nnnn}', nextValue: 18 });
    await listPaidExpertmInvoices(T.ctx);
    expect((await lists(T.ctx)).sales.map((s) => s.number)).toEqual(expect.arrayContaining(['2023002 (Expert/M)', '2024002 (Expert/M)']));
    // The file of that invoice has its real number.
    await completeBelgianSeller(T.ctx, 'Voorbeeld BV');
    const csv = ['Factuurnummer;Datum;Vervaldatum;Klant;Btw-nummer;Excl. btw;Btw;Totaal;Openstaand', '2023002;01/06/2023;01/07/2023;Atelier Zuid;;500,00;105,00;605,00;0'].join('\r\n');
    const p = await previewSalesImport(T.ctx, { files: [{ filename: 'facturen.csv', bytes: new TextEncoder().encode(csv) }] });
    expect(p.rows.map((r) => [r.treatment, r.reason])).toEqual([['existing', null]]);
  });

  it('have no PDF made here, and cannot be reversed', async () => {
    const T = await createBelgianTenant('Expert/M pdf', 'owner', { legalForm: 'company' });
    await importAll(T.ctx, await upload(T.ctx));
    const sale = (await listSalesInvoices(T.ctx, {})).items.find((i) => i.number === '2023002')!;
    await expect(getSalesInvoicePdf(T.ctx, sale.id)).rejects.toThrow('niet mee ingelezen');
    const purchase = (await listPurchaseDocuments(T.ctx, {})).items.find((d) => d.invoiceNumber === 'KH-77')!;
    expect(purchase.importTreatment).toBe('reference');
    await expect(reversePurchaseDocument(T.ctx, { id: purchase.id, date: '2025-02-01' })).rejects.toThrow(ServiceError);
  });

  it('are not taken for a file that already stands for an open invoice', async () => {
    const T = await createBelgianTenant('Expert/M tweeling', 'owner', { legalForm: 'company' });
    await completeBelgianSeller(T.ctx, 'Voorbeeld BV');
    await updateAdministration(T.ctx, { enterpriseNumber: '0123456749', vatId: 'BE0123456749', bookkeepingStartDate: '2025-01-01' });
    const files = [{ filename: 'facturen.csv', bytes: new TextEncoder().encode(['Factuurnummer;Datum;Vervaldatum;Klant;Btw-nummer;Excl. btw;Btw;Totaal;Openstaand', 'AZ-7;02/05/2024;01/06/2024;Atelier Zuid;;2000,00;420,00;2420,00;0'].join('\r\n')) }];
    const p = await previewSalesImport(T.ctx, { files });
    await importSalesInvoices(T.ctx, { files, token: p.token, numbers: ['AZ-7'] });
    // S3 is open. S8 has the same customer, date and amount, and is paid.
    const d = exampleDossier();
    d.add({ t: 'doc', id: 'S8', rel: 'C2', nr: '2024008', date: '2024-05-02', total: 242000, vat: 42000, open: 0 });
    d.entry('S8', 2, 5, '2024-05-02', 'V', [bookingLine('400000', 242000, { d: 'S8', r: 'C2' }), bookingLine('499000', -242000)]);
    d.entry('M8', 2, 5, '2024-05-02', 'D', [bookingLine('400000', -242000, { d: 'S8', r: 'C2' }), bookingLine('499000', 242000)]);
    await importAll(T.ctx, await upload(T.ctx, d.text()));
    expect((await listSalesInvoices(T.ctx, {})).items.map((i) => [i.number, i.openCents])).toEqual(expect.arrayContaining([['AZ-7', 242000], ['2024008', 0]]));
  });
});

describe('other dossiers', () => {
  it('starts with the opening balance when only the last year is taken', async () => {
    const T = await createBelgianTenant('Expert/M laatste jaar', 'owner', { legalForm: 'company', vatPeriod: 'month' });
    const { result } = await importAll(T.ctx, await upload(T.ctx), { firstYear: 2, lastYear: 2 });
    expect(result).toMatchObject({ entryCount: 4, periodStart: '2024-01-01', salesInvoicesImported: 2 });
    expect(await balances(T.administrationId, '2024-12-31')).toMatchObject({ '550000': 1124200, '400000': 250900, '140000': -270000 });
    expect((await getProfitAndLoss(T.ctx, { year: 2024 })).resultCents).toBe(150000);
    const sources = await asOwner<{ s: string; n: number }>('select source_type s, count(*)::int n from journal_entries where administration_id = $1 group by 1 order by 1', [T.administrationId]);
    expect(sources.rows).toEqual([{ s: 'ledger_import', n: 4 }, { s: 'opening_balance', n: 1 }]);
  });

  it('works for a sole proprietorship, whose result only reaches the opening balance', async () => {
    const T = await createBelgianTenant('Expert/M eenmanszaak');
    const { preview, result } = await importAll(T.ctx, await upload(T.ctx, exampleDossier({ result: 'opening' }).text()), { firstYear: 1, lastYear: 3 });
    expect(preview.warnings.join(' ')).toContain('Boekjaar 2025 is in Expert/M nog niet afgesloten');
    // Daelder keeps 140000 archived here, so the balance of the dossier gets an account of its own. The payment of 2025 closes the invoice of 2024.
    expect(result).toMatchObject({ salesInvoicesImported: 1, periodEnd: '2025-12-31' });
    expect(await balances(T.administrationId, '2025-12-31')).toMatchObject({ '140001': -270000, '400000': 8900, '550000': 1366200 });
  });

  it('says why a dossier cannot be imported', async () => {
    const T = await createBelgianTenant('Expert/M geweigerd', 'owner', { legalForm: 'company' });
    const documentId = await upload(T.ctx, exampleDossier({ vat: 'BE0403170701' }).text());
    await updateAdministration(T.ctx, { enterpriseNumber: '0123456749' });
    const preview = await previewExpertmImport(T.ctx, { documentId });
    expect(preview.blockers.join(' ')).toContain('andere onderneming');
    const input = { documentId, firstYear: 1, lastYear: 2, accountMapping: mappingOf(preview) };
    await expect(confirmExpertmImport(T.ctx, input)).rejects.toThrow('andere onderneming');

    const lines = [{ ledgerAccountId: await accountId(T.administrationId, '612000'), amountCents: 100 }, { ledgerAccountId: await accountId(T.administrationId, '499000'), amountCents: -100 }];
    await postManualEntry(T.ctx, { id: (await createManualEntryDraft(T.ctx, { date: '2023-06-01', description: 'Eigen boeking', lines })).id });
    expect((await previewExpertmImport(T.ctx, { documentId })).blockers.join(' ')).toContain('Er staan al boekingen op of voor 31-12-2024');
    expect((await asOwner('select 1 from ledger_imports where administration_id = $1', [T.administrationId])).rowCount).toBe(0);
  });

  it('shows the wages of an imported year in the payroll comparison', async () => {
    const T = await createBelgianTenant('Expert/M lonen', 'owner', { legalForm: 'company' });
    const d = exampleDossier();
    d.add(...['453000', '455000', '620000'].map((a) => ({ t: 'account', code: a, name: a })));
    d.entry('M12', 2, 3, '2024-03-31', 'D', [bookingLine('620000', 100000), bookingLine('453000', -30000), bookingLine('455000', -70000)]);
    d.entry('B9', 2, 4, '2024-04-02', 'K', [bookingLine('455000', 70000), bookingLine('550000', -70000)]);
    await importAll(T.ctx, await upload(T.ctx, d.text()));
    const { rows } = await getPayroll(T.ctx, { year: 2024 });
    expect(rows.filter((r) => ['620000', '453000', '455000'].includes(r.key)).map((r) => [r.key, r.bookedCents, r.openingCents])).toEqual([['620000', 100000, 0], ['453000', 0, 0], ['455000', 70000, 0]]);
  });

  it('refuses numbers that the app itself would still give', async () => {
    const T = await createBelgianTenant('Expert/M nummers', 'owner', { legalForm: 'company' });
    await setInvoiceNumbering(T.ctx, { format: '{nnnn}', nextValue: 1 });
    const d = exampleDossier();
    for (const r of d.rows) if (r.t === 'doc' && r.id === 'S3') r.nr = '0017';
    const documentId = await upload(T.ctx, d.text());
    expect((await previewExpertmImport(T.ctx, { documentId })).blockers).toEqual([expect.stringContaining('op 18 of hoger')]);
    await setInvoiceNumbering(T.ctx, { format: '{nnnn}', nextValue: 18 });
    expect((await previewExpertmImport(T.ctx, { documentId })).blockers).toEqual([]);
  });

  it('refuses a mapping that breaks the books, and stores nothing of it', async () => {
    const T = await createBelgianTenant('Expert/M koppeling', 'owner', { legalForm: 'company' });
    const documentId = await upload(T.ctx);
    const p = await previewExpertmImport(T.ctx, { documentId });
    const good = mappingOf(p);
    const attempt = (over: typeof good) => confirmExpertmImport(T.ctx, { documentId, firstYear: 1, lastYear: 2, accountMapping: over });
    const { '700000': _gone, ...without } = good;
    await expect(attempt(without)).rejects.toThrow('700000 is niet gekoppeld');
    await expect(attempt({ ...good, '400000': good['550000']! })).rejects.toThrow('stukken van klanten');
    await expect(attempt({ ...good, '700000': good['550000']! })).rejects.toThrow('niet naar een balansrekening');
    const other = await createBelgianTenant('Expert/M vreemd', 'owner', { legalForm: 'company' });
    await expect(attempt({ ...good, '550000': { kind: 'existing', ledgerAccountId: await accountId(other.administrationId, '550000') } })).rejects.toThrow('bestaat niet in deze administratie');
    expect((await asOwner('select 1 from journal_entries where administration_id = $1', [T.administrationId])).rowCount).toBe(0);
  });

  it('is only for a Belgian administration, for who may book, and not for a Dutch auditfile', async () => {
    const N = await createTenant('Expert/M Nederland');
    await expect(uploadExpertmFile(N.ctx, { filename: 'x', chunks: chunks(exampleDossier().text()) })).rejects.toThrow('Belgische administratie');
    const V = await createBelgianTenant('Expert/M lezer', 'viewer', { legalForm: 'company' });
    await expect(upload(V.ctx).catch(code)).resolves.toBe('forbidden');
    const T = await createBelgianTenant('Expert/M onzin', 'owner', { legalForm: 'company' });
    for (const text of ['hallo daar allemaal', '<auditfile/>']) await expect(upload(T.ctx, text)).rejects.toThrow('geen omgezette back-up');
    await expect(uploadExpertmFile(T.ctx, { filename: 'x', chunks: chunks() })).rejects.toThrow('leeg');
    await expect(uploadLedgerFile(T.ctx, { filename: 'x.xaf', bytes: new TextEncoder().encode('<auditfile/>') })).rejects.toThrow();
  });

  it('is not an MCP tool, like the XAF import (BE59)', () => {
    expect(Object.keys(TOOL_MANIFEST).join()).not.toMatch(/expertm|expert_m/i);
  });
});

describe('together with sales invoices from files (BE55)', () => {
  const HEADER = 'Factuurnummer;Datum;Vervaldatum;Klant;Btw-nummer;Excl. btw;Btw;Totaal;Openstaand';
  // The second one has another number than in the dossier.
  const files = (open: [string, string]) => [{
    filename: 'facturen.csv',
    bytes: new TextEncoder().encode([HEADER, `2023-01;10/03/2023;09/04/2023;Bakkerij Janssens;BE0403170701;1000,00;210,00;1210,00;${open[0]}`, `AZ-7;02/05/2024;01/06/2024;Atelier Zuid;;2000,00;420,00;2420,00;${open[1]}`].join('\r\n')),
  }];
  const tenant = async (name: string) => {
    const T = await createBelgianTenant(name, 'owner', { legalForm: 'company' });
    await completeBelgianSeller(T.ctx, 'Voorbeeld BV');
    await updateAdministration(T.ctx, { enterpriseNumber: '0123456749', vatId: 'BE0123456749', bookkeepingStartDate: '2025-01-01' });
    return T;
  };
  const invoices = async (id: string) =>
    (await asOwner<{ number: string; open: number }>(
      `select s.number, (select coalesce(sum(l.amount_cents), 0)::int from journal_lines l where l.sales_invoice_id = s.id) as open from sales_invoices s where s.administration_id = $1 order by 1`,
      [id],
    )).rows.map((r) => [r.number, r.open]);

  it('uses the invoices that were read from files before', async () => {
    const T = await tenant('Expert/M na verkoop');
    const f = files(['0', '0']);
    const p = await previewSalesImport(T.ctx, { files: f });
    expect(p.rows.map((r) => r.treatment)).toEqual(['reference', 'reference']);
    await importSalesInvoices(T.ctx, { files: f, token: p.token, numbers: ['2023-01', 'AZ-7'] });
    const { result } = await importAll(T.ctx, await upload(T.ctx));
    expect(result).toMatchObject({ salesInvoicesImported: 0, purchaseDocumentsImported: 1 });
    expect(await invoices(T.administrationId)).toEqual([['2023002', 0], ['2023-01', 21000], ['2024002', 0], ['AZ-7', 242000]]);
    expect(await balances(T.administrationId, '2024-12-31')).toMatchObject({ '400000': 250900 });
  });

  it('is recognised by a later import of those files', async () => {
    const T = await tenant('Expert/M voor verkoop');
    await importAll(T.ctx, await upload(T.ctx));
    const p = await previewSalesImport(T.ctx, { files: files(['210,00', '2420,00']) });
    expect(p.rows.map((r) => r.treatment)).toEqual(['existing', 'existing']);
    expect(p.rows[1]!.notes.join(' ')).toContain('2024001');
  });

  it('refuses when those files already booked what is open', async () => {
    const T = await tenant('Expert/M dubbel');
    await createLedgerAccount(T.ctx, { code: '400900', name: 'Handelsdebiteuren uit de vorige boekhouding', type: 'asset' });
    const debts = await accountId(T.administrationId, '400900');
    const line = (ledgerAccountId: string, amountCents: number) => ({ ledgerAccountId, amountCents });
    await postManualEntry(T.ctx, { id: (await createManualEntryDraft(T.ctx, { date: '2025-01-01', description: 'Beginbalans', lines: [line(debts, 21000), line(await accountId(T.administrationId, '100000'), -21000)] })).id });
    const f = files(['210,00', '0']);
    const p = await previewSalesImport(T.ctx, { files: f });
    await importSalesInvoices(T.ctx, { files: f, token: p.token, numbers: ['2023-01', 'AZ-7'], openAccountId: debts });
    const preview = await previewExpertmImport(T.ctx, { documentId: await upload(T.ctx) });
    expect(preview.blockers).toHaveLength(1);
    expect(preview.blockers[0]).toContain('zoals 2023-01');
    expect(preview.warnings.join(' ')).toContain('De memoriaalboeking "Beginbalans" van 01-01-2025');
  });
});

describe('the converter', () => {
  let dir: string;
  let T: Awaited<ReturnType<typeof createBelgianTenant>>;
  const backup = 'TAPE and the rest of a backup';
  const send = async (ctx: Ctx, ...parts: string[]) => {
    const r = await uploadExpertmFile(ctx, { filename: 'Exp_test.bak', chunks: chunks(...parts) });
    if (r.kind !== 'job') throw new Error('expected a job');
    return r.job;
  };
  /** Does what docker/expertm/run.sh does. */
  const answer = async (job: string, extension: string, text: string) => {
    await writeFile(path.join(dir, `${T.administrationId}.${job}.${extension}`), text);
    await rm(path.join(dir, `${T.administrationId}.${job}.bak`));
  };

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'expertm-'));
    process.env.EXPERTM_DIR = dir;
    T = await createBelgianTenant('Expert/M omzetter', 'owner', { legalForm: 'company' });
  });
  afterAll(async () => {
    delete process.env.EXPERTM_DIR;
    await rm(dir, { recursive: true });
  });

  it('is asked for when it does not run', async () => {
    await expect(send(T.ctx, backup)).rejects.toThrow('draait niet');
    expect(await readdir(dir)).toEqual([]);
  });

  it('gets the backup in pieces and gives back the dossier', async () => {
    await writeFile(path.join(dir, 'ready'), '');
    const job = await send(T.ctx, 'TA', 'PE and', ' more');
    expect(await readdir(dir)).toEqual([`${T.administrationId}.${job}.bak`, 'ready']);
    const ask = () => expertmProgress(T.ctx, { job, filename: 'Exp_test.bak' });
    expect(await ask()).toEqual({ state: 'waiting', converterRuns: true });
    const B = await createBelgianTenant('Expert/M nieuwsgierig', 'owner', { legalForm: 'company' });
    await answer(job, 'ndjson', exampleDossier().text());
    await expect(expertmProgress(B.ctx, { job, filename: 'x' }).catch(code)).resolves.toBe('not_found');
    const r = await ask();
    expect(r.state).toBe('done');
    expect((await previewExpertmImport(T.ctx, { documentId: (r as { documentId: string }).documentId })).filename).toBe('Exp_test.bak');
    expect(await readdir(dir)).toEqual(['ready']);
    await expect(ask().catch(code)).resolves.toBe('not_found');
  });

  it('says what went wrong in words, and follows no link', async () => {
    const first = await send(T.ctx, backup);
    await answer(first, 'error', 'version\n');
    await expect(expertmProgress(T.ctx, { job: first, filename: 'x' })).rejects.toThrow('nieuwere SQL Server');
    const second = await send(T.ctx, backup);
    await symlink('/etc/passwd', path.join(dir, `${T.administrationId}.${second}.ndjson`));
    await expect(expertmProgress(T.ctx, { job: second, filename: 'x' })).rejects.toThrow();
    // A new backup clears what was left of the one before.
    const third = await send(T.ctx, backup);
    expect(await readdir(dir)).toEqual([`${T.administrationId}.${third}.bak`, 'ready']);
  });

  it('takes a packed file that was converted elsewhere', async () => {
    const r = await uploadExpertmFile(T.ctx, { filename: 'dossier.ndjson.gz', chunks: chunks(new Uint8Array(gzipSync(exampleDossier().text()))) });
    expect(r.kind).toBe('document');
  });
});

describe('the typed opening balance (BE71)', () => {
  it('is for a Dutch administration only', async () => {
    const T = await createBelgianTenant('Beginbalans');
    const input = { startYear: 2026, balances: [{ ledgerAccountId: await accountId(T.ctx.administrationId, '400000'), amountCents: 100 }] };
    for (const run of [() => getOpeningBalanceSetup(T.ctx), () => previewOpeningBalance(T.ctx, input), () => confirmOpeningBalance(T.ctx, input)]) {
      await expect(run()).rejects.toThrow('alleen voor een Nederlandse administratie');
    }
  });
});
