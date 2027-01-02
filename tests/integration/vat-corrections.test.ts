import type pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';
import { closeFiscalYear, closeVatQuarter, getVatQuarter, listVatReturns } from '../../src/services/closing';
import { getPeriodStatus } from '../../src/services/reports';
import { appClient, asOwner, createTenant } from '../helpers/db';
import {
  type Books, QUARTERS, type Quarter, type RawLine, type SupplementSpec,
  addCorrection, addEntry, attempt, closeQuarter, closeSupplement, declare, declaredIn, euSale, insertCorrection, keep, purchase, reopenReturn, sale, settle, zeroRated,
} from '../helpers/vat-corrections';

// docs/voorstel-suppletie.md: what the database guards about corrections on a closed VAT quarter and the supplementary
// return (0042_vat_corrections.sql, 0044_supplement_needs_filing.sql, B250-B255). Raw SQL as the app role, or as the owner role for reopening.

type Tenant = Awaited<ReturnType<typeof createTenant>>;

/** 2024 with EUR 1,600 to pay over Q1 and nothing else, closed up to and including `through`; the return of Q1 is filed. */
async function closedBooks(name: string, through: Quarter = 'q2', filed = true): Promise<Tenant> {
  const t = await createTenant(name);
  await keep(t, async (c) => {
    await addEntry(c, t, { date: '2024-02-10', lines: sale(210000, 1000000) });
    await addEntry(c, t, { date: '2024-03-10', lines: purchase(50000, 238095) });
  });
  for (const quarter of [1, 2, 3, 4]) if (`q${quarter}` <= through) await closeVatQuarter(t.ctx, { year: 2024, quarter, filedOn: quarter === 1 && filed ? '2024-04-20' : null });
  return t;
}
const PAID_Q1 = 160000;
const file = (c: pg.Client, id: string, date: string) => c.query('update vat_returns set filed_on = $2 where id = $1', [id, date]);

const onQ1 = (lines: RawLine[], vatDate = '2024-07-01') => ({ lines, on: 'q1' as const, date: '2024-02-12', vatDate });
const supplement = (corrections: string[], payableCents: number, more: Partial<SupplementSpec> = {}): SupplementSpec => ({ over: 'q1', corrections, payableCents, priorCents: PAID_Q1, date: '2024-11-20', ...more });

describe('a correction row', () => {
  let T: Tenant;
  let existing: string;
  beforeAll(async () => {
    T = await closedBooks('Correctierij BV');
    existing = await keep(T, (c) => addEntry(c, T, { date: '2024-07-05', lines: sale(2100) }));
  });
  const booked = (s: Partial<Parameters<typeof addCorrection>[2]> = {}) => attempt(T, (c) => addCorrection(c, T, { ...onQ1(sale(2100)), ...s }));

  it('goes with an entry on its own date in the closed quarter and a VAT date in the first quarter without a return', async () => {
    expect(await booked()).toBe('allowed');
    expect(await booked({ vatDate: '2024-09-30', date: '2024-10-15' })).toBe('allowed');
    expect(await booked({ on: 'q2' })).toBe('allowed');
  });

  it('is made together with its entry, not for one that exists', async () => {
    expect(await attempt(T, (c) => insertCorrection(c, T, existing, QUARTERS.q1[0]))).toMatch(/only be made in the transaction that creates its journal entry/);
  });

  it('starts as open', async () => {
    const { vatReturnId } = await getVatQuarter(T.ctx, { year: 2024, quarter: 1 });
    const message = await attempt(T, async (c) => {
      const entry = await addEntry(c, T, { date: '2024-07-01', lines: sale(2100) });
      await c.query('insert into vat_corrections (administration_id, entry_id, period_start, declared_in_vat_return_id) values ($1, $2, $3, $4)', [T.administrationId, entry, QUARTERS.q1[0], vatReturnId]);
    });
    expect(message).toMatch(/starts as open/);
  });

  it('needs a line with a rubric, and no line on a VAT account without one', async () => {
    expect(await booked({ lines: [['1190', 100], ['8000', -100]] })).toMatch(/needs a line with a VAT rubric/);
    expect(await booked({ lines: [...sale(2100), ['1500', 100], ['1190', -100]] })).toMatch(/no line on a VAT account without one/);
    expect(await booked({ lines: [...sale(2100), ['1400', 100], ['1190', -100]] })).toMatch(/no line on a VAT account without one/);
  });

  it('corrects a quarter with a return of its own', async () => {
    expect(await booked({ on: 'q3' })).toMatch(/none starts on 2024-07-01/);
    const before = await attempt(T, async (c) => insertCorrection(c, T, await addEntry(c, T, { date: '2024-07-01', lines: sale(2100) }), '2023-10-01'));
    expect(before).toMatch(/none starts on 2023-10-01/);
  });

  it('has a VAT date in the first quarter without a return, not in a later one', async () => {
    for (const vatDate of ['2024-10-01', '2025-01-01']) expect(await booked({ vatDate }), vatDate).toMatch(/must lie in the first quarter that is not closed, from 2024-07-01/);
    // The VAT lock itself stays: no correction gets into the closed quarter.
    expect(await booked({ vatDate: '2024-06-30' })).toMatch(/VAT period of 2024-06-30 is closed/);
  });

  it('names the quarter of rubric 3b exactly when it has lines in it (B253)', async () => {
    expect(await booked({ lines: euSale(50000) })).toBe('allowed');
    expect(await booked({ lines: euSale(50000), rubric3b: null })).toMatch(/names the quarter of rubric 3b exactly when/);
    expect(await booked({ rubric3b: QUARTERS.q1[0] })).toMatch(/names the quarter of rubric 3b exactly when/);
    expect(await booked({ lines: euSale(50000), rubric3b: QUARTERS.q2[0] })).toMatch(/belongs to the quarter it corrects/);
  });

  it('of a reversal names the quarter where 3b was, also when that is another one than it corrects (B254)', async () => {
    // Declared in the return of the third quarter, so the reversal corrects that one, and 3b of the first (B254).
    const B = await closedBooks('Andere 3b BV');
    const wrong = await keep(B, (c) => addCorrection(c, B, onQ1(euSale(50000))));
    await keep(B, (c) => closeQuarter(c, B, { over: 'q3', corrections: [wrong], payableCents: 0 }));
    const reversal = (rubric3b: string) => attempt(B, (c) => addCorrection(c, B, { lines: euSale(-50000), on: 'q3', vatDate: '2024-10-02', rubric3b, reverses: wrong }));
    expect(await reversal(QUARTERS.q1[0])).toBe('allowed');
    for (const other of [QUARTERS.q3[0], QUARTERS.q4[0]]) expect(await reversal(other), other).toMatch(/must be a VAT correction on 2024-07-01 with rubric 3b of 2024-01-01/);
  });
});

describe('a quarter that is closed again while an open correction has a later VAT date', () => {
  let T: Tenant;
  let later: string;
  beforeAll(async () => {
    T = await closedBooks('Opnieuw gesloten BV');
    later = await keep(T, (c) => addCorrection(c, T, onQ1(purchase(8400), '2024-08-10')));
    const { vatReturnId } = await getVatQuarter(T.ctx, { year: 2024, quarter: 2 });
    await keep(T, (c) => reopenReturn(c, T, vatReturnId!), 'owner');
  });
  const again = (corrections: string[], payableCents: number) => (c: pg.Client) => closeQuarter(c, T, { over: 'q2', corrections, payableCents });

  it('does not take it along, and closes without it', async () => {
    expect(await attempt(T, again([later], -8400))).toMatch(/cannot take a correction with a VAT date after its period/);
    expect(await attempt(T, again([], 0))).toBe('allowed');
  });

  it('takes the ones up to its last day along, all or none', async () => {
    const early = async (c: pg.Client, vatDate: string) => {
      const id = await addCorrection(c, T, onQ1(purchase(2100), vatDate));
      await settle(c);
      return id;
    };
    expect(await attempt(T, async (c) => again([await early(c, '2024-06-30')], -2100)(c))).toBe('allowed');
    const one = await attempt(T, async (c) => {
      await early(c, '2024-04-01');
      await again([await early(c, '2024-05-01')], -2100)(c);
    });
    expect(one).toMatch(/must take every open correction/);
  });

  it('leaves its reversal with it, which has a VAT date in the reopened quarter', async () => {
    const reversal = async (c: pg.Client) => {
      const id = await addCorrection(c, T, { ...onQ1(purchase(-8400, -10000), '2024-06-30'), reverses: later });
      await settle(c);
      return id;
    };
    expect(await attempt(T, async (c) => again([await reversal(c)], 8400)(c))).toMatch(/cannot take a correction with a VAT date after its period/);
    expect(await attempt(T, async (c) => {
      await reversal(c);
      await again([], 0)(c);
    })).toBe('allowed');
  });
});

describe('where a correction is declared', () => {
  let T: Tenant;
  let correction: string;
  let q3: string;
  beforeAll(async () => {
    T = await closedBooks('Een keer verwerkt BV');
    correction = await keep(T, (c) => addCorrection(c, T, onQ1(purchase(8400))));
    q3 = await keep(T, (c) => closeQuarter(c, T, { over: 'q3', corrections: [correction], payableCents: -8400 }));
  });

  it('is the return that took it along', async () => {
    expect(await declaredIn(T)).toEqual({ [correction]: q3 });
  });

  it('is set once: not in a second return and not in a supplement', async () => {
    expect(await attempt(T, (c) => closeQuarter(c, T, { over: 'q4', corrections: [correction], payableCents: -8400 }))).toMatch(/is declared once/);
    expect(await attempt(T, (c) => closeSupplement(c, T, supplement([correction], -8400)))).toMatch(/is declared once/);
    expect(await attempt(T, (c) => declare(c, T, [correction], q3))).toBe('allowed'); // the same again changes nothing
  });

  it('is only set by the transaction that closes', async () => {
    const message = await attempt(T, async (c) => {
      const other = await addCorrection(c, T, onQ1(sale(2100), '2024-10-01'));
      await declare(c, T, [other], q3);
    });
    expect(message).toMatch(/only be declared in the transaction that closes its VAT return/);
  });

  it('is checked with the return, also when it is set after the checks of the return ran', async () => {
    const message = await attempt(T, async (c) => {
      const id = await closeQuarter(c, T, { over: 'q4', corrections: [], payableCents: 0 });
      await settle(c);
      const late = await addCorrection(c, T, onQ1(sale(2100), '2025-01-01'));
      await declare(c, T, [late], id);
    });
    expect(message).toMatch(/cannot take a correction with a VAT date after its period/);
  });

  it('is only cleared by reopening, and nothing else about a correction changes, for the owner role either', async () => {
    expect(await attempt(T, (c) => declare(c, T, [correction], null))).toMatch(/Only the owner role/);
    expect(await attempt(T, (c) => declare(c, T, [correction], null), 'owner')).toMatch(/only becomes open again by reopening/);
    const changes = [`period_start = '2024-04-01'`, `rubric_3b_period_start = '2024-01-01'`, 'created_xact = 1', 'entry_id = uuidv7()'];
    for (const role of ['app', 'owner'] as const) {
      for (const set of changes) expect(await attempt(T, (c) => c.query(`update vat_corrections set ${set}`), role), `${role}: ${set}`).toMatch(/A VAT correction cannot be changed/);
    }
    expect(await attempt(T, (c) => c.query('delete from vat_corrections'))).toMatch(/permission denied/);
    expect(await attempt(T, (c) => c.query('delete from vat_corrections where administration_id = $1', [T.administrationId]), 'owner')).toMatch(/rows are immutable/);
  });
});

describe('a return that takes corrections along (B251)', () => {
  let T: Tenant;
  beforeAll(async () => {
    T = await closedBooks('Meenemen BV');
  });

  /** Books the corrections on Q1 and closes Q3 with those that `take` picks. */
  const close = (corrections: RawLine[][], payableCents: number, take: (ids: string[]) => string[] = (ids) => ids) =>
    attempt(T, async (c) => {
      const ids: string[] = [];
      for (const lines of corrections) ids.push(await addCorrection(c, T, onQ1(lines)));
      await settle(c);
      await closeQuarter(c, T, { over: 'q3', corrections: take(ids), payableCents });
    });

  it('exactly EUR 1,000 may go along, to pay or to get back, and one cent more may not', async () => {
    expect(await close([sale(100000)], 100000)).toBe('allowed');
    expect(await close([purchase(100000)], -100000)).toBe('allowed');
    expect(await close([sale(100001)], 100000)).toMatch(/more than 100000 cents net on one quarter/);
    expect(await close([purchase(100001)], -100100)).toMatch(/more than 100000 cents net on one quarter/);
  });

  it('counts net: EUR 1,500 more due and EUR 800 more input VAT is EUR 700', async () => {
    expect(await close([sale(150000), purchase(80000)], 70000)).toBe('allowed');
  });

  it('counts VAT in a rubric on any account, as the app does', async () => {
    // EUR 5,000 VAT in rubric 1a next to the VAT accounts.
    const beside = (vatCents: number): RawLine[] => [['1190', 10000 + vatCents], ['8000', -10000, 'V21', '1a', 'base'], ['8000', -vatCents, 'V21', '1a', 'vat']];
    expect(await close([beside(500000)], 0)).toMatch(/more than 100000 cents net on one quarter/);
    expect(await close([beside(-100001)], 0)).toMatch(/more than 100000 cents net on one quarter/);
    expect(await close([beside(100000)], 0)).toBe('allowed');
    // Reverse charge is due and input VAT at once: net nothing, whatever the amount.
    expect(await close([[['4200', 900000], ['1190', -900000], ['1500', -189000, 'IVERL', '2a', 'vat'], ['1400', 189000, 'IVERL', '5b', 'vat']]], 0)).toBe('allowed');
  });

  it('two corrections of EUR 900 on the same quarter do not go along one at a time, and not together', async () => {
    expect(await close([sale(90000), sale(90000)], 90000, ([first]) => [first!])).toMatch(/every open correction on a quarter, or none/);
    expect(await close([sale(90000), sale(90000)], 180000)).toMatch(/more than 100000 cents net on one quarter/);
    expect(await close([sale(90000), sale(90000)], 0, () => [])).toBe('allowed');
  });

  it('the limit counts per corrected quarter', async () => {
    const both = await attempt(T, async (c) => {
      const ids = [await addCorrection(c, T, onQ1(sale(90000))), await addCorrection(c, T, { ...onQ1(sale(90000)), on: 'q2' })];
      await settle(c);
      await closeQuarter(c, T, { over: 'q3', corrections: ids, payableCents: 180000 });
    });
    expect(both).toBe('allowed');
  });

  it('leaves an open correction with a VAT date in the quarter out of its own amounts', async () => {
    const own = (withCorrection: boolean) =>
      attempt(T, async (c) => {
        const entry = await addEntry(c, T, { date: '2024-08-01', lines: sale(21000) });
        const open = await addCorrection(c, T, onQ1(purchase(8400)));
        await settle(c);
        await closeQuarter(c, T, { over: 'q3', corrections: [], own: withCorrection ? [entry, open] : [entry], payableCents: withCorrection ? 12600 : 21000 });
      });
    expect(await own(false)).toBe('allowed');
    expect(await own(true)).toMatch(/VAT accounts are not 0 for its period/);
  });

  it('empties the VAT accounts for its own entries and the corrections that go along', async () => {
    const closing = (own: boolean, lines?: RawLine[]) =>
      attempt(T, async (c) => {
        const entry = await addEntry(c, T, { date: '2024-08-01', lines: sale(21000) });
        const correction = await addCorrection(c, T, onQ1(purchase(8400)));
        await settle(c);
        await closeQuarter(c, T, { over: 'q3', corrections: [correction], own: own ? [entry] : [], payableCents: own ? 12600 : -8400, lines });
      });
    expect(await closing(true)).toBe('allowed');
    expect(await closing(false)).toMatch(/VAT accounts are not 0 for its period/);
    expect(await closing(true, [['1500', 21000], ['1550', -12600], ['4930', -8400]])).toMatch(/VAT accounts are not 0 for its period/);
  });

  it('takes corrections on an earlier quarter only', async () => {
    const message = await attempt(T, async (c) => {
      const correction = await addCorrection(c, T, { ...onQ1(sale(2100)), on: 'q2' });
      await settle(c);
      await reopenReturn(c, T, (await c.query<{ id: string }>(`select id from vat_returns where administration_id = $1 and period_start = '2024-04-01'`, [T.administrationId])).rows[0]!.id);
      await closeQuarter(c, T, { over: 'q2', corrections: [correction], payableCents: 2100 });
    }, 'owner');
    expect(message).toMatch(/only take corrections on an earlier closed quarter/);
  });

  it('may leave corrections open: later they still count in full, and a supplement can take them', async () => {
    const V = await closedBooks('Open laten staan BV');
    const correction = await keep(V, (c) => addCorrection(c, V, onQ1(sale(150000))));
    await keep(V, (c) => closeQuarter(c, V, { over: 'q3', corrections: [], payableCents: 0 }));
    expect(await declaredIn(V)).toEqual({ [correction]: null });
    // In a later quarter it is still open and still too much.
    expect(await attempt(V, (c) => closeQuarter(c, V, { over: 'q4', corrections: [correction], payableCents: 150000 }))).toMatch(/more than 100000 cents net/);
    expect(await attempt(V, (c) => closeSupplement(c, V, supplement([correction], 150000)))).toBe('allowed');
  });
});

describe('a supplement (B252)', () => {
  let T: Tenant;
  let invoice: string;
  let receipt: string;
  beforeAll(async () => {
    T = await closedBooks('Suppletie BV');
    [invoice, receipt] = await keep(T, async (c) => [await addCorrection(c, T, onQ1(sale(105000, 500000))), await addCorrection(c, T, onQ1(purchase(5037)))] as const);
  });
  // EUR 1,050.00 more due and EUR 50.37 more input VAT: rounded in our favour (B9) EUR 999 more to pay.
  const all = (more: Partial<SupplementSpec> = {}) => supplement([invoice, receipt], 99900, more);
  const close = (s: SupplementSpec, extra: (c: pg.Client, id: string) => Promise<unknown> = async () => undefined) =>
    attempt(T, async (c) => extra(c, await closeSupplement(c, T, s)));

  it('takes all open corrections on its quarter, with an entry today and its VAT date at the end of the closed quarter', async () => {
    expect(await close(all())).toBe('allowed');
  });

  it('refuses the same entry without its supplement: the VAT lock is only open for a closing', async () => {
    const message = await attempt(T, (c) => addEntry(c, T, { date: '2024-11-20', vatDate: '2024-03-31', lines: [['1500', 105000], ['1550', -105000]] }));
    expect(message).toMatch(/VAT period of 2024-03-31 is closed/);
  });

  it('leaves no correction on its quarter open, and takes at least one', async () => {
    expect(await close(supplement([invoice], 105000))).toMatch(/must take every open correction on its quarter/);
    expect(await close(supplement([], 0))).toMatch(/needs corrections, all on its own quarter/);
  });

  it('takes no correction on another quarter, and none over a quarter without a return', async () => {
    const other = await attempt(T, async (c) => {
      const q2 = await addCorrection(c, T, { ...onQ1(sale(2100)), on: 'q2' });
      await closeSupplement(c, T, supplement([invoice, receipt, q2], 102000));
    });
    expect(other).toMatch(/needs corrections, all on its own quarter/);
    expect(await close(all({ over: 'q3' }))).toMatch(/needs the return of its quarter/);
  });

  it('starts from what was declared before', async () => {
    expect(await close(all({ priorCents: 150000 }))).toMatch(/160000 was declared before, not 150000/);
    expect(await close(all({ priorCents: 0 }))).toMatch(/160000 was declared before, not 0/);
  });

  it('has a payable amount that follows from its rubrics, and puts it on the settlement account', async () => {
    expect(await close(all({ totalCents: 260000 }))).toMatch(/not the total of its rubrics minus what was declared before/);
    expect(await close(all({ lines: [['1500', 105000], ['1400', -5037], ['1550', -99800], ['4930', -163]] }))).toMatch(/does not put its payable amount on the VAT settlement account/);
  });

  it('empties the VAT accounts for its corrections', async () => {
    expect(await close(all({ lines: [['1500', 99963], ['1550', -99900], ['4930', -63]] }))).toMatch(/VAT accounts are not 0 for its corrections/);
  });

  it('leaves a rounding difference below EUR 8, in either direction, on that account only', async () => {
    // Exact it is 99963 cents.
    const rounded = (payableCents: number, account = '4930') =>
      close(supplement([invoice, receipt], payableCents, { lines: [['1500', 105000], ['1400', -5037], ['1550', -payableCents], [account, payableCents - 99963]] }));
    expect(await rounded(99963 - 799)).toBe('allowed');
    expect(await rounded(99963 + 799)).toBe('allowed');
    expect(await rounded(99963 - 800)).toMatch(/rounding difference below 800 cents/);
    expect(await rounded(99963 + 800)).toMatch(/rounding difference below 800 cents/);
    expect(await rounded(99900, '4200')).toMatch(/rounding difference below 800 cents/);
  });

  it('has no line with a rubric in its closing entry, which the VAT lock lets through', async () => {
    const withRubric: RawLine[] = [['1500', 105000], ['1400', -5037], ['1550', -99900], ['4930', -63], ['1550', -100, 'V21', '1a', 'base'], ['1550', 100]];
    expect(await close(all({ lines: withRubric }))).toMatch(/may not have a line with a VAT rubric/);
    expect(await close(all({ lines: withRubric.map(([account, cents]) => [account, cents]) }))).toBe('allowed');
  });

  it('has one closing entry in an open period, with its VAT date on the last day of the quarter', async () => {
    const wrong = /must be one entry in an open period, with its VAT date on the last day of the quarter/;
    expect(await close(all({ vatDate: '2024-03-30' }))).toMatch(wrong);
    expect(await close(all({ vatDate: '2024-11-20' }))).toMatch(wrong);
    for (const date of ['2024-03-31', '2024-05-01']) expect(await close(all({ date })), date).toMatch(wrong);
    expect(await close(all({ lines: [] }))).toMatch(/does not put its payable amount on the VAT settlement account/);
    expect(await close(all(), (c, id) => addEntry(c, T, { date: '2024-11-20', vatDate: '2024-03-31', lines: [['1190', 1], ['8000', -1]], source: 'vat_return', vatReturnId: id }))).toMatch(/journal_entries_vat_return_key/);
  });

  it('needs the filing date of the return, and after that of the supplement before it', async () => {
    const V = await closedBooks('Niet ingediend BV', 'q2', false);
    const q1 = (await getVatQuarter(V.ctx, { year: 2024, quarter: 1 })).vatReturnId!;
    const next = async (c: pg.Client, vatCents: number, priorCents: number) => closeSupplement(c, V, supplement([await addCorrection(c, V, onQ1(sale(vatCents)))], vatCents, { priorCents }));
    const unfiled = /needs the filing date of the return or supplement before it/;
    expect(await attempt(V, (c) => next(c, 150000, PAID_Q1))).toMatch(unfiled);
    await keep(V, (c) => file(c, q1, '2024-04-20'));
    const first = await keep(V, (c) => next(c, 150000, PAID_Q1));
    expect(await attempt(V, (c) => next(c, 120000, 310000))).toMatch(unfiled);
    await keep(V, (c) => file(c, first, '2024-11-25'));
    expect(await attempt(V, (c) => next(c, 120000, 310000))).toBe('allowed');
  });

  it('has no period lock', async () => {
    const message = await close(all(), (c, id) => c.query(`insert into period_locks (administration_id, kind, start_date, end_date, vat_return_id) values ($1, 'vat', '2024-07-01', '2024-09-30', $2)`, [T.administrationId, id]));
    expect(message).toMatch(/has no period lock/);
  });

  it('knows no other kind, and an earlier amount only with a supplement', async () => {
    const insert = (kind: string, prior: number | null) =>
      attempt(T, (c) => c.query(`insert into vat_returns (administration_id, kind, period_start, period_end, rubrics, payable_cents, prior_payable_cents, created_via) values ($1, $2, '2024-07-01', '2024-09-30', '{}', 0, $3, 'system')`, [T.administrationId, kind, prior]));
    expect(await insert('other', null)).toMatch(/vat_returns_(kind|supplement)_check/);
    expect(await insert('supplement', null)).toMatch(/vat_returns_supplement_check/);
    expect(await insert('return', 100)).toMatch(/vat_returns_supplement_check/);
  });

  it('without VAT to move there is no closing entry', async () => {
    const V = await closedBooks('Alleen omzet BV');
    const message = await attempt(V, async (c) => closeSupplement(c, V, supplement([await addCorrection(c, V, onQ1(zeroRated(500000)))], 0)));
    expect(message).toBe('allowed');
  });

  it('makes a booking wait until it is closed', async () => {
    const c = await appClient();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.user_id', $1, true), set_config('app.administration_id', $2, true)`, [T.userId, T.administrationId]);
      await closeSupplement(c, T, all());
      const message = await attempt(T, async (other) => {
        await other.query(`set local lock_timeout = '300ms'`);
        await addCorrection(other, T, onQ1(sale(2100)));
      });
      expect(message).toMatch(/lock timeout/);
    } finally {
      await c.query('rollback');
      await c.end();
    }
  });
});

describe('several supplements over one quarter', () => {
  let T: Tenant;
  let first: string;
  let second: string;
  beforeAll(async () => {
    T = await closedBooks('Tweede suppletie BV');
    const a = await keep(T, (c) => addCorrection(c, T, onQ1(sale(105000, 500000))));
    first = await keep(T, (c) => closeSupplement(c, T, supplement([a], 105000)));
    await keep(T, (c) => file(c, first, '2024-11-25'));
    const b = await keep(T, (c) => addCorrection(c, T, onQ1(sale(120000, 571429))));
    // The second builds on the return and the first together.
    expect(await attempt(T, (c) => closeSupplement(c, T, supplement([b], 120000)))).toMatch(/265000 was declared before, not 160000/);
    second = await keep(T, (c) => closeSupplement(c, T, supplement([b], 120000, { priorCents: PAID_Q1 + 105000, date: '2024-12-05' })));
  });

  it('are numbered in the order of closing, whatever the insert says', async () => {
    const rows = await asOwner(`select id, supplement_no, prior_payable_cents::int as prior from vat_returns where administration_id = $1 and kind = 'supplement' order by supplement_no`, [T.administrationId]);
    expect(rows.rows).toEqual([{ id: first, supplement_no: 1, prior: 160000 }, { id: second, supplement_no: 2, prior: 265000 }]);
  });

  it('leave the return of the quarter what it is, in every place that looks for it', async () => {
    expect(await getVatQuarter(T.ctx, { year: 2024, quarter: 1 })).toMatchObject({ closed: true, payableCents: PAID_Q1 });
    expect((await listVatReturns(T.ctx)).items.map((r) => [r.quarter, r.payableCents])).toEqual([[2, 0], [1, PAID_Q1]]);
    expect((await getPeriodStatus(T.ctx, { year: 2024 })).quarters[0]!.vatReturn).toMatchObject({ payableCents: PAID_Q1 });
    await expect(closeVatQuarter(T.ctx, { year: 2024, quarter: 1 })).rejects.toThrow(/al afgesloten/);
  });

  it('keep a second return over the quarter impossible', async () => {
    const message = await attempt(T, (c) => c.query(`insert into vat_returns (administration_id, period_start, period_end, rubrics, payable_cents, created_via) values ($1, '2024-01-01', '2024-03-31', '{}', 0, 'system')`, [T.administrationId]));
    expect(message).toMatch(/vat_returns_period_key|already is a VAT return that overlaps/);
  });

  it('leave only the last one to reopen: the forms before it were filed (B255)', async () => {
    const q1 = (await getVatQuarter(T.ctx, { year: 2024, quarter: 1 })).vatReturnId!;
    const q2 = (await getVatQuarter(T.ctx, { year: 2024, quarter: 2 })).vatReturnId!;
    const reopen = (...ids: string[]) => attempt(T, async (c) => { for (const id of ids) await reopenReturn(c, T, id); }, 'owner');
    const filed = /A filed VAT return cannot be reopened/;
    expect(await reopen(first)).toMatch(filed);
    expect(await reopen(second)).toBe('allowed');
    expect(await reopen(second, first)).toMatch(filed);
    expect(await reopen(second, q2, q1)).toMatch(filed);
    // Q2 itself has no supplement.
    expect(await reopen(q2)).toBe('allowed');
  });
});

describe('reopening (B255)', () => {
  let T: Tenant;
  let correction: string;
  let id: string;
  beforeAll(async () => {
    T = await closedBooks('Suppletie heropenen BV');
    correction = await keep(T, (c) => addCorrection(c, T, onQ1(sale(150000))));
    id = await keep(T, (c) => closeSupplement(c, T, supplement([correction], 150000)));
  });
  const reopen = (skip: Parameters<typeof reopenReturn>[3] = {}, role: 'app' | 'owner' = 'owner') => attempt(T, (c) => reopenReturn(c, T, id, skip), role);

  it('a supplement needs the exact reversal of its entry on the same date, and its corrections open again', async () => {
    expect(await reopen()).toBe('allowed');
    expect(await reopen({ reversal: true })).toMatch(/exact reversal of its closing entry/);
    expect(await reopen({ reversalDate: '2024-11-21' })).toMatch(/exact reversal of its closing entry, on the same date/);
    expect(await reopen({ corrections: true })).toMatch(/needs its corrections to be open again/);
    expect(await reopen({}, 'app')).toMatch(/Only the owner role/);
  });

  it('a supplement that was filed stays closed; its filing date is set once', async () => {
    const F = await closedBooks('Ingediende suppletie BV');
    const s = await keep(F, async (c) => closeSupplement(c, F, supplement([await addCorrection(c, F, onQ1(sale(150000)))], 150000)));
    const fileOn = (date: string) => attempt(F, (c) => file(c, s, date));
    expect(await fileOn('2024-03-31')).toMatch(/vat_returns_filed_on_check/);
    expect(await attempt(F, (c) => c.query('update vat_returns set prior_payable_cents = 0 where id = $1', [s]))).toMatch(/only its filing date can be set once/);
    await keep(F, (c) => file(c, s, '2024-11-25'));
    expect(await fileOn('2024-11-26')).toMatch(/filing date of a VAT return is already set/);
    expect(await attempt(F, (c) => reopenReturn(c, F, s), 'owner')).toMatch(/A filed VAT return cannot be reopened/);
  });

  it('a later closed quarter does not stand in the way of a supplement, a closed year of its entry does', async () => {
    const Y = await closedBooks('Jaar dicht BV');
    const s = await keep(Y, async (c) => closeSupplement(c, Y, supplement([await addCorrection(c, Y, onQ1(sale(150000)))], 150000)));
    await keep(Y, (c) => closeQuarter(c, Y, { over: 'q3', corrections: [], payableCents: 0 }));
    await keep(Y, (c) => closeQuarter(c, Y, { over: 'q4', corrections: [], payableCents: 0 }));
    expect(await attempt(Y, (c) => reopenReturn(c, Y, s), 'owner')).toBe('allowed');
    await closeFiscalYear(Y.ctx, { year: 2024 });
    expect(await attempt(Y, (c) => reopenReturn(c, Y, s), 'owner')).toMatch(/Period of 2024-11-20 is closed/);
    await keep(Y, (c) => file(c, s, '2024-11-25'));
    // A supplement over that year still can be closed, in the year that is open.
    const late = (date: string) => attempt(Y, async (c) => closeSupplement(c, Y, supplement([await addCorrection(c, Y, { ...onQ1(sale(2100)), date: '2025-01-10', vatDate: '2025-01-10' })], 2100, { priorCents: 310000, date })));
    expect(await late('2025-01-15')).toBe('allowed');
    expect(await late('2024-12-31')).toMatch(/Period of 2024-12-31 is closed/);
  });

  it('a return that took corrections along needs them open again', async () => {
    const R = await closedBooks('Meegenomen heropenen BV');
    const c1 = await keep(R, (c) => addCorrection(c, R, onQ1(sale(2100))));
    const q3 = await keep(R, (c) => closeQuarter(c, R, { over: 'q3', corrections: [c1], payableCents: 2100 }));
    expect(await attempt(R, (c) => reopenReturn(c, R, q3, { corrections: true }), 'owner')).toMatch(/needs its corrections to be open again/);
    await keep(R, (c) => reopenReturn(c, R, q3), 'owner');
    expect(await declaredIn(R)).toEqual({ [c1]: null });
    // Closed again, it takes the same correction along once more.
    const again = await keep(R, (c) => closeQuarter(c, R, { over: 'q3', corrections: [c1], payableCents: 2100 }));
    expect(await declaredIn(R)).toEqual({ [c1]: again });
  });

  it('a reopened supplement counts nowhere: a new one starts from the return again, and a later quarter closes without its entries', async () => {
    const Q = await closedBooks('Opnieuw suppletie BV');
    const c1 = await keep(Q, (c) => addCorrection(c, Q, onQ1(sale(150000))));
    const s = await keep(Q, (c) => closeSupplement(c, Q, supplement([c1], 150000, { date: '2024-09-20' })));
    await keep(Q, (c) => reopenReturn(c, Q, s), 'owner');
    // The reopened one was never filed, and that does not matter any more.
    expect(await attempt(Q, (c) => closeSupplement(c, Q, supplement([c1], 150000)))).toBe('allowed');
    expect(await closeVatQuarter(Q.ctx, { year: 2024, quarter: 3 })).toMatchObject({ payableCents: 0 });
    // The history names it as a supplement, not as a reopened quarter (B256).
    expect((await getPeriodStatus(Q.ctx, { year: 2024 })).reopenings).toMatchObject([{ kind: 'supplement', quarter: 1, supplementNo: 1 }]);
  });
});

describe('another administration', () => {
  let A: Tenant;
  let B: Tenant;
  let ofB: string;
  let returnOfB: string;
  beforeAll(async () => {
    [A, B] = [await closedBooks('Correcties A'), await closedBooks('Correcties B')];
    ofB = await keep(B, (c) => addCorrection(c, B, onQ1(sale(150000))));
    returnOfB = (await getVatQuarter(B.ctx, { year: 2024, quarter: 1 })).vatReturnId!;
  });
  /** User and context of A, rows of B. */
  const rowsOfB: () => Books = () => ({ userId: A.userId, administrationId: B.administrationId });

  it('sees no correction and changes none', async () => {
    const before = await asOwner('select * from vat_corrections where administration_id = $1', [B.administrationId]);
    expect(before.rowCount).toBe(1);
    await keep(A, async (c) => {
      expect((await c.query('select * from vat_corrections')).rows).toEqual([]);
      expect((await c.query('select * from vat_corrections where entry_id = $1', [ofB])).rows).toEqual([]);
      expect(await declare(c, rowsOfB(), [ofB], returnOfB)).toBe(0);
    });
    expect((await asOwner('select * from vat_corrections where administration_id = $1', [B.administrationId])).rows).toEqual(before.rows);
  });

  it('makes none there, and none here for an entry or a return of there', async () => {
    expect(await attempt(A, (c) => insertCorrection(c, rowsOfB(), ofB, QUARTERS.q1[0]))).toMatch(/row-level security|creates its journal entry/);
    expect(await attempt(A, (c) => insertCorrection(c, A, ofB, QUARTERS.q1[0]))).toMatch(/creates its journal entry/);
    expect(await attempt(A, async (c) => declare(c, A, [await addCorrection(c, A, onQ1(sale(2100)))], returnOfB))).toMatch(/transaction that closes its VAT return/);
    // No supplement there either, not even its place in the order.
    expect(await attempt(A, (c) => closeSupplement(c, rowsOfB(), supplement([], 0)))).toMatch(/outside the active administration/);
  });

  it('does not count in the checks of the first', async () => {
    // B has a correction of EUR 1,500 open on the same quarter.
    expect(await attempt(A, async (c) => closeSupplement(c, A, supplement([await addCorrection(c, A, onQ1(sale(150000)))], 150000)))).toBe('allowed');
  });
});
