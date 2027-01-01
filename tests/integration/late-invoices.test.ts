import '../helpers/storage';
import { beforeAll, describe, expect, it } from 'vitest';
import { updateAdministration } from '../../src/services/administration';
import { closeFiscalYear, closeVatQuarter, getVatQuarter } from '../../src/services/closing';
import { getJournalEntry } from '../../src/services/journal';
import { getBalanceSheet, getPeriodStatus, getVatReport } from '../../src/services/reports';
import { type SalesInvoice, deleteSalesInvoiceDraft, finalizeSalesInvoice, getSalesInvoice } from '../../src/services/sales-invoices';
import { asOwner, createTenant } from '../helpers/db';
import { startWith } from '../helpers/opening-balance';
import { completeSeller, draft, dutchCustomer, finalInvoice, germanCustomer } from '../helpers/sales';

// PLAN.md fase 27, punt 3 (B232): the VAT of an invoice that is issued too late.

type Tenant = Awaited<ReturnType<typeof createTenant>>;

async function tenant(name: string) {
  const t = await createTenant(name);
  await completeSeller(t.ctx);
  return { ...t, customer: (await dutchCustomer(t.ctx)).id };
}
const dates = async (t: Tenant, inv: SalesInvoice) => {
  const { date, vatDate } = await getJournalEntry(t.ctx, inv.journalEntryId!);
  return { date, vatDate };
};
const rubric1a = async (t: Tenant, quarter: number, year = 2025) => (await getVatReport(t.ctx, { year, quarter })).rubrics['1a'];
const auditSummary = async (id: string) =>
  (await asOwner<{ summary: Record<string, unknown> }>("select summary from audit_log where entity_id = $1 and action = 'sales_invoice.finalize'", [id])).rows[0]!.summary;

const LATE = { invoiceDate: '2025-04-02', deliveryDate: '2025-01-10' };
const FACTS = { deliveryDate: '2025-01-10', latestInvoiceDate: '2025-02-15', belongsIn: { year: 2025, quarter: 1 } };

describe('a late invoice (B232)', () => {
  let T: Awaited<ReturnType<typeof tenant>>;
  let moved: SalesInvoice;
  beforeAll(async () => {
    T = await tenant('Te late factuur');
  });

  it('goes in the return of the earlier quarter while that is open; the entry keeps the invoice date', async () => {
    const d = await draft(T.ctx, T.customer, LATE);
    expect(d).toMatchObject({ vatDate: '2025-02-15', lateInvoice: { ...FACTS, moved: true }, notices: [expect.stringContaining('De btw komt daarom in het eerste kwartaal van 2025')] });
    moved = await finalizeSalesInvoice(T.ctx, { id: d.id, confirmedVatDate: '2025-02-15' });
    expect(moved).toMatchObject({ invoiceDate: '2025-04-02', vatDate: '2025-02-15', lateInvoice: { ...FACTS, moved: true }, notices: [expect.stringContaining('De btw staat daarom in het eerste kwartaal van 2025')] });
    expect(await dates(T, moved)).toEqual({ date: '2025-04-02', vatDate: '2025-02-15' });
    expect(await rubric1a(T, 1)).toEqual({ baseCents: 10000, vatCents: 2100 });
    expect(await rubric1a(T, 2)).toEqual({ baseCents: 0, vatCents: 0 });
    expect(await auditSummary(moved.id)).toMatchObject({ vatDate: '2025-02-15', lateInvoice: { ...FACTS, moved: true } });
  });

  it('is in the return when that quarter is closed, and still says so afterwards', async () => {
    expect(await closeVatQuarter(T.ctx, { year: 2025, quarter: 1 })).toMatchObject({ closed: true, payableCents: 2100 });
    expect(await getSalesInvoice(T.ctx, moved.id)).toEqual(moved);
  });

  it('is a correction on that quarter once its return is closed, after the confirmation (B250)', async () => {
    const d = await draft(T.ctx, T.customer, LATE);
    expect(d).toMatchObject({ correctsQuarter: FACTS.belongsIn, notices: [expect.stringContaining('De btw hoort in het eerste kwartaal van 2025, en die aangifte is al afgesloten. Definitief maken boekt daarom een correctie op die aangifte.')] });
    await expect(finalizeSalesInvoice(T.ctx, { id: d.id })).rejects.toMatchObject({ code: 'validation', details: { vatCorrection: FACTS.belongsIn } });
    expect((await getSalesInvoice(T.ctx, d.id)).status).toBe('draft');
    const inv = await finalizeSalesInvoice(T.ctx, { id: d.id, vatCorrection: true });
    expect(inv).toMatchObject({ invoiceDate: '2025-04-02', vatDate: '2025-04-02', correctsQuarter: FACTS.belongsIn, lateInvoice: { ...FACTS, moved: false } });
    expect(inv.notices).toEqual([expect.stringContaining('De factuur is een correctie op die aangifte.')]);
    expect(await dates(T, inv)).toEqual({ date: '2025-04-02', vatDate: '2025-04-02' });
    expect((await getVatQuarter(T.ctx, FACTS.belongsIn)).openCorrections).toMatchObject({ netVatCents: 2100, verdict: 'may_join', entries: [{ salesInvoiceId: inv.id }] });
    expect(await getVatQuarter(T.ctx, { year: 2025, quarter: 2 })).toMatchObject({ payableCents: 0 });
    expect(await auditSummary(inv.id)).toMatchObject({ vatDate: '2025-04-02', correctsQuarter: FACTS.belongsIn, lateInvoice: { ...FACTS, moved: false } });
  });

  it('is refused when a quarter was closed after the user saw where the VAT would go', async () => {
    const d = await draft(T.ctx, T.customer, LATE);
    await expect(finalizeSalesInvoice(T.ctx, { id: d.id, confirmedVatDate: '2025-02-15' })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('intussen een btw-kwartaal afgesloten') });
    expect((await getSalesInvoice(T.ctx, d.id)).status).toBe('draft');
  });

  it('an invoice in time, and EU services, are as they were', async () => {
    const inTime = await finalInvoice(T.ctx, T.customer, { invoiceDate: '2025-07-15', deliveryDate: '2025-06-30' });
    expect(inTime).toMatchObject({ vatDate: '2025-07-15', lateInvoice: null, notices: [] });
    expect((await auditSummary(inTime.id)).lateInvoice).toBeUndefined();
    const eu = await finalInvoice(T.ctx, (await germanCustomer(T.ctx)).id, { code: 'VEUD', invoiceDate: '2025-10-02', deliveryDate: '2025-06-10' });
    expect(eu).toMatchObject({ vatDate: '2025-06-10', lateInvoice: null });
  });
});

describe('a late invoice over the turn of the year (B232)', () => {
  it('has its VAT in the last quarter of the old year and its revenue in the new year; both still close', async () => {
    const T = await tenant('Te laat over het jaar');
    const inv = await finalInvoice(T.ctx, T.customer, { invoiceDate: '2025-01-20', deliveryDate: '2024-11-12' });
    expect(await dates(T, inv)).toEqual({ date: '2025-01-20', vatDate: '2024-12-15' });
    expect(await closeVatQuarter(T.ctx, { year: 2024, quarter: 4 })).toMatchObject({ payableCents: 2100 });
    expect(await closeFiscalYear(T.ctx, { year: 2024 })).toMatchObject({ resultCents: 0 });
    // On 31-12 the VAT is owed while the invoice is not there yet.
    expect((await getBalanceSheet(T.ctx, { date: '2024-12-31' })).balances).toMatchObject({ '1500': 2100, '1550': -2100 });
    expect((await getBalanceSheet(T.ctx, { date: '2025-01-31' })).balances).toMatchObject({ '1100': 12100, '1550': -2100 });
    expect(await rubric1a(T, 1)).toEqual({ baseCents: 0, vatCents: 0 });
  });
});

describe('a late invoice from before the books in Daelder (B232)', () => {
  it('stays in the quarter of the invoice date: before the start date, and before an opening balance', async () => {
    const byDate = await tenant('Startdatum in april');
    await updateAdministration(byDate.ctx, { bookkeepingStartDate: '2025-04-01' });
    const byBalance = await tenant('Beginbalans in 2025');
    await startWith(byBalance.ctx, 2025, { '1000': 10000, '0500': -10000 });
    for (const [t, dates, quarter] of [[byDate, LATE, 2], [byBalance, { invoiceDate: '2025-01-20', deliveryDate: '2024-11-12' }, 1]] as const) {
      const inv = await draft(t.ctx, t.customer, dates);
      expect(inv.notices).toEqual([expect.stringContaining('maar die periode ligt voor de start van je boekhouding in Daelder')]);
      expect(await finalizeSalesInvoice(t.ctx, { id: inv.id })).toMatchObject({ vatDate: dates.invoiceDate, lateInvoice: { moved: false } });
      expect(await rubric1a(t, quarter)).toEqual({ baseCents: 10000, vatCents: 2100 });
    }
  });
});

describe('closing a quarter names the later drafts whose VAT belongs in it (B240)', () => {
  const NONE = { count: 0, items: [], advice: null };
  const lateDrafts = async (t: Tenant, year = 2025) => (await getPeriodStatus(t.ctx, { year })).quarters.map((q) => q.lateDraftSalesInvoices);

  it('until the draft is final; its VAT is then in the return', async () => {
    const T = await tenant('Laat concept');
    const d = await draft(T.ctx, T.customer, { invoiceDate: '2025-04-10', deliveryDate: '2025-02-20' });
    // Dated later and in time, without a delivery date, and dated in the quarter itself.
    await draft(T.ctx, T.customer, { invoiceDate: '2025-04-10', deliveryDate: '2025-03-31' });
    await draft(T.ctx, T.customer, { invoiceDate: '2025-04-10' });
    await draft(T.ctx, T.customer, { invoiceDate: '2025-03-20', deliveryDate: '2025-01-10' });
    const item = { id: d.id, contactName: 'Klant BV', invoiceDate: '2025-04-10', deliveryDate: '2025-02-20', latestInvoiceDate: '2025-03-15', vatDate: '2025-03-15', totalCents: 12100 };
    expect(await lateDrafts(T)).toEqual([{ count: 1, items: [item], advice: expect.stringMatching(/^Maak dit concept definitief voordat je dit kwartaal afsluit\..*een correctie op dit kwartaal.*EUR 1\.000.*suppletie/) }, NONE, NONE, NONE]);
    expect(await getVatQuarter(T.ctx, { year: 2025, quarter: 1 })).toMatchObject({ canClose: true, blockers: { draftSalesInvoices: 1 } });

    expect(await finalizeSalesInvoice(T.ctx, { id: d.id })).toMatchObject({ vatDate: '2025-03-15' });
    expect(await lateDrafts(T)).toEqual([NONE, NONE, NONE, NONE]);
    expect(await closeVatQuarter(T.ctx, { year: 2025, quarter: 1 })).toMatchObject({ payableCents: 2100 });
    expect(await rubric1a(T, 1)).toEqual({ baseCents: 10000, vatCents: 2100 });
    expect(await rubric1a(T, 2)).toEqual({ baseCents: 0, vatCents: 0 });
  });

  it('does not stop closing; a closed quarter names nothing, and the draft says that it becomes a correction', async () => {
    const T = await tenant('Laat concept, toch afgesloten');
    const d = await draft(T.ctx, T.customer, { invoiceDate: '2025-04-10', deliveryDate: '2025-02-20' });
    expect((await lateDrafts(T))[0]).toMatchObject({ count: 1 });
    expect(await closeVatQuarter(T.ctx, { year: 2025, quarter: 1 })).toMatchObject({ closed: true, payableCents: 0 });
    expect(await lateDrafts(T)).toEqual([NONE, NONE, NONE, NONE]);
    expect(await getSalesInvoice(T.ctx, d.id)).toMatchObject({ correctsQuarter: { year: 2025, quarter: 1 }, notices: [expect.stringContaining('een correctie op die aangifte')] });
  });

  it('EU services in the quarter of the delivery date, also when the invoice is in time: afterwards they are a correction (B253)', async () => {
    const T = await tenant('Laat concept EU');
    const d = await draft(T.ctx, (await germanCustomer(T.ctx)).id, { code: 'VEUD', invoiceDate: '2025-04-10', deliveryDate: '2025-03-31' });
    expect((await lateDrafts(T))[0]).toMatchObject({ count: 1, items: [{ id: d.id, vatDate: '2025-03-31', latestInvoiceDate: '2025-04-15' }], advice: expect.stringContaining('een correctie op dit kwartaal') });
    await closeVatQuarter(T.ctx, { year: 2025, quarter: 1 });
    expect((await lateDrafts(T))[0]).toEqual(NONE);
    await expect(finalizeSalesInvoice(T.ctx, { id: d.id })).rejects.toMatchObject({ code: 'validation', details: { vatCorrection: { year: 2025, quarter: 1 } } });
    expect(await finalizeSalesInvoice(T.ctx, { id: d.id, vatCorrection: true })).toMatchObject({ vatDate: '2025-04-10', correctsQuarter: { year: 2025, quarter: 1 }, lateInvoice: null });
  });

  it('over the turn of the year, the first 20 with the full count, and only of this administration', async () => {
    const T = await tenant('Veel late concepten');
    const other = await tenant('Laat concept van een ander');
    await draft(other.ctx, other.customer, { invoiceDate: '2026-01-20', deliveryDate: '2025-11-12' });
    const made: SalesInvoice[] = [];
    for (let i = 0; i < 21; i++) made.push(await draft(T.ctx, T.customer, { invoiceDate: `2026-01-${i < 20 ? 20 : 21}`, deliveryDate: '2025-11-12' }));
    const [, , , q4] = await lateDrafts(T);
    expect(q4).toMatchObject({ count: 21, advice: expect.stringMatching(/^Maak deze concepten definitief/) });
    expect(q4!.items.map((i) => i.id).sort()).toEqual(made.slice(0, 20).map((i) => i.id).sort());
    await deleteSalesInvoiceDraft(T.ctx, { id: made[0]!.id });
    expect((await lateDrafts(T))[3]!.count).toBe(20);
    expect((await lateDrafts(other))[3]!.count).toBe(1);
  });
});
