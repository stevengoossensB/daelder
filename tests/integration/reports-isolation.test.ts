import '../helpers/storage';
import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { setExtractor } from '../../src/lib/extraction';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { ServiceError } from '../../src/services/context';
import { readDocument } from '../../src/services/documents';
import { EXPORT_TABLES, requestExport } from '../../src/services/export';
import { bookPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import {
  getBalanceSheet,
  getDashboard,
  getClientListing,
  getIntraListing,
  getLedgerAccountStatement,
  getPeriodStatus,
  getProfitAndLoss,
  getTrialBalance,
  getVatReport,
  getWorkCounts,
  getYearOverview,
  listOpenItems,
  searchJournalEntries,
} from '../../src/services/reports';
import { CSV_FIXTURE, ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant } from '../helpers/db';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, belgianCustomer, finalInvoice, germanCustomer } from '../helpers/sales';
import { parseCsv, readZip } from '../helpers/zip';

// SPEC.md: for every service a test with two administrations that proves A reads nothing of B,
// including the export: the CSVs of A contain no row of B and the zip holds every document of A and
// none of B.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
let A: Tenant;
let B: Tenant;
const b = { invoice: '', eu: '', purchase: '', bankTx: '', bankAccount: '' };
const a = { invoice: '' };
const code = (e: unknown) => (e instanceof ServiceError ? e.code : String(e));

async function idsOf(administrationId: string): Promise<string[]> {
  const r = await asOwner<{ id: string }>(
    `select id::text from journal_entries where administration_id = $1
     union all select id::text from journal_lines where administration_id = $1
     union all select id::text from sales_invoices where administration_id = $1
     union all select id::text from purchase_documents where administration_id = $1
     union all select id::text from documents where administration_id = $1
     union all select id::text from contacts where administration_id = $1
     union all select id::text from ledger_accounts where administration_id = $1
     union all select id::text from bank_transactions where administration_id = $1
     union all select id::text from audit_log where administration_id = $1`,
    [administrationId],
  );
  return r.rows.map((x) => x.id);
}

beforeAll(async () => {
  A = await createTenant('Rapporten isolatie A');
  B = await createTenant('Rapporten isolatie B');
  // B: sales (also an EU service for the ICP list), a booked purchase document, a bank booking and a VAT lock.
  await completeSeller(B.ctx, 'Bedrijf B');
  b.invoice = (await finalInvoice(B.ctx, (await belgianCustomer(B.ctx, { companyName: 'Klant van B', vatId: 'BE0987654394' })).id, { invoiceDate: '2026-05-04', amountCents: 77700 })).id;
  b.eu = (await finalInvoice(B.ctx, (await germanCustomer(B.ctx)).id, { code: 'VEUD', amountCents: 33300, invoiceDate: '2026-05-05' })).id;
  extractorAnswers(answer());
  const up = await uploadPurchaseDocument(B.ctx, { filename: 'b.pdf', bytes: pdfBytes() });
  await updatePurchaseDocumentDraft(B.ctx, { id: up.id, newSupplier: { companyName: 'Leverancier van B' } });
  b.purchase = (await bookPurchaseDocument(B.ctx, { id: up.id })).id;
  setExtractor(null);
  const imp = await importBankFile(B.ctx, { filename: 'ing.csv', bytes: CSV_FIXTURE });
  b.bankAccount = imp.bankAccountId;
  b.bankTx = (await listBankTransactions(B.ctx, { limit: 1 })).items[0]!.id;
  await bookBankTransaction(B.ctx, { id: b.bankTx, booking: { type: 'private' } });
  await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'vat', '2026-01-01', '2026-03-31')`, [B.administrationId]);
  await requestExport(B.ctx, { kind: 'tables_csv' });

  // A has data of its own, so an empty answer is not the reason a test passes.
  await completeSeller(A.ctx, 'Bedrijf A');
  a.invoice = (await finalInvoice(A.ctx, (await belgianCustomer(A.ctx, { companyName: 'Klant van A', vatId: 'BE0876543270' })).id, { invoiceDate: '2026-05-06', amountCents: 10000 })).id;
  await importBankFile(A.ctx, { filename: 'a.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-05-10', amountCents: 2500, name: 'Klant van A' }]) });
  const own = (await listBankTransactions(A.ctx, { limit: 1 })).items[0]!.id;
  await bookBankTransaction(A.ctx, { id: own, booking: { type: 'private' } });
});

describe('report services: A sees nothing of B', () => {
  it('VAT report and the listings contain only A', async () => {
    const r = await getVatReport(A.ctx, { year: 2026, quarter: 2 });
    expect(r.grids).toMatchObject({ '03': 10000, '54': 2100, '44': 0 });
    expect(r.intraListing.items).toEqual([]);
    expect(await getIntraListing(A.ctx, { year: 2026 })).toMatchObject({ items: [], totalCents: 0 });
    // A's own customer is below EUR 250.
    expect(await getClientListing(A.ctx, { year: 2026 })).toMatchObject({ items: [], belowThreshold: 1 });
    expect((await getClientListing(B.ctx, { year: 2026 })).items.map((i) => i.vatId)).toEqual(['BE0987654394']);
    const d = (await getVatReport(A.ctx, { year: 2026, quarter: 2, drillDown: { grid: '03' } })).drillDown!;
    expect(d.items.map((l) => l.sourceId)).toEqual([a.invoice]);
    // B sees its own, so the data is there.
    expect((await getVatReport(B.ctx, { year: 2026, quarter: 2 })).grids['44']).toBe(33300);
  });

  it('profit and loss, balance sheet, trial balance and year overview contain only A', async () => {
    expect(await getProfitAndLoss(A.ctx, { year: 2026 })).toMatchObject({ revenueTotalCents: 10000, expenseTotalCents: 0 });
    const bs = await getBalanceSheet(A.ctx, { date: '2026-12-31' });
    expect(bs.balances).toEqual({ '550000': 2500, '400000': 12100, '451000': -2100, '100100': -2500 });
    expect(bs).toMatchObject({ assetsCents: 14600, liabilitiesCents: 2100, equityCents: 2500, resultCents: 10000, balanced: true });
    const tb = await getTrialBalance(A.ctx, { year: 2026 });
    expect(tb.items.reduce((s, r) => s + r.debitCents, 0)).toBe(12100 + 2500);
    const y = await getYearOverview(A.ctx, { year: 2026 });
    expect(y).toMatchObject({ administrationName: 'Bedrijf A', profitAndLoss: { revenueTotalCents: 10000 } });
    expect(y.periodStatus.periods.every((q) => !q.vatLocked)).toBe(true);
  });

  it('open items, journal entries and ledger cards contain only A; ids of B are not found', async () => {
    const o = await listOpenItems(A.ctx, { limit: 100 });
    expect(o.items.map((i) => i.documentId)).toEqual([a.invoice]);
    const all = await searchJournalEntries(A.ctx, { limit: 100 });
    expect(all.items.map((e) => e.sourceType).sort()).toEqual(['bank_transaction', 'sales_invoice']);
    const bIds = new Set(await idsOf(B.administrationId));
    expect(JSON.stringify(all).match(/[0-9a-f-]{36}/g)!.filter((id) => bIds.has(id))).toEqual([]);
    const bBank = await accountId(B.administrationId, '550000');
    expect((await searchJournalEntries(A.ctx, { ledgerAccountId: bBank })).items).toEqual([]);
    expect(code(await getLedgerAccountStatement(A.ctx, { ledgerAccountId: bBank, year: 2026 }).catch((e: unknown) => e))).toBe('not_found');
    expect((await searchJournalEntries(A.ctx, { search: 'Klant van B' })).items).toEqual([]);
  });

  it('dashboard and period status contain only A', async () => {
    const d = await getDashboard(A.ctx, { date: '2026-05-31' });
    expect(d.sales).toMatchObject({ openCount: 1, openCents: 12100 });
    expect(d.purchases).toEqual({ draftCount: 0, unpaidCount: 0, unpaidCents: 0 });
    expect(d.bank.unprocessedCount).toBe(0);
    expect(d.vat.totalCents).toBe(2100);
    // The menu counts are the same numbers; B has unprocessed transactions, A has none.
    expect(await getWorkCounts(A.ctx)).toEqual({ unprocessedCount: 0, unprocessedOnArchivedAccounts: 0, purchaseDraftCount: 0 });
    expect((await getWorkCounts(B.ctx)).unprocessedCount).toBeGreaterThan(0);
    expect((await getPeriodStatus(A.ctx, { year: 2026 })).periods[0]!.vatLocked).toBe(false);
    expect((await getPeriodStatus(B.ctx, { year: 2026 })).periods[0]!.vatLocked).toBe(true);
  });

  it('a user of A who names administration B is refused by every report service', async () => {
    const ctx = { ...A.ctx, administrationId: B.administrationId };
    const calls: [string, () => Promise<unknown>][] = [
      ['getVatReport', () => getVatReport(ctx, { year: 2026 })],
      ['getIntraListing', () => getIntraListing(ctx, { year: 2026 })],
      ['getClientListing', () => getClientListing(ctx, { year: 2026 })],
      ['getProfitAndLoss', () => getProfitAndLoss(ctx, { year: 2026 })],
      ['getBalanceSheet', () => getBalanceSheet(ctx, { date: '2026-12-31' })],
      ['getTrialBalance', () => getTrialBalance(ctx, { year: 2026 })],
      ['listOpenItems', () => listOpenItems(ctx)],
      ['getLedgerAccountStatement', async () => getLedgerAccountStatement(ctx, { ledgerAccountId: await accountId(B.administrationId, '550000'), year: 2026 })],
      ['searchJournalEntries', () => searchJournalEntries(ctx)],
      ['getDashboard', () => getDashboard(ctx)],
      ['getWorkCounts', () => getWorkCounts(ctx)],
      ['getPeriodStatus', () => getPeriodStatus(ctx, { year: 2026 })],
      ['getYearOverview', () => getYearOverview(ctx, { year: 2026 })],
      ['requestExport', () => requestExport(ctx, { kind: 'tables_csv' })],
    ];
    for (const [name, call] of calls) expect([name, code(await call().catch((e: unknown) => e))]).toEqual([name, 'forbidden']);
  });
});

describe('export: A gets everything of A and nothing of B', () => {
  it('every table as CSV: each row belongs to A, no id of B appears, row counts equal the database', async () => {
    const exp = await requestExport(A.ctx, { kind: 'tables_csv' });
    expect(exp).toMatchObject({ kind: 'export', exportKind: 'tables_csv', mimeType: 'application/zip', fileCount: EXPORT_TABLES.length + 1 });
    const files = readZip((await readDocument(A.ctx, exp.id)).bytes);
    expect([...files.keys()].sort()).toEqual(['tabellen.csv', ...EXPORT_TABLES.map((t) => `${t}.csv`)].sort());
    const bIds = new Set([B.administrationId, ...(await idsOf(B.administrationId))]);
    for (const table of EXPORT_TABLES) {
      const text = files.get(`${table}.csv`)!.toString('utf8');
      const { header, rows } = parseCsv(text);
      const col = header.indexOf(table === 'administrations' ? 'id' : 'administration_id');
      expect(col, table).toBeGreaterThanOrEqual(0);
      for (const row of rows) expect([table, row[col]]).toEqual([table, A.administrationId]);
      const leaked = (text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? []).filter((id) => bIds.has(id));
      expect([table, leaked]).toEqual([table, []]);
      const filter = table === 'administrations' ? 'id' : 'administration_id';
      const n = await asOwner<{ n: number }>(`select count(*)::int as n from ${table} where ${filter} = $1`, [A.administrationId]);
      // The export's own document row and audit row are written after the CSVs were read.
      const expected = n.rows[0]!.n - (table === 'documents' || table === 'audit_log' ? 1 : 0);
      expect([table, rows.length]).toEqual([table, expected]);
    }
    expect(parseCsv(files.get('journal_lines.csv')!.toString('utf8')).rows.length).toBeGreaterThan(3);
    expect(files.get('administrations.csv')!.toString('utf8')).toContain('Bedrijf A');
    expect(files.get('administrations.csv')!.toString('utf8')).not.toContain('Bedrijf B');
  });

  it('all documents as zip: every document of A (by sha256), none of B, and no earlier exports', async () => {
    // A gets a purchase document too, so the zip has more than one kind.
    extractorAnswers(answer());
    const up = await uploadPurchaseDocument(A.ctx, { filename: 'bon van A.pdf', bytes: pdfBytes() });
    setExtractor(null);
    const exp = await requestExport(A.ctx, { kind: 'documents_zip' });
    const files = readZip((await readDocument(A.ctx, exp.id)).bytes);
    const shaOf = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
    const inZip = [...files].filter(([name]) => name.startsWith('documenten/')).map(([, data]) => shaOf(data)).sort();
    const docs = async (adm: string) => (await asOwner<{ sha256: string; kind: string }>('select sha256, kind from documents where administration_id = $1', [adm])).rows;
    const aDocs = await docs(A.administrationId);
    expect(inZip).toEqual(aDocs.filter((d) => d.kind !== 'export').map((d) => d.sha256).sort());
    expect(aDocs.some((d) => d.kind === 'bank_file')).toBe(true);
    expect([...files.keys()].some((n) => n.startsWith('documenten/purchase/') && n.endsWith('bon van A.pdf'))).toBe(true);
    const bShas = new Set((await docs(B.administrationId)).map((d) => d.sha256));
    expect(bShas.size).toBeGreaterThan(1);
    expect(inZip.filter((s) => bShas.has(s))).toEqual([]);
    const manifest = parseCsv(files.get('documenten.csv')!.toString('utf8'));
    expect(manifest.rows.map((r) => r[0]).sort()).toEqual(
      (await asOwner<{ id: string }>(`select id from documents where administration_id = $1 and kind <> 'export'`, [A.administrationId])).rows.map((r) => r.id).sort(),
    );
    expect(manifest.rows.map((r) => r[0])).toContain(up.documentId);
  });
});
