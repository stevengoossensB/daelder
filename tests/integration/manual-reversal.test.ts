import { describe, expect, it } from 'vitest';
import { today } from '../../src/core/today';
import { closeFiscalYear, closeVatQuarter, getVatQuarter } from '../../src/services/closing';
import { getJournalEntry, postJournalEntry, reverseJournalEntry } from '../../src/services/journal';
import { type ManualEntry, createManualEntryDraft, getManualEntry, listManualEntries, postManualEntry, reverseManualEntry } from '../../src/services/manual-entries';
import { getVatReport } from '../../src/services/reports';
import { accountId, createTenant, vatCodeId } from '../helpers/db';

// PLAN.md fase 29, punt 1 (B242): the reversal of a memoriaal entry takes its VAT out of the quarter it is in.

type Tenant = Awaited<ReturnType<typeof createTenant>>;
type Line = [account: string, amountCents: number, vatCode?: string];

/** Revenue of EUR 100 with 21% VAT, and one of EUR 5.000 for the limit of EUR 1.000. */
const REVENUE: Line[] = [['0510', 12100], ['8000', -10000, 'V21'], ['1500', -2100, 'V21']];
const LARGE: Line[] = [['0510', 605000], ['8000', -500000, 'V21'], ['1500', -105000, 'V21']];
const TRANSFER: Line[] = [['1400', 300], ['1550', -300]];

const linesOf = (t: Tenant, lines: Line[]) =>
  Promise.all(lines.map(async ([account, amountCents, vat]) => ({ ledgerAccountId: await accountId(t.administrationId, account), amountCents, ...(vat ? { vatCodeId: await vatCodeId(t.administrationId, vat) } : {}) })));
async function post(t: Tenant, date: string, lines: Line[]): Promise<ManualEntry> {
  const d = await createManualEntryDraft(t.ctx, { date, description: 'Correctie', lines: await linesOf(t, lines) });
  expect(d.reversal).toBeNull();
  return postManualEntry(t.ctx, { id: d.id });
}
const rubric1a = async (t: Tenant, quarter: number) => (await getVatReport(t.ctx, { year: 2026, quarter })).rubrics['1a'];
const reversalDates = async (t: Tenant, m: ManualEntry) => {
  const { date, vatDate } = await getJournalEntry(t.ctx, m.reversalEntryId!);
  return { date, vatDate };
};
const codes = (m: ManualEntry) => m.warnings.map((w) => w.code);
const Q1 = { year: 2026, quarter: 1 };
const NOTHING = { baseCents: 0, vatCents: 0 };

describe('reversing a memoriaal entry with VAT (B242)', () => {
  it('of 20 March on 5 April with the first quarter open: the VAT goes out of the first quarter', async () => {
    const t = await createTenant('Memoriaal open kwartaal');
    const m = await post(t, '2026-03-20', LARGE);
    expect(m.reversal).toEqual({ date: '2026-03-20', vatDate: '2026-03-20', correctsQuarter: null, notice: null });
    expect(codes(m)).toEqual(['suppletion']);
    expect(await rubric1a(t, 1)).toEqual({ baseCents: 500000, vatCents: 105000 });
    const reversed = await reverseManualEntry(t.ctx, { id: m.id, date: '2026-04-05' });
    expect(await reversalDates(t, reversed)).toEqual({ date: '2026-04-05', vatDate: '2026-03-20' });
    expect([await rubric1a(t, 1), await rubric1a(t, 2)]).toEqual([NOTHING, NOTHING]);
    // Nothing is left of it in either return, so there is nothing to warn about.
    expect(reversed.reversal).toBeNull();
    expect(reversed.reversalCorrectsQuarter).toBeNull();
    expect(codes(reversed)).toEqual([]);
    expect(codes(await getManualEntry(t.ctx, m.id))).toEqual([]);
  });

  it('with the return of the first quarter closed it is a correction on it, said before and asked for (B254)', async () => {
    const t = await createTenant('Memoriaal gesloten kwartaal');
    const m = await post(t, '2026-03-20', LARGE);
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1, filedOn: '2026-04-20' });
    const { reversal } = await getManualEntry(t.ctx, m.id);
    expect(reversal).toEqual({ date: today(), vatDate: '2026-06-30', correctsQuarter: Q1, notice: expect.stringMatching(/^De btw van deze boeking zit in de afgesloten aangifte over het eerste kwartaal van 2026\. De tegenboeking wordt een correctie op die aangifte\./) });
    expect((await listManualEntries(t.ctx)).items.find((x) => x.id === m.id)!.reversal).toEqual(reversal);
    await expect(reverseManualEntry(t.ctx, { id: m.id, date: '2026-04-21' })).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining('Deze tegenboeking wordt een correctie'), details: { vatCorrection: Q1 } });
    const reversed = await reverseManualEntry(t.ctx, { id: m.id, date: '2026-04-21', vatCorrection: true });
    expect(await reversalDates(t, reversed)).toEqual({ date: '2026-04-21', vatDate: '2026-04-21' });
    // The entry itself was an ordinary one; only its reversal corrects the return.
    expect(await getManualEntry(t.ctx, m.id)).toMatchObject({ correctsQuarter: null, reversalCorrectsQuarter: Q1 });
    // Closing keeps it out of the next return by itself, so there is no warning that asks to do that.
    expect(reversed.warnings).toEqual([]);
    expect((await getVatQuarter(t.ctx, Q1)).openCorrections).toMatchObject({ netVatCents: -105000, verdict: 'supplement' });
    expect((await getVatQuarter(t.ctx, { year: 2026, quarter: 2 })).payableCents).toBe(0);
  });

  it('up to EUR 1.000 of VAT it may go along in the next return', async () => {
    const t = await createTenant('Memoriaal klein bedrag');
    const m = await post(t, '2026-03-20', REVENUE);
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1 });
    const reversed = await reverseManualEntry(t.ctx, { id: m.id, date: '2026-04-21', vatCorrection: true });
    expect(codes(reversed)).toEqual([]);
    expect((await getVatQuarter(t.ctx, Q1)).openCorrections).toMatchObject({ netVatCents: -2100, verdict: 'may_join', joinsQuarter: { year: 2026, quarter: 2 } });
  });

  it('over the turn of the year: the entry in the new year, the VAT in the old quarter', async () => {
    const t = await createTenant('Memoriaal jaargrens');
    const m = await post(t, '2025-12-20', REVENUE);
    expect(await reversalDates(t, await reverseManualEntry(t.ctx, { id: m.id, date: '2026-01-10' }))).toEqual({ date: '2026-01-10', vatDate: '2025-12-20' });
    expect(await closeVatQuarter(t.ctx, { year: 2025, quarter: 4 })).toMatchObject({ payableCents: 0 });
    expect(await rubric1a(t, 1)).toEqual(NOTHING);
  });

  it('an entry without VAT keeps the date of the reversal, and only a closed year moves the proposal', async () => {
    const t = await createTenant('Memoriaal zonder btw');
    const m = await post(t, '2025-11-10', [['4200', 1500], ['4210', -1500]]);
    const other = await post(t, '2025-11-11', [['4200', 1500], ['4210', -1500]]);
    await closeVatQuarter(t.ctx, { year: 2025, quarter: 4 });
    expect((await getManualEntry(t.ctx, m.id)).reversal).toEqual({ date: '2025-11-10', vatDate: null, correctsQuarter: null, notice: null });
    expect(await reversalDates(t, await reverseManualEntry(t.ctx, { id: m.id, date: '2025-11-12' }))).toEqual({ date: '2025-11-12', vatDate: '2025-11-12' });
    await closeFiscalYear(t.ctx, { year: 2025 });
    expect((await getManualEntry(t.ctx, other.id)).reversal).toEqual({ date: today(), vatDate: null, correctsQuarter: null, notice: null });
  });

  it('a VAT transfer keeps the date of the reversal; a closed quarter does not take it, so today is proposed', async () => {
    const t = await createTenant('Memoriaal overboeking');
    const m = await post(t, '2026-03-20', TRANSFER);
    expect(m.reversal).toEqual({ date: '2026-03-20', vatDate: null, correctsQuarter: null, notice: null });
    await closeVatQuarter(t.ctx, { year: 2026, quarter: 1 });
    const { reversal } = await getManualEntry(t.ctx, m.id);
    expect(reversal).toEqual({ date: today(), vatDate: null, correctsQuarter: null, notice: null });
    await expect(reverseManualEntry(t.ctx, { id: m.id, date: '2026-03-20' })).rejects.toThrow();
    expect(await reversalDates(t, await reverseManualEntry(t.ctx, { id: m.id, date: reversal!.date }))).toEqual({ date: today(), vatDate: today() });
  });

  it('a journal entry without a memoriaal follows the same rule, on its VAT date', async () => {
    const t = await createTenant('Journaalpost tegenboeken');
    const [priv, revenue, vat] = await linesOf(t, REVENUE);
    const e = await postJournalEntry(t.ctx, {
      date: '2026-04-02', vatDate: '2026-03-31', description: 'Omzet',
      lines: [priv!, { ...revenue!, vatRubric: '1a', vatComponent: 'base' }, { ...vat!, vatRubric: '1a', vatComponent: 'vat' }],
    });
    const reversal = await reverseJournalEntry(t.ctx, { entryId: e.id, date: '2026-04-05' });
    expect(await getJournalEntry(t.ctx, reversal.id)).toMatchObject({ date: '2026-04-05', vatDate: '2026-03-31' });
    expect(await rubric1a(t, 1)).toEqual(NOTHING);
  });
});
