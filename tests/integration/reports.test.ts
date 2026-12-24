import '../helpers/storage';
import { randomUUID } from 'node:crypto';
import { extractText } from 'unpdf';
import { beforeAll, describe, expect, it } from 'vitest';
import { formatEuro } from '../../src/core/money';
import { RUBRICS } from '../../src/core/vat';
import { ownerDb } from '../../src/db/admin';
import { TEST_ADMINISTRATION_ID, bookTestAdministration } from '../../src/db/seed';
import { setExtractor } from '../../src/lib/extraction';
import { bookBankTransaction, importBankFile, listBankTransactions } from '../../src/services/bank';
import { type Ctx } from '../../src/services/context';
import { readDocument } from '../../src/services/documents';
import { closeVatQuarter } from '../../src/services/closing';
import { requestExport } from '../../src/services/export';
import { bookPurchaseDocument, updatePurchaseDocumentDraft, uploadPurchaseDocument } from '../../src/services/purchases';
import {
  getBalanceSheet,
  getDashboard,
  getIcpList,
  getLedgerAccountStatement,
  getPeriodStatus,
  getProfitAndLoss,
  getTrialBalance,
  getVatReport,
  listOpenItems,
  searchJournalEntries,
} from '../../src/services/reports';
import balans from '../fixtures/verwacht/balans.json';
import btwOverzicht from '../fixtures/verwacht/btw-overzicht.json';
import winstEnVerlies from '../fixtures/verwacht/winst-en-verlies.json';
import { ingCsv } from '../helpers/bank';
import { accountId, asOwner, createTenant, createUser, ownerUrl } from '../helpers/db';
import { answer, extractorAnswers, pdfBytes } from '../helpers/purchases';
import { completeSeller, dutchCustomer, finalInvoice, germanCustomer } from '../helpers/sales';

// PLAN.md fase 6: on the fixed test administration the VAT report, profit and loss and balance sheet
// equal tests/fixtures/verwacht exactly, read through the services as the app role. Properties: the
// balance sheet balances on every date with entries, the ledger cards add up to 0, and the drill-down
// of every rubric adds up to the rubric amount.

let seeded: Ctx;
const toRecord = (rows: { code: string; amountCents: number }[]) => Object.fromEntries(rows.map((r) => [r.code, r.amountCents]));

async function entryDates(administrationId: string): Promise<string[]> {
  const r = await asOwner<{ date: string }>('select distinct date::text as date from journal_entries where administration_id = $1 order by 1', [administrationId]);
  return r.rows.map((x) => x.date);
}

/** A fresh administration with the same bookings as the fixed test administration. */
async function copyOfTestAdministration(name: string) {
  const t = await createTenant(name);
  const { db, close } = ownerDb(ownerUrl());
  try {
    await db.transaction((tx) => bookTestAdministration(tx, t.administrationId));
  } finally {
    await close();
  }
  return t;
}

beforeAll(async () => {
  // A viewer: reports only read.
  const userId = await createUser('Rapporten');
  await asOwner(`insert into memberships (administration_id, user_id, role) values ($1, $2, 'viewer')`, [TEST_ADMINISTRATION_ID, userId]);
  seeded = { userId, administrationId: TEST_ADMINISTRATION_ID, source: 'ui', requestId: randomUUID() };
});

describe('fixed test administration equals tests/fixtures/verwacht', () => {
  it('VAT report Q1 2026 equals btw-overzicht.json', async () => {
    const { _toelichting, ...expected } = btwOverzicht;
    void _toelichting;
    const r = await getVatReport(seeded, { year: 2026, quarter: 1 });
    expect({ rubrics: r.rubrics, due5aCents: r.due5aCents, input5bCents: r.input5bCents, totalCents: r.totalCents }).toEqual(expected);
    expect(r.period).toEqual({ from: '2026-01-01', to: '2026-03-31' });
    expect(r.unsupportedRubrics).toEqual(['1c', '1d', '3a', '3c']);
    // The same quarter given as dates.
    expect((await getVatReport(seeded, { from: '2026-01-01', to: '2026-03-31' })).rubrics).toEqual(expected.rubrics);
  });

  it('profit and loss Q1 2026 equals winst-en-verlies.json', async () => {
    const pl = await getProfitAndLoss(seeded, { year: 2026, quarter: 1 });
    expect({ revenue: toRecord(pl.revenue), expenses: toRecord(pl.expenses), revenueTotalCents: pl.revenueTotalCents, expenseTotalCents: pl.expenseTotalCents, resultCents: pl.resultCents }).toEqual({
      revenue: winstEnVerlies.revenue,
      expenses: winstEnVerlies.expenses,
      revenueTotalCents: winstEnVerlies.revenueTotalCents,
      expenseTotalCents: winstEnVerlies.expenseTotalCents,
      resultCents: winstEnVerlies.resultCents,
    });
  });

  it('balance sheet per 31-03-2026 equals balans.json', async () => {
    const b = await getBalanceSheet(seeded, { date: '2026-03-31' });
    expect(b.balances).toEqual(balans.balances);
    // balans.json counts equity with the liabilities ("passiva"); the test administration has none.
    expect(b.equityCents).toBe(0);
    expect({ assetsCents: b.assetsCents, liabilitiesCents: b.liabilitiesCents + b.equityCents, resultCents: b.resultCents }).toEqual({
      assetsCents: balans.assetsCents,
      liabilitiesCents: balans.liabilitiesCents,
      resultCents: balans.resultCents,
    });
    expect(b).toMatchObject({ currentYearResultCents: balans.resultCents, priorYearsResultCents: 0, balanced: true });
  });

  it('property: the balance sheet balances on every date that has entries', async () => {
    const dates = await entryDates(TEST_ADMINISTRATION_ID);
    expect(dates.length).toBeGreaterThan(10);
    for (const date of dates) {
      const b = await getBalanceSheet(seeded, { date });
      expect(b.balanced, date).toBe(true);
      expect(b.assetsCents, date).toBe(b.liabilitiesCents + b.equityCents + b.resultCents);
    }
  });

  it('property: the closing balances of all ledger cards add up to 0', async () => {
    const tb = await getTrialBalance(seeded, { year: 2026 });
    expect(tb.items.length).toBeGreaterThan(5);
    expect(tb.items.reduce((a, r) => a + r.closingBalanceCents, 0)).toBe(0);
    // And card by card, through the statement itself.
    let sum = 0;
    for (const r of tb.items) {
      const s = await getLedgerAccountStatement(seeded, { ledgerAccountId: r.accountId, year: 2026 });
      expect(s.closingBalanceCents, r.code).toBe(r.closingBalanceCents);
      expect(s.items.at(-1)?.balanceCents ?? s.openingBalanceCents, r.code).toBe(s.closingBalanceCents);
      sum += s.closingBalanceCents;
    }
    expect(sum).toBe(0);
  });

  it('property: the drill-down of every rubric and component adds up to the rubric amount', async () => {
    const r = await getVatReport(seeded, { year: 2026, quarter: 1 });
    for (const rubric of RUBRICS) {
      for (const component of ['base', 'vat'] as const) {
        const d = (await getVatReport(seeded, { year: 2026, quarter: 1, drillDown: { rubric, component } })).drillDown!;
        const expected = component === 'base' ? r.rubrics[rubric].baseCents : r.rubrics[rubric].vatCents;
        expect(d.nextCursor).toBeNull();
        expect([rubric, component, d.totalReportedCents]).toEqual([rubric, component, expected]);
        expect([rubric, component, d.items.reduce((a, l) => a + l.reportedCents, 0)]).toEqual([rubric, component, expected]);
        expect(d.items.every((l) => l.vatRubric === rubric && l.vatComponent === component && l.vatCode)).toBe(true);
      }
    }
  });

  it('the drill-down pages with limit and cursor', async () => {
    const first = (await getVatReport(seeded, { year: 2026, quarter: 1, drillDown: { rubric: '5b', limit: 2 } })).drillDown!;
    expect(first.items).toHaveLength(2);
    const rest = (await getVatReport(seeded, { year: 2026, quarter: 1, drillDown: { rubric: '5b', limit: 100, cursor: first.nextCursor! } })).drillDown!;
    expect([...first.items, ...rest.items].reduce((a, l) => a + l.reportedCents, 0)).toBe(btwOverzicht.rubrics['5b'].vatCents);
  });

  it('open items reconcile with the debtors and creditors balances (no documents in the seed: unallocated)', async () => {
    const o = await listOpenItems(seeded, { date: '2026-03-31' });
    expect(o.items).toEqual([]);
    expect(o.receivables).toEqual({ count: 0, totalCents: balans.balances['400000'], unallocatedCents: balans.balances['400000'] });
    expect(o.payables).toEqual({ count: 0, totalCents: -balans.balances['440000'], unallocatedCents: -balans.balances['440000'] });
  });

  it('journal entries: newest first, filters and cursor', async () => {
    const all = await searchJournalEntries(seeded, { limit: 100 });
    expect(all.items).toHaveLength(18);
    expect(all.items.map((e) => e.entryNo)).toEqual([...all.items.map((e) => e.entryNo)].sort((a, b) => b - a));
    const p1 = await searchJournalEntries(seeded, { limit: 5 });
    const p2 = await searchJournalEntries(seeded, { limit: 5, cursor: p1.nextCursor! });
    expect([...p1.items, ...p2.items].map((e) => e.id)).toEqual(all.items.slice(0, 10).map((e) => e.id));
    expect((await searchJournalEntries(seeded, { search: 'afrondingsgeval' })).items.map((e) => e.description)).toEqual(['V-09 Afrondingsgeval']);
    expect((await searchJournalEntries(seeded, { search: '100%_' })).items).toEqual([]);
    const eu = await searchJournalEntries(seeded, { ledgerAccountId: await accountId(TEST_ADMINISTRATION_ID, '700100') });
    expect(eu.items.map((e) => e.description)).toEqual(['V-05 Dienst aan EU-klant']);
    expect(eu.items[0]!.lines.map((l) => l.ledgerAccountCode).sort()).toEqual(['400000', '700100']);
    expect((await searchJournalEntries(seeded, { from: '2026-03-01', to: '2026-03-31' })).items.map((e) => e.date.slice(0, 7))).toEqual(['2026-03', '2026-03', '2026-03']);
    expect((await searchJournalEntries(seeded, { sourceType: 'sales_invoice' })).items).toEqual([]);
  });

  it('period status without closings: every quarter open, with the return deadline (O9)', async () => {
    const s = await getPeriodStatus(seeded, { year: 2026 });
    expect(s.yearClosed).toBeNull();
    expect(s.quarters.map((q) => [q.vatLocked, q.fullLocked, q.vatReturn, q.returnDueDate])).toEqual([
      [false, false, null, '2026-04-30'],
      [false, false, null, '2026-07-31'],
      [false, false, null, '2026-10-31'],
      [false, false, null, '2027-01-31'],
    ]);
  });

  it('the dashboard shows the VAT of the quarter of the given date', async () => {
    const d = await getDashboard(seeded, { date: '2026-02-15' });
    expect(d.vat).toMatchObject({ year: 2026, quarter: 1, totalCents: btwOverzicht.totalCents, due5aCents: btwOverzicht.due5aCents, input5bCents: btwOverzicht.input5bCents, returnDueDate: '2026-04-30', vatLocked: false });
    expect(d.previousQuarterVat).toMatchObject({ year: 2025, quarter: 4, totalCents: 0 });
    expect(d.bank).toEqual({ unprocessedCount: 0, unprocessedOnArchivedAccounts: 0 });
  });

  it('a VAT report over Q4 reminds of private use and the yearly corrections (O7)', async () => {
    expect((await getVatReport(seeded, { year: 2026, quarter: 4 })).notices.map((n) => n.code)).toEqual(['year_end_corrections']);
    expect((await getVatReport(seeded, { year: 2026, quarter: 3 })).notices).toEqual([]);
  });

  it('refuses an invalid period', async () => {
    await expect(getVatReport(seeded, { from: '2026-03-31', to: '2026-01-01' })).rejects.toMatchObject({ code: 'validation' });
    await expect(getProfitAndLoss(seeded, { quarter: 2 })).rejects.toMatchObject({ code: 'validation' });
    await expect(getBalanceSheet(seeded, { date: '2026-02-30' })).rejects.toMatchObject({ code: 'validation' });
  });
});

describe('reports on invoices, purchase documents and bank bookings', () => {
  let T: Awaited<ReturnType<typeof createTenant>>;
  const ids = { inv: '', invNumber: '', eu: '', purchase: '', bankTx: '' };

  beforeAll(async () => {
    T = await createTenant('Rapporten scenario');
    await completeSeller(T.ctx);
    const inv = await finalInvoice(T.ctx, (await dutchCustomer(T.ctx)).id, { invoiceDate: '2026-06-15', amountCents: 10000 });
    ids.inv = inv.id;
    ids.invNumber = inv.number!;
    ids.eu = (await finalInvoice(T.ctx, (await germanCustomer(T.ctx)).id, { code: 'VEUD', amountCents: 40000, invoiceDate: '2026-06-20', deliveryDate: '2026-06-30' })).id;
    extractorAnswers(answer());
    const up = await uploadPurchaseDocument(T.ctx, { filename: 'hosting.pdf', bytes: pdfBytes() });
    await updatePurchaseDocumentDraft(T.ctx, { id: up.id, newSupplier: { companyName: 'Voorbeeld Hosting B.V.' } });
    ids.purchase = (await bookPurchaseDocument(T.ctx, { id: up.id })).id;
    setExtractor(null);
    await importBankFile(T.ctx, { filename: 'bank.csv', bytes: ingCsv('NL13TEST0123456789', [{ date: '2026-07-02', amountCents: 5000, name: 'Klant BV', description: `Factuur ${inv.number}` }]) });
    ids.bankTx = (await listBankTransactions(T.ctx, { limit: 1 })).items[0]!.id;
    await bookBankTransaction(T.ctx, { id: ids.bankTx, booking: { type: 'match', items: [{ kind: 'sales_invoice', id: inv.id }] } });
  });

  it('open items per invoice and purchase document, as of a date, with days overdue', async () => {
    const june = await listOpenItems(T.ctx, { date: '2026-06-30' });
    expect(june.items.map((i) => [i.kind, i.documentId, i.openCents])).toEqual([
      ['sales_invoice', ids.inv, 12100],
      ['sales_invoice', ids.eu, 40000],
      ['purchase_document', ids.purchase, 12100],
    ]);
    const july = await listOpenItems(T.ctx, { date: '2026-07-31' });
    const inv = july.items.find((i) => i.documentId === ids.inv)!;
    expect(inv).toMatchObject({ number: ids.invNumber, contactName: 'Klant BV', documentDate: '2026-06-15', documentTotalCents: 12100, openCents: 7100 });
    expect(inv.daysOverdue).toBe(Math.round((Date.parse('2026-07-31') - Date.parse(inv.dueDate!)) / 86400000));
    expect(july.items.find((i) => i.documentId === ids.purchase)).toMatchObject({ number: 'VH-2026-0042', contactName: 'Voorbeeld Hosting B.V.', openCents: 12100 });
    expect(july.receivables).toEqual({ count: 2, totalCents: 47100, unallocatedCents: 0 });
    expect(july.payables).toEqual({ count: 1, totalCents: 12100, unallocatedCents: 0 });
    expect((await listOpenItems(T.ctx, { date: '2026-07-31', kind: 'payable' })).items.map((i) => i.documentId)).toEqual([ids.purchase]);
    const page = await listOpenItems(T.ctx, { date: '2026-07-31', limit: 2 });
    expect(page.items).toHaveLength(2);
    expect((await listOpenItems(T.ctx, { date: '2026-07-31', limit: 2, cursor: page.nextCursor! })).items).toHaveLength(1);
  });

  it('the VAT report puts the EU service in 3b on its delivery date and lists it per customer VAT id', async () => {
    const q2 = await getVatReport(T.ctx, { year: 2026, quarter: 2 });
    expect(q2.rubrics['3b']).toEqual({ baseCents: 40000, vatCents: 0 });
    expect(q2.rubrics['1a']).toEqual({ baseCents: 10000, vatCents: 2100 });
    expect(q2.icp).toMatchObject({ totalCents: 40000, missingVatIdCents: 0, items: [{ vatId: 'DE123456789', countryCode: 'DE', name: 'Kunde GmbH', servicesCents: 40000 }] });
    expect(await getIcpList(T.ctx, { year: 2026, quarter: 2 })).toEqual(q2.icp);
    const d = (await getVatReport(T.ctx, { year: 2026, quarter: 2, drillDown: { rubric: '3b' } })).drillDown!;
    expect(d.items.map((l) => [l.sourceType, l.sourceId, l.reportedCents, l.vatCode])).toEqual([['sales_invoice', ids.eu, 40000, 'VEUD']]);
    expect((await getVatReport(T.ctx, { year: 2026, quarter: 1 })).rubrics['5b']).toEqual({ baseCents: 0, vatCents: 2100 });
  });

  it('the bank ledger card has the payment with a running balance; all cards add up to 0', async () => {
    const bank = await accountId(T.administrationId, '550000');
    const s = await getLedgerAccountStatement(T.ctx, { ledgerAccountId: bank, year: 2026 });
    expect(s).toMatchObject({ account: { code: '550000' }, openingBalanceCents: 0, debitCents: 5000, creditCents: 0, closingBalanceCents: 5000, lineCount: 1 });
    expect(s.items.map((l) => [l.date, l.amountCents, l.balanceCents, l.sourceType, l.sourceId])).toEqual([['2026-07-02', 5000, 5000, 'bank_transaction', ids.bankTx]]);
    const later = await getLedgerAccountStatement(T.ctx, { ledgerAccountId: bank, from: '2026-08-01', to: '2026-12-31' });
    expect(later).toMatchObject({ openingBalanceCents: 5000, closingBalanceCents: 5000, items: [] });
    expect((await getTrialBalance(T.ctx, { year: 2026 })).items.reduce((a, r) => a + r.closingBalanceCents, 0)).toBe(0);
    await expect(getLedgerAccountStatement(T.ctx, { ledgerAccountId: randomUUID(), year: 2026 })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('the balance sheet balances on every date with entries; profit and loss over the year', async () => {
    for (const date of await entryDates(T.administrationId)) expect((await getBalanceSheet(T.ctx, { date })).balanced, date).toBe(true);
    const pl = await getProfitAndLoss(T.ctx, { year: 2026 });
    expect(pl).toMatchObject({ revenueTotalCents: 50000, expenseTotalCents: 10000, resultCents: 40000 });
  });

  it('journal entries by source, ledger account and text', async () => {
    expect((await searchJournalEntries(T.ctx, { sourceType: 'sales_invoice' })).items.map((e) => e.salesInvoiceId).sort()).toEqual([ids.inv, ids.eu].sort());
    const bank = await searchJournalEntries(T.ctx, { ledgerAccountId: await accountId(T.administrationId, '550000') });
    expect(bank.items.map((e) => e.bankTransactionId)).toEqual([ids.bankTx]);
    expect((await searchJournalEntries(T.ctx, { search: ids.invNumber })).items.map((e) => e.sourceType)).toContain('sales_invoice');
  });

  it('the dashboard counts open invoices, unpaid purchase documents and VAT per quarter', async () => {
    const d = await getDashboard(T.ctx, { date: '2026-07-15' });
    expect(d.vat).toMatchObject({ year: 2026, quarter: 3, totalCents: 0, returnDueDate: '2026-10-31' });
    expect(d.previousQuarterVat).toMatchObject({ year: 2026, quarter: 2, due5aCents: 2100, input5bCents: 0, totalCents: 2100, vatLocked: false });
    expect(d.bank).toEqual({ unprocessedCount: 0, unprocessedOnArchivedAccounts: 0 });
    expect(d.purchases).toEqual({ draftCount: 0, unpaidCount: 1, unpaidCents: 12100 });
    expect(d.sales).toEqual({ openCount: 2, openCents: 47100, overdueCount: 2, overdueCents: 47100 });
    expect((await getDashboard(T.ctx, { date: '2026-06-25' })).sales).toMatchObject({ overdueCount: 0 });
  });

  it('period status reads period locks, VAT returns and year closings', async () => {
    // A fresh administration closed through the closing service (0006 only accepts a VAT return
    // together with its closing entry and VAT lock in one transaction).
    const F = await createTenant('Periodestatus');
    await asOwner(`update administrations set bookkeeping_start_date = '2026-01-01' where id = $1`, [F.administrationId]);
    await closeVatQuarter(F.ctx, { year: 2026, quarter: 1 });
    const q2 = await closeVatQuarter(F.ctx, { year: 2026, quarter: 2, filedOn: '2026-07-20' });
    const s = await getPeriodStatus(F.ctx, { year: 2026 });
    expect(s.quarters[1]).toMatchObject({ quarter: 2, vatLocked: true, fullLocked: false, vatReturn: { payableCents: 0, periodStart: '2026-04-01', periodEnd: '2026-06-30', filedOn: '2026-07-20' } });
    expect(q2.closed).toBe(true);
    expect(s.quarters.filter((q) => q.vatLocked)).toHaveLength(2);
    expect((await getDashboard(F.ctx, { date: '2026-07-15' })).previousQuarterVat.vatLocked).toBe(true);
  });
});

describe('year overview PDF', () => {
  it('is rendered like the invoice PDF and holds profit and loss, balance sheet and VAT per quarter', async () => {
    const T = await copyOfTestAdministration('Jaaroverzicht');
    const exp = await requestExport(T.ctx, { kind: 'year_overview_pdf', year: 2026 });
    expect(exp).toMatchObject({ kind: 'export', exportKind: 'year_overview_pdf', mimeType: 'application/pdf', originalFilename: 'daelder-jaaroverzicht-2026.pdf', fileCount: 1 });
    expect(exp.downloadUrl).toContain(`/api/documenten/${exp.id}`);
    const { bytes } = await readDocument(T.ctx, exp.id);
    const text = (await extractText(new Uint8Array(bytes), { mergePages: true })).text.replace(/\s+/g, ' ');
    for (const s of ['Jaaroverzicht 2026', 'Winst-en-verliesrekening', 'Balans per 31-12-2026', 'Btw per kwartaal', 'Resultaat lopend boekjaar']) expect(text).toContain(s);
    for (const cents of [winstEnVerlies.revenueTotalCents, winstEnVerlies.expenseTotalCents, winstEnVerlies.resultCents, balans.assetsCents, btwOverzicht.totalCents, btwOverzicht.due5aCents]) {
      expect(text).toContain(formatEuro(cents));
    }
    await expect(requestExport(T.ctx, { kind: 'year_overview_pdf' })).rejects.toMatchObject({ code: 'validation' });
  });
});
