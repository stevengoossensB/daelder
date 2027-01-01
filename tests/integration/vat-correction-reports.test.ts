import '../helpers/storage';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { today } from '../../src/core/today';
import { supplementDueDate } from '../../src/core/vat-correction';
import { ownerDb } from '../../src/db/admin';
import { renderYearOverviewHtml } from '../../src/lib/pdf/year-overview-html';
import { updateAdministration } from '../../src/services/administration';
import { closeVatQuarter, getVatQuarter, setVatReturnFiledOn } from '../../src/services/closing';
import { createManualEntryDraft, postManualEntry, reverseManualEntry } from '../../src/services/manual-entries';
import { type ReopenTarget, reopenPeriod } from '../../src/services/reopen';
import { getDashboard, getIcpList, getPeriodStatus, getVatReport, getYearOverview } from '../../src/services/reports';
import { finalizeSalesInvoice } from '../../src/services/sales-invoices';
import { closeVatSupplement } from '../../src/services/vat-supplement';
import { exportAuditfile } from '../helpers/auditfile-round-trip';
import { accountId, createTenant, ownerUrl, vatCodeId } from '../helpers/db';
import { completeSeller, draft, germanCustomer } from '../helpers/sales';

// docs/voorstel-suppletie.md, points 5 and 6: how a correction on a closed VAT quarter counts in every report that shows
// VAT per period (B256), and the lines for the ICP return (B253).

type Tenant = Awaited<ReturnType<typeof createTenant>>;
type Line = [account: string, amountCents: number, vatCode?: string];
type Quarter = { year: number; quarter: number };

const YEAR = 2026;
const [Q1, Q2, Q3, Q4] = [1, 2, 3, 4].map((quarter) => ({ year: YEAR, quarter })) as [Quarter, Quarter, Quarter, Quarter];
const QUARTERS = [Q1, Q2, Q3, Q4];

const due = (vat: number, base = Math.round(vat / 0.21)): Line[] => [['0510', base + vat], ['8000', -base, 'V21'], ['1500', -vat, 'V21']];
const input = (vat: number): Line[] => [['1400', vat, 'I21'], ['4200', -vat]];
const euService = (base: number): Line[] => [['0510', base], ['8000', -base, 'VEUD']];

async function memo(t: Tenant, date: string, lines: Line[], correctsQuarter?: Quarter, description = 'Correctie') {
  const d = await createManualEntryDraft(t.ctx, {
    date,
    description,
    correctsQuarter,
    lines: await Promise.all(lines.map(async ([account, amountCents, code]) => ({ ledgerAccountId: await accountId(t.administrationId, account), amountCents, ...(code ? { vatCodeId: await vatCodeId(t.administrationId, code) } : {}) }))),
  });
  return postManualEntry(t.ctx, { id: d.id });
}

/** The first two quarters closed (or only the first), with EUR 1,600 and 3b EUR 4,000 in the first, which is filed; EUR 300 VAT in the third. */
async function books(name: string, closed: 1 | 2 = 2): Promise<Tenant> {
  const t = await createTenant(name);
  await updateAdministration(t.ctx, { bookkeepingStartDate: `${YEAR}-01-01` });
  await memo(t, '2026-02-10', [...due(210000, 1000000), ...input(50000), ...euService(400000)]);
  await closeVatQuarter(t.ctx, { ...Q1, filedOn: '2026-04-20' });
  if (closed === 2) await closeVatQuarter(t.ctx, Q2);
  await memo(t, '2026-08-20', due(30000));
  return t;
}

const report = (t: Tenant, period: Parameters<typeof getVatReport>[1]) => getVatReport(t.ctx, period);
/** The totals of the four quarters, after checking that each report is the return: the stored one, or what closing now would declare. */
async function totals(t: Tenant): Promise<number[]> {
  const out: number[] = [];
  for (const q of QUARTERS) {
    const [r, { vatReturn }] = [await report(t, q), await getVatQuarter(t.ctx, q)];
    expect(r.rubrics, `Q${q.quarter}`).toEqual(Object.fromEntries(Object.entries(vatReturn!.rubrics).map(([k, v]) => [k, v.exact])));
    expect([r.due5aCents, r.input5bCents, r.totalCents], `Q${q.quarter}`).toEqual([vatReturn!.due5a.exactCents, vatReturn!.input5b.exactCents, vatReturn!.total.exactCents]);
    out.push(r.totalCents);
  }
  // The year is the sum of its quarters, and so is the year overview.
  expect((await report(t, { year: YEAR })).totalCents).toBe(out.reduce((a, b) => a + b, 0));
  expect((await getYearOverview(t.ctx, { year: YEAR })).vatQuarters.map((q) => q.totalCents)).toEqual(out);
  return out;
}
const reopen = async (t: Tenant, target: ReopenTarget) => {
  const { db, close } = ownerDb(ownerUrl());
  try {
    await reopenPeriod(db, { administrationId: t.administrationId, email: `${t.userId}@example.test`, reason: 'Vergissing', target, notFiled: true }, { confirm: true });
  } finally {
    await close();
  }
};
const overviewHtml = async (t: Tenant) => renderYearOverviewHtml({ ...(await getYearOverview(t.ctx, { year: YEAR })), generatedOn: '2026-12-31' });

describe('a small correction that goes along', () => {
  it('waits apart while it is open, and is its own part of the return it went along in', async () => {
    const t = await books('Rapport meegenomen');
    const m = await memo(t, '2026-08-10', input(8400), Q1);
    expect(await totals(t)).toEqual([160000, 0, 30000, 0]);
    const open = await report(t, Q3);
    expect(open.includedCorrections).toEqual([]);
    expect(open.openCorrections).toMatchObject([{ ...Q1, netVatCents: -8400, rubrics: [{ rubric: '5b', vatCents: 8400 }], entries: [{ manualEntryId: m.id }], onQuarter: { count: 1, netVatCents: -8400, verdict: 'may_join', joinsQuarter: Q3 } }]);
    // It is shown at the quarter of its VAT date only.
    for (const q of [Q1, Q2, Q4]) expect((await report(t, q)).openCorrections).toEqual([]);

    await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }] });
    expect(await totals(t)).toEqual([160000, 0, 21600, 0]);
    const closed = await report(t, Q3);
    expect(closed).toMatchObject({ openCorrections: [], includedCorrections: [{ ...Q1, netVatCents: -8400, entries: [{ manualEntryId: m.id }] }] });
    expect(closed.parts).toEqual((await getVatQuarter(t.ctx, Q3)).parts);
    expect([closed.parts['1a']!.quarter.vatCents, closed.parts['5b']]).toEqual([30000, { quarter: { baseCents: 0, vatCents: 0 }, corrections: { baseCents: 0, vatCents: 8400 } }]);
    // A month and the year count it once.
    const month = async (n: string, last: string) => (await report(t, { from: `2026-${n}-01`, to: `2026-${n}-${last}` })).input5bCents;
    expect([await month('02', '28'), await month('07', '31'), await month('08', '31'), await month('09', '30')]).toEqual([50000, 0, 8400, 0]);
    const drill = (await report(t, { ...Q3, drillDown: { rubric: '5b' } })).drillDown!;
    expect(drill).toMatchObject({ totalReportedCents: 8400, items: [{ sourceId: m.id, vatDate: '2026-08-10', countsOn: '2026-08-10', correctsQuarter: Q1 }] });
    expect((await report(t, { ...Q3, drillDown: { rubric: '1a' } })).drillDown!.items.map((l) => l.correctsQuarter)).toEqual([null, null]);
    expect(await overviewHtml(t)).toContain('Waarvan correcties op eerdere kwartalen');
  });

  it('left out at one closing and taken along at the next, it counts on the first day of that quarter', async () => {
    const t = await books('Rapport later meegenomen', 1);
    await memo(t, '2026-05-10', input(8400), Q1);
    await closeVatQuarter(t.ctx, { ...Q2, corrections: [{ ...Q1, include: false }] });
    expect(await totals(t)).toEqual([160000, 0, 30000, 0]);
    // Still at the quarter of its VAT date, which is closed by now; a second one is at the next quarter. The verdict is over both.
    const second = await memo(t, '2026-08-05', due(110000), Q1);
    const onQuarter = { count: 2, netVatCents: 101600, verdict: 'supplement', joinsQuarter: null };
    expect((await report(t, Q2)).openCorrections).toMatchObject([{ netVatCents: -8400, entries: [{ vatDate: '2026-05-10' }], onQuarter }]);
    expect((await report(t, Q3)).openCorrections).toMatchObject([{ netVatCents: 110000, entries: [{ vatDate: '2026-08-05' }], onQuarter }]);
    await reverseManualEntry(t.ctx, { id: second.id, date: '2026-08-06', vatCorrection: true });

    await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }] });
    expect(await totals(t)).toEqual([160000, 0, 21600, 0]);
    expect((await report(t, Q2)).openCorrections).toEqual([]);
    const july = await report(t, { from: '2026-07-01', to: '2026-07-31', drillDown: { rubric: '5b' } });
    expect(july.drillDown!.items).toMatchObject([{ vatDate: '2026-05-10', countsOn: '2026-07-01', reportedCents: 8400 }]);
    expect(july).toMatchObject({ input5bCents: 8400, includedCorrections: [{ ...Q1, netVatCents: -8400 }] });
    expect((await report(t, { from: '2026-05-01', to: '2026-05-31' })).input5bCents).toBe(0);
  });
});

describe('a correction above the limit', () => {
  it('is in no quarter, and after the supplement on a line of its own', async () => {
    const t = await books('Rapport suppletie');
    await memo(t, '2026-08-10', due(105000, 500000), Q1);
    const supplementDue = supplementDueDate(today());
    expect(await totals(t)).toEqual([160000, 0, 30000, 0]);
    expect((await report(t, Q3)).openCorrections).toMatchObject([{ ...Q1, netVatCents: 105000, onQuarter: { verdict: 'supplement', supplementDueDate: supplementDue, message: expect.stringContaining('suppletie nodig: uiterlijk') } }]);
    const before = await getYearOverview(t.ctx, { year: YEAR });
    expect(before).toMatchObject({ supplements: [], openCorrections: [{ ...Q1, netVatCents: 105000 }] });
    expect(await overviewHtml(t)).toMatch(/Correcties die nog niet zijn aangegeven.*Op kwartaal 1 van 2026 \(1 boeking\).*suppletie nodig, uiterlijk.*EUR 1\.050,00 te betalen/s);

    const { vatReturnId } = await closeVatSupplement(t.ctx, Q1);
    expect(await totals(t)).toEqual([160000, 0, 30000, 0]);
    const line = { ...Q1, vatReturnId, supplementNo: 1, payableCents: 105000, filedOn: null };
    expect(await report(t, Q1)).toMatchObject({ openCorrections: [], supplements: [line] });
    expect(await report(t, Q3)).toMatchObject({ openCorrections: [], includedCorrections: [], supplements: [] });
    expect(await overviewHtml(t)).toMatch(/Suppletie 1 over kwartaal 1 van 2026.*nog geen indieningsdatum.*EUR 1\.050,00 te betalen/s);
    await setVatReturnFiledOn(t.ctx, { vatReturnId, filedOn: '2026-10-20' });
    expect(await getYearOverview(t.ctx, { year: YEAR })).toMatchObject({ supplements: [{ ...line, filedOn: '2026-10-20' }], openCorrections: [] });
    const html = await overviewHtml(t);
    expect(html).toContain('ingediend op 20-10-2026');
    expect(html).not.toContain('nog niet zijn aangegeven');
    await closeVatQuarter(t.ctx, Q3);
    expect(await totals(t)).toEqual([160000, 0, 30000, 0]);
    expect((await getYearOverview(t.ctx, { year: YEAR + 1 })).supplements).toEqual([]);
  });
});

describe('rubric 3b and the ICP return (B253)', () => {
  it('a late service: 3b of no quarter changes, and the list of the quarter of booking has the line', async () => {
    const t = await books('Rapport ICP');
    await completeSeller(t.ctx);
    const customer = (await germanCustomer(t.ctx)).id;
    const inv = await draft(t.ctx, customer, { code: 'VEUD', amountCents: 12500, invoiceDate: '2026-08-05', deliveryDate: '2026-01-20' });
    await finalizeSalesInvoice(t.ctx, { id: inv.id, vatCorrection: true });
    const own = await draft(t.ctx, customer, { code: 'VEUD', amountCents: 7000, invoiceDate: '2026-08-06', deliveryDate: '2026-08-06' });
    await finalizeSalesInvoice(t.ctx, { id: own.id });
    const row = { ...Q1, periodStart: '2026-01-01', vatId: 'DE123456789', name: 'Kunde GmbH', servicesCents: 12500 };
    const check = async () => {
      await totals(t);
      const all = await Promise.all(QUARTERS.map((q) => report(t, q)));
      expect(all.map((r) => r.rubrics['3b'].baseCents)).toEqual([400000, 0, 7000, 0]);
      expect(all.map((r) => r.icp.totalCents)).toEqual([400000, 0, 7000, 0]);
      expect(all[2]!.icp).toMatchObject({ items: [{ vatId: 'DE123456789', servicesCents: 7000 }], corrections: [row] });
      expect([0, 1, 3].map((i) => all[i]!.icp.corrections)).toEqual([[], [], []]);
      expect(await getIcpList(t.ctx, Q3)).toEqual(all[2]!.icp);
    };
    await check();
    // It is processed at the closing: still not in 3b, and named with the return.
    await closeVatQuarter(t.ctx, Q3);
    await check();
    expect(await report(t, Q3)).toMatchObject({ openCorrections: [], includedCorrections: [{ ...Q1, rubrics: [{ rubric: '3b', baseCents: 12500 }], netVatCents: 0 }] });
  });

  it('a minus keeps its sign, and a correction with its reversal gives no line', async () => {
    const t = await books('Rapport ICP min');
    const m = await memo(t, '2026-08-01', euService(-15000), Q1);
    const corrections = async () => (await getIcpList(t.ctx, Q3)).corrections.map((c) => [c.quarter, c.servicesCents]);
    expect(await corrections()).toEqual([[1, -15000]]);
    // Without a VAT id of the customer the report asks for it.
    expect((await report(t, Q3)).notices.map((n) => n.code)).toEqual(['icp_missing_vat_id']);
    await reverseManualEntry(t.ctx, { id: m.id, date: '2026-08-02', vatCorrection: true });
    expect(await corrections()).toEqual([]);
    expect(await totals(t)).toEqual([160000, 0, 30000, 0]);
  });
});

describe('open corrections on a quarter that is too long ago (B250)', () => {
  afterEach(() => void vi.useRealTimers());
  const setClock = (day: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T11:00:00Z`) });

  it('every report says that the last day has passed, and what to ask first', async () => {
    setClock('2025-11-05');
    const t = await createTenant('Rapport na de termijn');
    const [old, next] = [{ year: 2020, quarter: 1 }, { year: 2020, quarter: 2 }];
    await closeVatQuarter(t.ctx, old);
    await memo(t, '2020-05-10', due(8400), old);
    const waiting = async () => {
      const inReport = (await report(t, next)).openCorrections.map((c) => c.onQuarter);
      const status = (await getPeriodStatus(t.ctx, { year: 2020 })).quarters[0]!.openCorrections;
      const { vatCorrections } = await getDashboard(t.ctx, { date: '2020-05-20' });
      expect([inReport, vatCorrections]).toEqual([[status], [status]]);
      return status!;
    };
    const html = async () => renderYearOverviewHtml({ ...(await getYearOverview(t.ctx, { year: 2020 })), generatedOn: '2026-01-02' });
    const inTime = await waiting();
    expect(inTime).toMatchObject({ correctableThrough: '2025-12-31', termPassed: false, termNotice: null });
    expect(await html()).not.toContain('BelastingTelefoon');

    setClock('2026-01-02');
    const late = await waiting();
    expect(late).toMatchObject({ correctableThrough: '2025-12-31', termPassed: true, termNotice: expect.stringContaining('Voor Q1 2020 was dat 31-12-2025, en die dag is voorbij.') });
    expect(late.message).toBe(`${inTime.message} ${late.termNotice}`);
    expect(await html()).toContain(`<p class="note">${late.termNotice}</p>`);
  });
});

it('the dashboard counts by the rule, and says per corrected quarter what waits', async () => {
  const t = await books('Dashboard correcties');
  const dashboard = () => getDashboard(t.ctx, { date: '2026-09-15' });
  expect(await dashboard()).toMatchObject({ vat: { quarter: 3, totalCents: 30000 }, vatCorrections: [] });
  // Up to the limit: the choice waits at closing.
  const small = await memo(t, '2026-08-10', input(8400), Q1);
  await memo(t, '2026-08-11', euService(5000), Q2);
  const [first, ...rest] = (await dashboard()).vatCorrections;
  expect(first).toMatchObject({ ...Q1, count: 1, netVatCents: -8400, verdict: 'may_join', joinsQuarter: Q3, message: expect.stringMatching(/^Op Q1 2026 staat 1 correctie open, per saldo EUR 84,00 terug\. Bij het afsluiten van Q3 2026 kies je/) });
  // Only 3b waits for nothing.
  expect(rest).toEqual([]);
  // Above it: a supplement, with its last day.
  await memo(t, '2026-08-12', due(120000), Q1);
  expect(await dashboard()).toMatchObject({ vat: { totalCents: 30000 }, previousQuarterVat: { totalCents: 0 }, vatCorrections: [{ ...Q1, count: 2, netVatCents: 111600, verdict: 'supplement', supplementDueDate: supplementDueDate(today()), joinsQuarter: null }] });
  // In a supplement: nothing waits, and the amount is still that of the quarter.
  await closeVatSupplement(t.ctx, Q1);
  expect(await dashboard()).toMatchObject({ vat: { totalCents: 30000 }, vatCorrections: [] });
  // Along in the return.
  await reverseManualEntry(t.ctx, { id: small.id, date: '2026-08-15', vatCorrection: true });
  expect(await dashboard()).toMatchObject({ vat: { totalCents: 30000 }, vatCorrections: [{ ...Q1, netVatCents: 8400 }] });
  await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }] });
  expect(await dashboard()).toMatchObject({ vat: { totalCents: 38400, vatLocked: true }, vatCorrections: [] });
});

it('the period status shows what is open on a quarter and its supplements; the history has a reopened supplement', async () => {
  const t = await books('Periodestatus correcties');
  const status = async () => {
    const s = await getPeriodStatus(t.ctx, { year: YEAR });
    return { quarters: s.quarters.map((q) => [q.openCorrections?.netVatCents ?? null, q.supplementCount]), reopenings: s.reopenings };
  };
  await memo(t, '2026-08-10', due(105000), Q1);
  expect(await status()).toEqual({ quarters: [[105000, 0], [null, 0], [null, 0], [null, 0]], reopenings: [] });
  expect((await getPeriodStatus(t.ctx, { year: YEAR })).quarters[0]!.openCorrections).toMatchObject({ ...Q1, count: 1, verdict: 'supplement', supplementDueDate: supplementDueDate(today()) });
  await closeVatSupplement(t.ctx, Q1);
  expect((await status()).quarters[0]).toEqual([null, 1]);
  await reopen(t, { kind: 'supplement', ...Q1 });
  const reopened = { kind: 'supplement', quarter: 1, supplementNo: 1, reason: 'Vergissing', reopenedBy: 'Periodestatus correcties' };
  expect(await status()).toEqual({ quarters: [[105000, 0], [null, 0], [null, 0], [null, 0]], reopenings: [expect.objectContaining(reopened)] });
  expect(await report(t, Q1)).toMatchObject({ totalCents: 160000, supplements: [] });
  // A second one keeps the history; a reopened quarter is in it as before.
  await closeVatSupplement(t.ctx, Q1);
  await reopen(t, { kind: 'quarter', ...Q2 });
  expect(await status()).toEqual({ quarters: [[null, 1], [null, 0], [null, 0], [null, 0]], reopenings: [expect.objectContaining(reopened), expect.objectContaining({ kind: 'quarter', quarter: 2, supplementNo: null })] });
});

it('corrections on a quarter that is reopened count nowhere until it is closed again', async () => {
  const t = await books('Rapport heropend kwartaal');
  await memo(t, '2026-08-10', input(8400), Q2);
  await reopen(t, { kind: 'quarter', ...Q2 });
  expect(await totals(t)).toEqual([160000, 0, 30000, 0]);
  expect((await report(t, Q3)).openCorrections).toEqual([]);
  await closeVatQuarter(t.ctx, Q2);
  expect((await report(t, Q3)).openCorrections).toMatchObject([{ ...Q2, netVatCents: -8400 }]);
});

it('the auditfile has every correction on its booking date, whatever happened to it', async () => {
  const t = await books('Auditfile correcties');
  await completeSeller(t.ctx);
  await memo(t, '2026-03-05', input(8400), Q1, 'Kleine correctie');
  await memo(t, '2026-08-11', due(-8000), Q2, 'Open correctie');
  /** The date of a transaction, and the lines with their VAT. */
  const transactions = async () => {
    const { xml } = await exportAuditfile(t.ctx, YEAR);
    return ['Kleine correctie', 'Open correctie'].map((description) => {
      const found = xml.match(/<transaction>.*?<\/transaction>/gs)!.filter((x) => x.includes(description));
      expect(found).toHaveLength(1);
      return found[0]!;
    });
  };
  const before = await transactions();
  expect(before.map((x) => /<trDt>(.*?)<\/trDt>/.exec(x)?.[1])).toEqual(['2026-03-05', '2026-08-11']);
  await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }, { ...Q2, include: false }] });
  expect(await transactions()).toEqual(before);
});

it('another administration sees none of it', async () => {
  const [a, b] = [await books('Rapport A'), await books('Rapport B')];
  await memo(a, '2026-08-10', [...due(105000), ...euService(9000)], Q1);
  await memo(a, '2026-08-11', input(8400), Q2);
  const none = async () => {
    expect(await totals(b)).toEqual([160000, 0, 30000, 0]);
    for (const q of [...QUARTERS, { year: YEAR }]) expect(await report(b, q)).toMatchObject({ includedCorrections: [], openCorrections: [], supplements: [], icp: { corrections: [] } });
    expect(await getDashboard(b.ctx, { date: '2026-09-15' })).toMatchObject({ vatCorrections: [] });
    const s = await getPeriodStatus(b.ctx, { year: YEAR });
    expect([s.reopenings, s.quarters.map((q) => [q.openCorrections, q.supplementCount])]).toEqual([[], Array(4).fill([null, 0])]);
    expect(await getYearOverview(b.ctx, { year: YEAR })).toMatchObject({ supplements: [], openCorrections: [] });
  };
  await none();
  await closeVatSupplement(a.ctx, Q1);
  await closeVatQuarter(a.ctx, { ...Q3, corrections: [{ ...Q2, include: true }] });
  await reopen(a, { kind: 'supplement', ...Q1 });
  await none();
  expect(await report(a, Q3)).toMatchObject({ totalCents: 21600, includedCorrections: [{ ...Q2 }], openCorrections: [{ ...Q1 }] });
});
