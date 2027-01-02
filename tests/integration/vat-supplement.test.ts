import '../helpers/storage';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { today } from '../../src/core/today';
import { shiftDate } from '../../src/core/vat-closing';
import { supplementDueDate } from '../../src/core/vat-correction';
import { ownerDb } from '../../src/db/admin';
import { updateAdministration } from '../../src/services/administration';
import { closeVatQuarter, getVatQuarter, listVatReturns, setVatReturnFiledOn } from '../../src/services/closing';
import { getJournalEntry } from '../../src/services/journal';
import { createManualEntryDraft, getManualEntry, postManualEntry, reverseManualEntry } from '../../src/services/manual-entries';
import { type ReopenTarget, reopenPeriod } from '../../src/services/reopen';
import { mapDbError } from '../../src/services/run';
import { dueDateOf } from '../../src/services/vat-corrections';
import { closeVatSupplement } from '../../src/services/vat-supplement';
import { accountId, asOwner, createTenant, ownerUrl, vatCodeId } from '../helpers/db';
import { euCustomerId } from '../helpers/sales';
import { declaredIn } from '../helpers/vat-corrections';

// docs/voorstel-suppletie.md, points 4, 5 and 7: the supplement over a closed quarter through the services: what it
// shows, closing it, its filing date and reopening it (B252, B253, B255).

type Tenant = Awaited<ReturnType<typeof createTenant>>;
type Line = [account: string, amountCents: number, vatCode?: string];
type Quarter = { year: number; quarter: number };

const Q = (quarter: number, year = 2026): Quarter => ({ year, quarter });
const [Q1, Q2, Q3] = [Q(1), Q(2), Q(3)];

const due = (vat: number, base = Math.round(vat / 0.21)): Line[] => [['0510', base + vat], ['8000', -base, 'V21'], ['1500', -vat, 'V21']];
const input = (vat: number): Line[] => [['1400', vat, 'I21'], ['4200', -vat]];
const euService = (base: number): Line[] => [['0510', base], ['8000', -base, 'VEUD']];
const zeroRated = (base: number): Line[] => [['0510', base], ['8000', -base, 'V0']];

async function memo(t: Tenant, date: string, lines: Line[], correctsQuarter?: Quarter) {
  const draft = await createManualEntryDraft(t.ctx, {
    date,
    description: 'Correctie',
    correctsQuarter,
    lines: await Promise.all(lines.map(async ([account, amountCents, code]) => ({ ledgerAccountId: await accountId(t.administrationId, account), amountCents, ...(code ? { vatCodeId: await vatCodeId(t.administrationId, code) } : {}), ...(code === 'VEUD' ? { contactId: await euCustomerId(t.ctx) } : {}) }))),
  });
  return postManualEntry(t.ctx, { id: draft.id });
}

/** The app takes its own date from this clock; the database keeps the real one. */
const setClock = (day: string) => vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T11:00:00Z`) });
afterEach(() => void vi.useRealTimers());

/** Books with these lines in the first quarter, and the first two quarters closed; the return of the first is filed. */
async function books(name: string, firstQuarter: Line[] = [], filed = true): Promise<Tenant> {
  const t = await createTenant(name);
  await updateAdministration(t.ctx, { bookkeepingStartDate: '2026-01-01' });
  if (firstQuarter.length > 0) await memo(t, '2026-02-10', firstQuarter);
  await closeVatQuarter(t.ctx, { ...Q1, filedOn: filed ? '2026-04-20' : null });
  await closeVatQuarter(t.ctx, Q2);
  return t;
}
/** The return of the example: 1a EUR 10,000 with EUR 2,100, 5b EUR 500, EUR 1,600 to pay. */
const EXAMPLE = [...due(210000, 1000000), ...input(50000)];
const example = async (name: string) => {
  const t = await books(name, EXAMPLE);
  await memo(t, '2026-09-10', due(105000, 500000), Q1);
  return t;
};

const quarter = (t: Tenant, q: Quarter) => getVatQuarter(t.ctx, q);
const supplement = (t: Tenant, q: Quarter = Q1) => closeVatSupplement(t.ctx, q);
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: { code: string; message: string }) => e);
async function entry(t: Tenant, id: string | null) {
  const { date, vatDate, description, lines } = await getJournalEntry(t.ctx, id!);
  const { rows } = await asOwner<{ id: string; code: string }>('select id, code from ledger_accounts where administration_id = $1', [t.administrationId]);
  return { date, vatDate, description, lines: lines.map((l) => [rows.find((a) => a.id === l.ledgerAccountId)!.code, l.amountCents] as const) };
}
/** The balance of the VAT accounts, Btw-afdracht and the rounding differences, without those that are 0. */
async function balances(t: Tenant): Promise<Record<string, number>> {
  const { rows } = await asOwner<{ code: string; cents: string }>(
    `select a.code, sum(l.amount_cents)::text as cents from journal_lines l join ledger_accounts a on a.administration_id = l.administration_id and a.id = l.ledger_account_id
      where l.administration_id = $1 and a.system_role in ('vat_payable', 'vat_receivable', 'vat_settlement', 'vat_rounding') group by 1 having sum(l.amount_cents) <> 0`,
    [t.administrationId],
  );
  return Object.fromEntries(rows.map((r) => [r.code, Number(r.cents)]));
}

async function reopen(t: Tenant, target: ReopenTarget, opts: { confirm?: boolean; notFiled?: boolean } = {}) {
  const { db, close } = ownerDb(ownerUrl());
  try {
    return await reopenPeriod(db, { administrationId: t.administrationId, email: `${t.userId}@example.test`, reason: 'Vergissing', target, notFiled: opts.notFiled ?? true }, { confirm: opts.confirm ?? true });
  } finally {
    await close();
  }
}
const theSupplement = (q: Quarter = Q1): ReopenTarget => ({ kind: 'supplement', ...q });
const theQuarter = (q: Quarter): ReopenTarget => ({ kind: 'quarter', ...q });

describe('a forgotten invoice of EUR 5,000 (the example of the design)', () => {
  it('shows every rubric as it should have been, the earlier return and the difference', async () => {
    const t = await example('Suppletie voorbeeld');
    const first = await quarter(t, Q1);
    expect(first).toMatchObject({ payableCents: 160000, supplements: [], rubric3b: null, openCorrections: { verdict: 'supplement' } });
    const s = first.supplement!;
    const { rubrics, due5a, input5b, total } = s.vatReturn;
    expect(rubrics['1a']).toEqual({ exact: { baseCents: 1500000, vatCents: 315000 }, rounded: { baseCents: 1500000, vatCents: 315000 } });
    expect([due5a.roundedCents, input5b.roundedCents, total.roundedCents]).toEqual([315000, 50000, 265000]);
    expect(s).toMatchObject({ priorPayableCents: 160000, payableCents: 105000, roundingCents: 0, dueDate: supplementDueDate(today()), interestFreeThrough: '2027-03-31', rubric3bChanges: false, filedBefore: null, blockedBy: null });
    expect(first.openCorrections!.supplementDueDate).toBe(s.dueDate);
    // Only the quarter it is about shows it.
    for (const q of [Q2, Q3]) expect(await quarter(t, q)).toMatchObject({ supplement: null, supplements: [], rubric3b: null });
  });

  it('closing stores it, books the difference today and links the correction', async () => {
    const t = await example('Suppletie afsluiten');
    const { blockedBy: _, ...shown } = (await quarter(t, Q1)).supplement!;
    const s = await closeVatSupplement(t.ctx, { ...Q1, idempotencyKey: 'een' });
    expect(s).toMatchObject({ ...shown, supplementNo: 1, periodStart: '2026-01-01', periodEnd: '2026-03-31', filedOn: null, corrections: { ...Q1, netVatCents: 105000, entries: [{ sourceType: 'manual' }] } });
    expect(await closeVatSupplement(t.ctx, { ...Q1, idempotencyKey: 'een' })).toEqual(s);
    expect(await entry(t, s.journalEntryId)).toEqual({ date: today(), vatDate: '2026-03-31', description: 'Btw-suppletie Q1 2026', lines: [['1500', 105000], ['1550', -105000]] });
    expect(await balances(t)).toEqual({ '1550': -265000 });
    expect(Object.values(await declaredIn(t))).toEqual([s.vatReturnId]);

    // The return itself stays what it was, and the next one does not see the correction.
    const first = await quarter(t, Q1);
    expect(first).toMatchObject({ payableCents: 160000, openCorrections: null, supplement: null, supplements: [s] });
    expect(first.vatReturn!.rubrics['1a']!.exact.vatCents).toBe(210000);
    expect((await listVatReturns(t.ctx)).items.map((q) => [q.quarter, q.supplements.length])).toEqual([[2, 0], [1, 1]]);
    expect(await quarter(t, Q3)).toMatchObject({ payableCents: 0, waitingCorrections: [] });
    expect(await closeVatQuarter(t.ctx, Q3)).toMatchObject({ payableCents: 0, includedCorrections: [] });
    const { rows } = await asOwner<{ summary: unknown }>(`select summary from audit_log where administration_id = $1 and action = 'vat_supplement.close'`, [t.administrationId]);
    expect(rows).toEqual([{ summary: expect.objectContaining({ period: '2026-Q1', supplementNo: 1, priorPayableCents: 160000, payableCents: 105000, corrections: 1 }) }]);
  });
});

describe('the figures of a supplement (B252)', () => {
  it('a second one builds on the first once that is filed, and says that a change of it goes by objection', async () => {
    const t = await example('Tweede suppletie');
    const first = await supplement(t);
    await memo(t, '2026-09-12', due(120000), Q1);
    // The figures show, but the first must have been filed.
    const blockedBy = { kind: 'supplement', supplementNo: 1, vatReturnId: first.vatReturnId };
    expect((await quarter(t, Q1)).supplement).toMatchObject({ priorPayableCents: 265000, payableCents: 120000, filedBefore: null, blockedBy });
    expect(await refusal(supplement(t))).toMatchObject({ code: 'validation', message: expect.stringMatching(/^Vul eerst de indieningsdatum van suppletie 1 over Q1 2026 in\..*reopen --supplement 2026-Q1/), details: { blockedBy } });
    await setVatReturnFiledOn(t.ctx, { vatReturnId: first.vatReturnId, filedOn: '2026-10-20' });
    const filedBefore = { supplementNo: 1, filedOn: '2026-10-20', byObjection: true };
    expect((await quarter(t, Q1)).supplement).toMatchObject({ filedBefore, blockedBy: null });
    const second = await supplement(t);
    expect(second).toMatchObject({ supplementNo: 2, priorPayableCents: 265000, payableCents: 120000, filedBefore, vatReturn: { total: { roundedCents: 385000 } } });
    expect((await quarter(t, Q1)).supplements.map((s) => [s.supplementNo, s.payableCents, s.filedBefore?.supplementNo ?? null])).toEqual([[1, 105000, null], [2, 120000, 1]]);
    expect(await balances(t)).toEqual({ '1550': -385000 });
  });

  it('a correction that went along in a later return stays there and is not in it', async () => {
    const t = await books('Suppletie na kleine', EXAMPLE);
    await memo(t, '2026-08-01', due(60000), Q1);
    await closeVatQuarter(t.ctx, { ...Q3, corrections: [{ ...Q1, include: true }] });
    await memo(t, '2026-10-05', due(110000), Q1);
    expect(await supplement(t)).toMatchObject({ priorPayableCents: 160000, payableCents: 110000, corrections: { netVatCents: 110000 } });
  });

  it('a refund', async () => {
    const t = await books('Suppletie terug', EXAMPLE);
    await memo(t, '2026-09-10', [...due(-105000), ...input(20000)], Q1);
    const s = await supplement(t);
    expect(s).toMatchObject({ payableCents: -125000, roundingCents: 0, vatReturn: { total: { roundedCents: 35000 } } });
    expect((await entry(t, s.journalEntryId)).lines).toEqual([['1500', -105000], ['1400', -20000], ['1550', 125000]]);
    expect(await balances(t)).toEqual({ '1550': -35000 });
  });

  it('is allowed under the limit', async () => {
    const t = await books('Suppletie klein', EXAMPLE);
    await memo(t, '2026-09-10', input(8400), Q1);
    expect(await quarter(t, Q1)).toMatchObject({ openCorrections: { verdict: 'may_join' }, supplement: { payableCents: -8400 } });
    expect(await supplement(t)).toMatchObject({ payableCents: -8400 });
    expect((await quarter(t, Q3)).waitingCorrections).toEqual([]);
  });

  it.each([
    // The return dropped 90 cents; the supplement comes to a whole euro, so that gain falls away.
    ['against the user', due(210090, 1000430), due(105010, 500048), 105100, 90, [['1500', 105010], ['1550', -105100], ['4930', 90]]],
    ['in favour of the user', due(210000, 1000000), due(105090, 500430), 105000, -90, [['1500', 105090], ['1550', -105000], ['4930', -90]]],
  ] as const)('rounding %s, with a balanced entry', async (label, filed, correction, payableCents, roundingCents, lines) => {
    const t = await books(`Suppletie afronding ${label}`, filed as Line[]);
    await memo(t, '2026-09-10', correction as Line[], Q1);
    const s = await supplement(t);
    expect(s).toMatchObject({ payableCents, roundingCents });
    const booked = (await entry(t, s.journalEntryId)).lines;
    expect(booked).toEqual(lines);
    expect(booked.reduce((sum, l) => sum + l[1], 0)).toBe(0);
  });

  it('without VAT to move it has no entry, and a change of it is a new supplement, not an objection', async () => {
    const t = await books('Suppletie zonder bedrag', EXAMPLE);
    await memo(t, '2026-09-10', zeroRated(300000), Q1);
    const s = await supplement(t);
    expect(s).toMatchObject({ payableCents: 0, journalEntryId: null, vatReturn: { rubrics: { '1e': { rounded: { baseCents: 300000 } } } } });
    expect(await reopen(t, theSupplement())).toMatchObject({ reversal: null, accounts: [], settlementEntries: [] });
    const again = await supplement(t);
    await setVatReturnFiledOn(t.ctx, { vatReturnId: again.vatReturnId, filedOn: '2026-10-20' });
    await memo(t, '2026-09-12', zeroRated(-100000), Q1);
    expect((await quarter(t, Q1)).supplement).toMatchObject({ filedBefore: { supplementNo: 2, byObjection: false } });
    expect((await refusal(reopen(t, theSupplement())))!.message).toMatch(/leverde geen bedrag op.*nieuwe suppletie/);
  });

  it('is due within eight weeks, but not after the last day on which the quarter can be corrected', async () => {
    const t = await createTenant('Suppletie laatste jaar');
    const year = Number(today().slice(0, 4)) - 5;
    await closeVatQuarter(t.ctx, Q(1, year));
    await memo(t, `${year}-05-01`, due(150000), Q(1, year));
    const dueDate = [supplementDueDate(today()), `${year + 5}-12-31`].sort()[0];
    expect(await quarter(t, Q(1, year))).toMatchObject({ openCorrections: { supplementDueDate: dueDate }, supplement: { dueDate, interestFreeThrough: `${year + 1}-03-31` } });
  });

  it('counts the eight weeks from the first correction that is open, whatever the order', () => {
    const dueOf = (...bookedOn: string[]) => dueDateOf({ periodEnd: '2026-03-31', entries: bookedOn.map((day) => ({ bookedOn: day })) });
    expect([dueOf('2026-08-03', '2026-09-20'), dueOf('2026-09-20', '2026-08-03'), dueOf('2026-09-20')]).toEqual(['2026-09-28', '2026-09-28', '2026-11-15']);
    // Never after the last day on which the first quarter of 2026 can be corrected.
    expect([dueOf('2031-12-20', '2031-11-04'), dueOf('2031-11-05'), dueOf('2031-11-06', '2031-12-20')]).toEqual(['2031-12-30', '2031-12-31', '2031-12-31']);
  });
});

describe('after the last day on which the quarter can be corrected (B250)', () => {
  const [old, next] = [Q(1, 2020), Q(2, 2020)];
  const passed = {
    correctableThrough: '2025-12-31',
    termPassed: true,
    termNotice: expect.stringMatching(/^De Belastingdienst neemt correcties aan tot en met vijf jaar na het jaar van het kwartaal\. Voor Q1 2020 was dat 31-12-2025, en die dag is voorbij\..*BelastingTelefoon.*Kan het niet meer, boek dan tegen wat hier open staat\.$/),
  };
  const inTime = { correctableThrough: '2025-12-31', termPassed: false, termNotice: null };

  /** A correction on the first quarter of 2020, booked in time, seen after the turn of the year. */
  async function late(name: string, lines: Line[]) {
    setClock('2025-11-05');
    const t = await createTenant(name);
    await closeVatQuarter(t.ctx, { ...old, filedOn: '2020-04-20' });
    const m = await memo(t, '2025-11-01', lines, old);
    expect(await quarter(t, old)).toMatchObject({ openCorrections: inTime, supplement: inTime });
    setClock('2026-01-02');
    return { t, m };
  }

  it('says so with the corrections and the figures, and still closes the supplement', async () => {
    const { t } = await late('Termijn suppletie', due(110000));
    expect(await quarter(t, old)).toMatchObject({ openCorrections: { verdict: 'supplement', ...passed }, supplement: passed });
    expect((await quarter(t, next)).waitingCorrections).toMatchObject([{ ...old, ...passed }]);
    const s = await supplement(t, old);
    expect(s).toMatchObject({ payableCents: 110000, ...passed, termNotice: expect.stringMatching(/Kan het niet meer, laat de suppletie dan heropenen en boek de correcties tegen\.$/) });
    // Once it is filed there is nothing left to ask.
    expect(await setVatReturnFiledOn(t.ctx, { vatReturnId: s.vatReturnId, filedOn: '2026-01-02' })).toMatchObject({ supplements: [{ correctableThrough: '2025-12-31', termPassed: true, termNotice: null }] });
  });

  it('still takes the choice at closing, and a reversal instead', async () => {
    const small = await late('Termijn klein', due(8400));
    expect(await closeVatQuarter(small.t.ctx, { ...next, corrections: [{ ...old, include: true }] })).toMatchObject({ payableCents: 8400 });

    const { t, m } = await late('Termijn tegenboeken', due(8400));
    expect((await getManualEntry(t.ctx, m.id)).reversal).toMatchObject({ correctsQuarter: old, notice: expect.stringMatching(/Samen heffen ze elkaar op\.$/) });
    await reverseManualEntry(t.ctx, { id: m.id, date: '2026-01-02', vatCorrection: true });
    expect(await quarter(t, old)).toMatchObject({ openCorrections: { verdict: 'nothing_to_declare', termPassed: true, termNotice: null }, supplement: null });
  });
});

describe('refusals', () => {
  it('without open corrections, for an open quarter, and with a key that was used for something else', async () => {
    const t = await books('Suppletie niets');
    expect(await refusal(supplement(t))).toMatchObject({ code: 'validation', message: 'Er staan geen correcties op Q1 2026 open, dus er is niets voor een suppletie.' });
    expect(await refusal(supplement(t, Q3))).toMatchObject({ code: 'validation', message: expect.stringMatching(/^Van Q3 2026 is in Daelder geen btw-aangifte afgesloten/) });
    await memo(t, '2026-08-01', due(110000), Q1);
    await supplement(t);
    expect(await refusal(supplement(t))).toMatchObject({ code: 'validation' });
  });

  it('while the return has no filing date: the figures show, with what to do first', async () => {
    const t = await books('Suppletie aangifte niet ingediend', EXAMPLE, false);
    await memo(t, '2026-09-10', due(105000, 500000), Q1);
    const first = await quarter(t, Q1);
    const blockedBy = { kind: 'return', supplementNo: null, vatReturnId: first.vatReturnId };
    expect(first.supplement).toMatchObject({ payableCents: 105000, blockedBy });
    expect(await refusal(supplement(t))).toMatchObject({ code: 'validation', message: expect.stringMatching(/^Vul eerst de indieningsdatum van de aangifte over Q1 2026 in\./), details: { blockedBy } });
    expect(Object.values(await declaredIn(t))).toEqual([null]);
    expect(await setVatReturnFiledOn(t.ctx, { vatReturnId: first.vatReturnId!, filedOn: '2026-04-20' })).toMatchObject({ supplement: { blockedBy: null } });
    expect(await supplement(t)).toMatchObject({ payableCents: 105000 });
  });

  it('corrections that cancel each other out', async () => {
    const t = await books('Suppletie opgeheven');
    await memo(t, '2026-08-01', due(110000), Q1);
    await memo(t, '2026-08-02', due(-110000), Q1);
    expect(await quarter(t, Q1)).toMatchObject({ openCorrections: { verdict: 'nothing_to_declare' }, supplement: null });
    expect((await refusal(supplement(t)))!.message).toMatch(/heffen elkaar op.*tellen als verwerkt zodra je Q3 2026 afsluit/);
  });

  it('the database errors of a supplement have a Dutch text', () => {
    const id = '0b8e9b52-6f36-4c0b-9b5e-0d7a1f0c1a11';
    const text = (message: string) => (mapDbError({ cause: { code: '23514', message } }) as Error).message;
    expect(text(`Supplementary VAT return ${id} needs the return of its quarter`)).toMatch(/geen btw-aangifte afgesloten/);
    expect(text(`Supplementary VAT return ${id} needs corrections, all on its own quarter`)).toMatch(/geen correcties op dit kwartaal open/);
    expect(text(`Supplementary VAT return ${id} must take every open correction on its quarter`)).toMatch(/allemaal, of geen/);
    expect(text(`The closing entry of supplementary VAT return ${id} must be one entry in an open period, with its VAT date on the last day of the quarter`)).toMatch(/datum van vandaag.*afgesloten periode/);
    expect(text('A supplementary VAT return needs the filing date of the return or supplement before it')).toMatch(/^Vul eerst de indieningsdatum in/);
    for (const m of [`The closing entry of supplementary VAT return ${id} may not have a line with a VAT rubric`, `Supplementary VAT return ${id}: 100 was declared before, not 200`, `After the closing of supplementary VAT return ${id} the VAT accounts are not 0 for its corrections`]) expect(text(m)).toMatch(/^De suppletie past niet bij/);
  });
});

describe('rubric 3b (B253)', () => {
  it('only 3b open: no supplement but the letter, and processed at the next closing', async () => {
    const t = await books('Suppletie alleen 3b', euService(400050));
    await memo(t, '2026-08-01', euService(-100000), Q1);
    const amounts = (exactCents: number, roundedCents: number) => ({ exactCents, roundedCents });
    const rubric3b = { filed: amounts(400050, 400000), correct: amounts(300050, 300000) };
    expect(await quarter(t, Q1)).toMatchObject({ supplement: null, rubric3b });
    expect((await refusal(supplement(t)))!.message).toMatch(/veranderen alleen rubriek 3b.*alleen een brief aan het Central Liaison Office.*tellen als verwerkt/);
    await closeVatQuarter(t.ctx, Q3);
    expect(await quarter(t, Q1)).toMatchObject({ openCorrections: null, rubric3b });
  });

  it('3b of the supplement is that of the letter, also with a 3b correction that was processed at a closing', async () => {
    const t = await books('Suppletie met 3b', [...EXAMPLE, ...euService(400000)]);
    await memo(t, '2026-08-01', euService(10000), Q1);
    await closeVatQuarter(t.ctx, Q3);
    await memo(t, '2026-10-05', [...due(105000), ...euService(2000)], Q1);
    const first = await quarter(t, Q1);
    expect(first.rubric3b).toMatchObject({ filed: { exactCents: 400000 }, correct: { exactCents: 412000 } });
    expect(first.supplement).toMatchObject({ payableCents: 105000, rubric3bChanges: true });
    const s = await supplement(t);
    expect(s.rubric3bChanges).toBe(true);
    expect(s.vatReturn.rubrics['3b']!.exact.baseCents).toBe(412000);
    expect((await quarter(t, Q1)).rubric3b).toEqual(first.rubric3b);
    // A next one over VAT only: 3b is what the last supplement said, so no letter is needed again.
    await memo(t, '2026-10-06', due(110000), Q1);
    const { supplement: next } = await quarter(t, Q1);
    expect([next!.vatReturn.rubrics['3b']!.exact.baseCents, next!.rubric3bChanges]).toEqual([412000, false]);
  });
});

describe('the filing date', () => {
  it('is set once, after the quarter, and the return keeps its own', async () => {
    const t = await example('Suppletie datum');
    const { vatReturnId } = await supplement(t);
    expect(await refusal(setVatReturnFiledOn(t.ctx, { vatReturnId, filedOn: '2026-03-31' }))).toMatchObject({ code: 'validation', message: 'De suppletie kan pas na afloop van het kwartaal zijn ingediend.' });
    const filed = await setVatReturnFiledOn(t.ctx, { vatReturnId, filedOn: '2026-10-20' });
    expect(filed).toMatchObject({ ...Q1, payableCents: 160000, filedOn: '2026-04-20', supplements: [{ vatReturnId, filedOn: '2026-10-20' }] });
    expect(filed).toEqual(await quarter(t, Q1));
    expect(await refusal(setVatReturnFiledOn(t.ctx, { vatReturnId, filedOn: '2026-10-21' }))).toMatchObject({ code: 'conflict', message: expect.stringContaining('deze suppletie') });
  });

  it('is not in the future: today is the last day, for a return and a supplement', async () => {
    const t = await example('Suppletie toekomst');
    const [now, tomorrow] = [today(), shiftDate(today(), 1)];
    const future = { code: 'validation', message: 'De indieningsdatum kan niet in de toekomst liggen.' };
    const { vatReturnId } = await supplement(t);
    const second = (await quarter(t, Q2)).vatReturnId!;
    for (const id of [vatReturnId, second]) expect(await refusal(setVatReturnFiledOn(t.ctx, { vatReturnId: id, filedOn: tomorrow }))).toMatchObject(future);
    expect(await refusal(closeVatQuarter(t.ctx, { ...Q3, filedOn: tomorrow }))).toMatchObject(future);
    expect(await setVatReturnFiledOn(t.ctx, { vatReturnId, filedOn: now })).toMatchObject({ supplements: [{ filedOn: now }] });
    expect(await setVatReturnFiledOn(t.ctx, { vatReturnId: second, filedOn: now })).toMatchObject({ filedOn: now });
    expect(await closeVatQuarter(t.ctx, { ...Q3, filedOn: now })).toMatchObject({ filedOn: now });
  });
});

describe('reopening (B255)', () => {
  it('reverses the entry on its own date and opens the corrections again, also after a later quarter was closed', async () => {
    const t = await example('Suppletie heropenen');
    const first = await closeVatSupplement(t.ctx, { ...Q1, idempotencyKey: 'een' });
    await closeVatQuarter(t.ctx, Q3);

    const shown = await reopen(t, theSupplement(), { confirm: false, notFiled: false });
    expect(shown).toMatchObject({ confirmed: false, kind: 'supplement', label: 'Suppletie 1 over Q1 2026', corrections: [{ date: '2026-09-10', description: 'Correctie', netVatCents: 105000 }] });
    expect(shown.notes[0]).toMatch(/deze suppletie niet is ingediend.*--not-filed/);
    expect(shown.accounts.map((a) => [a.code, a.beforeCents, a.afterCents])).toEqual([['1500', 0, -105000], ['1550', -265000, -160000]]);
    expect((await quarter(t, Q1)).supplements).toHaveLength(1);
    expect((await refusal(reopen(t, theSupplement(), { notFiled: false })))!.message).toMatch(/--not-filed/);

    const done = await reopen(t, theSupplement());
    expect(done).toMatchObject({ confirmed: true, reversal: { date: today() } });
    expect(done.notes.join(' ')).toMatch(/staan weer open op Q1 2026/);
    expect(await balances(t)).toEqual({ '1500': -105000, '1550': -160000 });
    expect(await quarter(t, Q1)).toMatchObject({ supplements: [], openCorrections: { netVatCents: 105000 }, supplement: { priorPayableCents: 160000, payableCents: 105000 } });
    const { rows } = await asOwner(`select v.reopen_reason, a.action, a.summary from vat_returns v join audit_log a on a.entity_id::text = v.id::text and a.action = 'vat_supplement.reopen' where v.id = $1`, [first.vatReturnId]);
    expect(rows).toEqual([{ reopen_reason: 'Vergissing', action: 'vat_supplement.reopen', summary: expect.objectContaining({ ...Q1, reason: 'Vergissing' }) }]);
    // The old answer and its filing date do not hold any more.
    expect((await refusal(closeVatSupplement(t.ctx, { ...Q1, idempotencyKey: 'een' })))!.message).toMatch(/nieuwe sleutel/);
    expect(await refusal(setVatReturnFiledOn(t.ctx, { vatReturnId: first.vatReturnId, filedOn: '2026-10-20' }))).toMatchObject({ code: 'not_found' });

    const again = await supplement(t);
    expect(again).toMatchObject({ supplementNo: 2, priorPayableCents: 160000, payableCents: 105000 });
    expect(await balances(t)).toEqual({ '1550': -265000 });
    // The entry, its reversal and the new one are no part of a later quarter.
    expect(await quarter(t, Q(4))).toMatchObject({ payableCents: 0, waitingCorrections: [], blockers: { vatAccountsMismatch: false } });
  });

  it('its entry can lie in a quarter that was closed after it: the reversal goes there too, and that return stays as it is', async () => {
    setClock('2026-08-12');
    const t = await books('Suppletie heropenen in dicht kwartaal', EXAMPLE);
    await memo(t, '2026-08-10', due(105000, 500000), Q1);
    await memo(t, '2026-08-11', due(30000));
    const s = await supplement(t);
    expect(await entry(t, s.journalEntryId)).toMatchObject({ date: '2026-08-12', vatDate: '2026-03-31' });
    setClock('2026-10-15');
    const third = await closeVatQuarter(t.ctx, Q3);
    expect(third).toMatchObject({ payableCents: 30000, includedCorrections: [] });

    expect((await reopen(t, theSupplement())).reversal).toMatchObject({ date: '2026-08-12' });
    expect(await quarter(t, Q3)).toEqual(third);
    expect(await quarter(t, Q1)).toMatchObject({ payableCents: 160000, supplements: [], openCorrections: { netVatCents: 105000, verdict: 'supplement' }, supplement: { priorPayableCents: 160000, payableCents: 105000, blockedBy: null } });
    expect(await balances(t)).toEqual({ '1500': -105000, '1550': -190000 });

    const again = await supplement(t);
    expect(again).toMatchObject({ supplementNo: 2, priorPayableCents: 160000, payableCents: 105000 });
    expect(await entry(t, again.journalEntryId)).toMatchObject({ date: '2026-10-15', vatDate: '2026-03-31' });
    expect(await balances(t)).toEqual({ '1550': -295000 });
    expect(await quarter(t, Q3)).toEqual(third);
    setClock('2027-01-05');
    expect(await closeVatQuarter(t.ctx, Q(4))).toMatchObject({ payableCents: 0, includedCorrections: [] });
  });

  it('refuses a filed one, also when it is the last of two', async () => {
    const t = await example('Suppletie ingediend');
    expect((await refusal(reopen(t, theSupplement())))!.message).toBe('Over Q1 2026 is geen suppletie afgesloten in Daelder.');
    const first = await supplement(t);
    await setVatReturnFiledOn(t.ctx, { vatReturnId: first.vatReturnId, filedOn: '2026-10-10' });
    await memo(t, '2026-09-12', due(120000), Q1);
    const second = await supplement(t);
    expect((await reopen(t, theSupplement(), { confirm: false })).label).toBe('Suppletie 2 over Q1 2026');
    await setVatReturnFiledOn(t.ctx, { vatReturnId: second.vatReturnId, filedOn: '2026-10-20' });
    expect((await refusal(reopen(t, theSupplement())))!.message).toMatch(/^Suppletie 2 over Q1 2026 is ingediend op 20-10-2026 en blijft staan\. Een wijziging gaat met een bezwaar/);
    expect((await quarter(t, Q1)).supplements).toHaveLength(2);
  });

  it('refuses while the year of its entry is closed, and shows a payment since the closing', async () => {
    const t = await example('Suppletie jaar dicht');
    await supplement(t);
    await memo(t, today(), [['1550', 105000], ['0510', -105000]]);
    expect((await reopen(t, theSupplement(), { confirm: false })).settlementEntries).toEqual([expect.objectContaining({ date: today(), amountCents: 105000 })]);
    const year = today().slice(0, 4);
    await asOwner(`insert into period_locks (administration_id, kind, start_date, end_date) values ($1, 'full', $2, $3)`, [t.administrationId, `${year}-01-01`, `${year}-12-31`]);
    expect((await refusal(reopen(t, theSupplement())))!.message).toMatch(new RegExp(`^Heropen eerst boekjaar ${year}`));
  });

  it('a quarter with a supplement stays closed, also after that is reopened: its return was filed', async () => {
    const t = await books('Kwartaal met suppletie');
    await setVatReturnFiledOn(t.ctx, { vatReturnId: (await quarter(t, Q2)).vatReturnId!, filedOn: '2026-07-20' });
    await memo(t, '2026-08-01', due(110000), Q2);
    await supplement(t, Q2);
    const filed = /^De aangifte over Q2 2026 is ingediend op 20-07-2026; dit kwartaal blijft dicht/;
    expect((await refusal(reopen(t, theQuarter(Q2))))!.message).toMatch(filed);
    await reopen(t, theSupplement(Q2));
    expect((await refusal(reopen(t, theQuarter(Q2))))!.message).toMatch(filed);
  });

  it('a quarter with open corrections: they are named, count nowhere, and wait for the new return', async () => {
    const t = await books('Kwartaal met correctie');
    await memo(t, '2026-08-01', due(110000), Q2);
    const shown = await reopen(t, theQuarter(Q2), { confirm: false });
    expect(shown.corrections).toEqual([{ entryNo: expect.any(Number), date: '2026-08-01', description: 'Correctie', netVatCents: 110000 }]);
    expect(shown.notes.join(' ')).toMatch(/Op Q2 2026 staat 1 correctie open\. Zolang het kwartaal open is, telt die in geen enkele aangifte mee\. Na het opnieuw afsluiten staat ze open op de nieuwe aangifte\. Heropenen zet ze dus niet in de aangifte over Q2 2026 zelf\./);
    expect(shown.notes.at(-1)).toMatch(/^Horen ze wel in de aangifte over Q2 2026 zelf, houd dan deze volgorde aan: boek ze in de app tegen terwijl het kwartaal nog is afgesloten, heropen het kwartaal, boek ze opnieuw als gewone boeking met een datum in Q2 2026, en sluit het kwartaal weer af\./);
    await reopen(t, theQuarter(Q2));
    expect(await quarter(t, Q2)).toMatchObject({ closed: false, payableCents: 0, supplement: null, supplements: [], rubric3b: null });
    expect(await closeVatQuarter(t.ctx, Q2)).toMatchObject({ payableCents: 0, openCorrections: { netVatCents: 110000 }, supplement: { priorPayableCents: 0, payableCents: 110000 } });
  });

  it('a filed quarter points to a correction and the supplement in the app', async () => {
    const t = await books('Kwartaal ingediend');
    await setVatReturnFiledOn(t.ctx, { vatReturnId: (await quarter(t, Q2)).vatReturnId!, filedOn: '2026-07-20' });
    expect((await refusal(reopen(t, theQuarter(Q2))))!.message).toMatch(/Boek een correctie op Q2 2026\..*volgende aangifte.*Rapporten, Periodes een suppletie/);
  });
});

it('another administration sees none of it, and cannot set its filing date', async () => {
  const [a, b] = [await example('Suppletie A'), await books('Suppletie B')];
  const s = await supplement(a);
  expect(await quarter(b, Q1)).toMatchObject({ openCorrections: null, supplement: null, supplements: [], rubric3b: null });
  expect(await refusal(supplement(b))).toMatchObject({ code: 'validation' });
  expect(await refusal(setVatReturnFiledOn(b.ctx, { vatReturnId: s.vatReturnId, filedOn: '2026-10-20' }))).toMatchObject({ code: 'not_found' });
  expect(await refusal(reopen(b, theSupplement()))).toMatchObject({ message: expect.stringMatching(/geen suppletie afgesloten/) });
  expect((await quarter(a, Q1)).supplements).toEqual([s]);
});
