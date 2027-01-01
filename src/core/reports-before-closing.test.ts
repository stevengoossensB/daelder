import { describe, expect, it } from 'vitest';
import { type AccountMovement, type Period, type ReportAccount, type ReportLine, balanceSheet, ledgerStatement, profitAndLoss, quarterPeriod, trialBalance, yearPeriod } from './reports';
import { STANDARD_CHART } from './seed-data';
import { buildYearClosing } from './vat-closing';

// The trial balance and the ledger card before the closing of a year (B236), against profitAndLoss and balanceSheet.

/** The account id is its code. */
const ACCOUNTS: ReportAccount[] = STANDARD_CHART.map((a) => ({ id: a.code, code: a.code, name: a.name, type: a.type, systemRole: a.systemRole }));

/** Books that are written entry by entry, with closings as the app books them. */
class Books {
  readonly lines: ReportLine[] = [];
  private entryNo = 0;

  book(date: string, amounts: readonly (readonly [code: string, cents: number])[], over: Partial<ReportLine> = {}): this {
    const entryNo = ++this.entryNo;
    amounts.forEach(([accountId, amountCents], i) =>
      this.lines.push({ entryId: `e${entryNo}`, entryNo, date, vatDate: date, sourceType: 'manual', entryDescription: `Post ${entryNo}`, lineNo: i + 1, accountId, amountCents, ...over }),
    );
    return this;
  }

  close(year: number): this {
    const balances = STANDARD_CHART.map((a) => ({
      accountId: a.code,
      type: a.type,
      systemRole: a.systemRole,
      closesAtYearEnd: a.closesAtYearEnd,
      balanceCents: this.lines.reduce((s, l) => (l.accountId === a.code && l.date <= `${year}-12-31` ? s + l.amountCents : s), 0),
    }));
    const closing = buildYearClosing({ balances, equityAccountId: '0500' });
    return this.book(`${year}-12-31`, closing.lines.map((l) => [l.accountId, l.amountCents] as const), { sourceType: 'year_close', fiscalYearClosingId: `closing${year}-${this.entryNo}` });
  }

  /** Reverses the closing of the year on its own date, with the same closing row (B65); a closing without lines has no entry. */
  reopen(year: number): this {
    const last = this.lines.findLast((l) => l.fiscalYearClosingId && l.date === `${year}-12-31`);
    if (!last) return this;
    const original = this.lines.filter((l) => l.entryId === last.entryId);
    return this.book(last.date, original.map((l) => [l.accountId, -l.amountCents] as const), { sourceType: 'year_close', fiscalYearClosingId: last.fiscalYearClosingId! });
  }
}

const movement = (r: AccountMovement | null | undefined) => r && [r.openingBalanceCents, r.debitCents, r.creditCents, r.closingBalanceCents];
const rowOf = (books: Books, code: string, period: Period, view: 'before_closing' | 'as_booked' = 'before_closing') => movement(trialBalance(ACCOUNTS, books.lines, period, view).items.find((r) => r.code === code));

describe('a closed year', () => {
  const books = new Books()
    .book('2025-03-01', [['1000', 5_000_000], ['8000', -5_000_000]])
    .book('2025-04-01', [['4210', 1_000_000], ['1000', -1_000_000]])
    .book('2025-05-01', [['0520', 2_000_000], ['1000', -2_000_000]])
    .close(2025);
  const year = yearPeriod(2025);

  it('keeps its figures per account from before the closing, equal to the profit and loss', () => {
    expect(rowOf(books, '8000', year)).toEqual([0, 0, 5_000_000, -5_000_000]);
    expect(rowOf(books, '4210', year)).toEqual([0, 1_000_000, 0, 1_000_000]);
    expect(rowOf(books, '0520', year)).toEqual([0, 2_000_000, 0, 2_000_000]);
    expect(rowOf(books, '0500', year)).toBeUndefined();
    expect(profitAndLoss(ACCOUNTS, books.lines, year)).toMatchObject({ revenueTotalCents: 5_000_000, expenseTotalCents: 1_000_000, resultCents: 4_000_000 });
  });

  it('says which closing entry is left out, on the trial balance and on the cards it touches', () => {
    const closing = [{ entryId: 'e4', entryNo: 4, date: '2025-12-31', description: 'Post 4' }];
    const tb = trialBalance(ACCOUNTS, books.lines, year, 'before_closing');
    expect(tb).toMatchObject({ view: 'before_closing', closingEntries: closing, earlierYearsResult: null });
    expect(ledgerStatement({ id: '8000', type: 'revenue' }, books.lines, year, 'before_closing')).toMatchObject({ closingEntries: closing, closingBalanceCents: -5_000_000 });
    expect(ledgerStatement({ id: '1000', type: 'asset' }, books.lines, year, 'before_closing').closingEntries).toEqual([]);
  });

  it('as booked, the closing entry brings the accounts to 0', () => {
    expect(rowOf(books, '8000', year, 'as_booked')).toEqual([0, 5_000_000, 5_000_000, 0]);
    expect(rowOf(books, '4210', year, 'as_booked')).toEqual([0, 1_000_000, 1_000_000, 0]);
    expect(rowOf(books, '0520', year, 'as_booked')).toEqual([0, 2_000_000, 2_000_000, 0]);
    expect(rowOf(books, '0500', year, 'as_booked')).toEqual([0, 0, 2_000_000, -2_000_000]);
    expect(trialBalance(ACCOUNTS, books.lines, year, 'as_booked')).toMatchObject({ view: 'as_booked', closingEntries: [], earlierYearsResult: null });
  });

  it('starts the next year with the closing in the opening balance', () => {
    expect(trialBalance(ACCOUNTS, books.lines, yearPeriod(2026), 'before_closing').items.map((r) => [r.code, r.openingBalanceCents])).toEqual([['0500', -2_000_000], ['1000', 2_000_000]]);
  });

  it('leaves out the closing, its reversal and the new closing after reopening', () => {
    const again = new Books();
    again.book('2025-03-01', [['1000', 100], ['8000', -100]]).close(2025).reopen(2025).book('2025-12-30', [['4210', 10], ['1000', -10]]).close(2025);
    const tb = trialBalance(ACCOUNTS, again.lines, year, 'before_closing');
    expect(tb.closingEntries.map((e) => e.entryNo)).toEqual([2, 3, 5]);
    expect(tb.items.map((r) => [r.code, r.closingBalanceCents])).toEqual([['1000', 90], ['4210', 10], ['8000', -100]]);
  });

  it('an entry with source year_close without a closing row counts, as in the profit and loss', () => {
    const imported = new Books().book('2025-03-01', [['1000', 500], ['8000', -500]]).book('2025-12-31', [['8000', 200], ['0500', -200]], { sourceType: 'year_close' });
    expect(rowOf(imported, '8000', year)).toEqual([0, 200, 500, -300]);
  });
});

describe('a year after one that is still open', () => {
  const books = new Books().book('2025-06-01', [['1000', 10_000], ['8000', -10_000]]).book('2026-02-01', [['1000', 5_000], ['8000', -5_000]]);
  const year = yearPeriod(2026);

  it('starts revenue at 0; the result of the earlier year has a row of its own', () => {
    expect(rowOf(books, '8000', year)).toEqual([0, 0, 5_000, -5_000]);
    expect(profitAndLoss(ACCOUNTS, books.lines, year).resultCents).toBe(5_000);
    expect(movement(trialBalance(ACCOUNTS, books.lines, year, 'before_closing').earlierYearsResult)).toEqual([-10_000, 0, 0, -10_000]);
    expect(movement(ledgerStatement({ id: '8000', type: 'revenue' }, books.lines, year, 'before_closing').earlierYearsResult)).toEqual([-10_000, 0, 0, -10_000]);
  });

  it('as booked, revenue goes on from the earlier year', () => {
    expect(rowOf(books, '8000', year, 'as_booked')).toEqual([-10_000, 0, 5_000, -15_000]);
  });

  it('a period later in the year opens with the revenue of that year', () => {
    expect(rowOf(books, '8000', quarterPeriod(2026, 2))).toEqual([-5_000, 0, 0, -5_000]);
  });

  it('has no such row once the earlier year is closed', () => {
    const closed = new Books().book('2025-06-01', [['1000', 10_000], ['8000', -10_000]]).close(2025).book('2026-02-01', [['1000', 5_000], ['8000', -5_000]]);
    expect(trialBalance(ACCOUNTS, closed.lines, year, 'before_closing')).toMatchObject({ earlierYearsResult: null, closingEntries: [] });
  });
});

describe('an opening balance on revenue and expense accounts', () => {
  it('on 1 January it is result of earlier years, also when the period starts before that day (B79)', () => {
    const books = new Books().book('2025-01-01', [['1000', 800], ['8000', -900], ['4210', 100]], { sourceType: 'opening_balance' }).book('2025-03-01', [['1000', 500], ['8000', -500]]);
    const year = trialBalance(ACCOUNTS, books.lines, yearPeriod(2025), 'before_closing');
    expect(year.items.map((r) => [r.code, ...movement(r)!])).toEqual([['1000', 800, 500, 0, 1300], ['8000', 0, 0, 500, -500]]);
    expect(movement(year.earlierYearsResult)).toEqual([-800, 0, 0, -800]);
    const across = trialBalance(ACCOUNTS, books.lines, { from: '2024-12-01', to: '2025-12-31' }, 'before_closing');
    expect(across.items.map((r) => [r.code, ...movement(r)!])).toEqual([['1000', 0, 1300, 0, 1300], ['8000', 0, 0, 500, -500]]);
    expect(movement(across.earlierYearsResult)).toEqual([0, 100, 900, -800]);
  });

  it('during the year it is the opening balance of a period that starts that day (B56), while the profit and loss counts it', () => {
    const books = new Books().book('2025-07-01', [['1000', 800], ['8000', -800]], { sourceType: 'opening_balance' });
    const period = { from: '2025-07-01', to: '2025-12-31' };
    expect(rowOf(books, '8000', period)).toEqual([-800, 0, 0, -800]);
    expect(profitAndLoss(ACCOUNTS, books.lines, period).resultCents).toBe(800);
    expect(rowOf(books, '8000', yearPeriod(2025))).toEqual([0, 0, 800, -800]);
  });
});

describe('over generated books (properties)', () => {
  const YEARS = [2023, 2024, 2025, 2026];

  /** A fixed row of pseudo-random numbers per seed, so a failure can be repeated. */
  function random(seed: number) {
    let state = seed * 7919 + 1;
    return (max: number) => {
      state = (state * 48271) % 2147483647;
      return state % max;
    };
  }

  function day(next: (max: number) => number, year: number): string {
    return new Date(Date.UTC(year, 0, 1 + next(365))).toISOString().slice(0, 10);
  }

  function generate(seed: number): { books: Books; periods: Period[] } {
    const next = random(seed);
    const books = new Books();
    const pairs = [['1000', '8000'], ['1100', '8100'], ['4210', '1000'], ['4520', '1600'], ['0520', '1000'], ['1000', '0510'], ['8000', '1100'], ['1600', '1000']] as const;
    const bookings = (year: number, n: number) => {
      for (let i = 0; i < n; i++) {
        const [debit, credit] = pairs[next(pairs.length)]!;
        const cents = 1 + next(1_000_000);
        books.book(day(next, year), [[debit, cents], [credit, -cents]]);
      }
    };
    if (next(2) === 0) books.book('2023-01-01', [['1000', 70_000], ['4210', 5_000], ['8000', -45_000], ['0500', -30_000]], { sourceType: 'opening_balance' });
    for (const year of YEARS) bookings(year, 1 + next(8));
    // Years close in order; each closed one may have been reopened and closed again, and the next may be reopened and open.
    const closed = next(YEARS.length + 1);
    for (const year of YEARS.slice(0, closed)) {
      books.close(year);
      if (next(2) === 0) {
        books.reopen(year);
        bookings(year, next(3));
        books.close(year);
      }
    }
    const open = YEARS[closed];
    if (open && next(2) === 0) books.close(open).reopen(open);
    const periods = [...YEARS.map(yearPeriod), ...YEARS.map((y) => quarterPeriod(y, 1 + next(4)))];
    for (let i = 0; i < 6; i++) {
      const [from, to] = [day(next, YEARS[next(4)]!), day(next, YEARS[next(4)]!)].sort() as [string, string];
      periods.push({ from, to });
    }
    return { books, periods };
  }

  const cases = Array.from({ length: 60 }, (_, seed) => ({ seed, ...generate(seed) }));
  const each = (check: (lines: ReportLine[], period: Period, label: string) => void) => {
    for (const { seed, books, periods } of cases) for (const p of periods) check(books.lines, p, `seed ${seed}, ${p.from} to ${p.to}`);
  };

  it('the books have closed, open and reopened years, and earlier years with and without a result', () => {
    const closings = cases.flatMap(({ books, periods }) => periods.map((p) => trialBalance(ACCOUNTS, books.lines, p, 'before_closing')));
    for (const n of [0, 1, 2, 3]) expect(closings.some((t) => t.closingEntries.length === n), String(n)).toBe(true);
    expect(closings.some((t) => t.earlierYearsResult !== null)).toBe(true);
    expect(closings.some((t) => t.earlierYearsResult === null)).toBe(true);
  });

  it('per revenue and expense account, closing minus opening is its amount in the profit and loss; from 1 January the opening is 0', () => {
    each((lines, period, label) => {
      const tb = trialBalance(ACCOUNTS, lines, period, 'before_closing');
      const pl = profitAndLoss(ACCOUNTS, lines, period);
      const expected = new Map([...pl.revenue.map((r) => [r.accountId, -r.amountCents] as const), ...pl.expenses.map((r) => [r.accountId, r.amountCents] as const)]);
      for (const a of ACCOUNTS.filter((x) => x.type === 'revenue' || x.type === 'expense')) {
        const row = tb.items.find((r) => r.accountId === a.id);
        expect((row?.closingBalanceCents ?? 0) - (row?.openingBalanceCents ?? 0), `${label}, ${a.code}`).toBe(expected.get(a.id) ?? 0);
        if (period.from.endsWith('-01-01')) expect(row?.openingBalanceCents ?? 0, `${label}, ${a.code}`).toBe(0);
      }
    });
  });

  it('the opening balances and the closing balances add up to 0 with the row of earlier years, in both views', () => {
    each((lines, period, label) => {
      for (const view of ['before_closing', 'as_booked'] as const) {
        const tb = trialBalance(ACCOUNTS, lines, period, view);
        const all = [...tb.items, ...(tb.earlierYearsResult ? [tb.earlierYearsResult] : [])];
        expect(all.reduce((s, r) => s + r.openingBalanceCents, 0), label).toBe(0);
        expect(all.reduce((s, r) => s + r.closingBalanceCents, 0), label).toBe(0);
        expect(all.reduce((s, r) => s + r.debitCents - r.creditCents, 0), label).toBe(0);
      }
    });
  });

  it('without a closing entry in the period, every balance sheet account closes on its amount on the balance sheet', () => {
    let checked = 0;
    each((lines, period, label) => {
      const tb = trialBalance(ACCOUNTS, lines, period, 'before_closing');
      if (tb.closingEntries.length > 0) return;
      checked += 1;
      const sheet = balanceSheet(ACCOUNTS, lines, period.to);
      for (const a of ACCOUNTS.filter((x) => x.type !== 'revenue' && x.type !== 'expense')) {
        expect(tb.items.find((r) => r.accountId === a.id)?.closingBalanceCents ?? 0, `${label}, ${a.code}`).toBe(sheet.balances[a.code] ?? 0);
      }
      if (period.from.slice(0, 4) === period.to.slice(0, 4)) expect(-(tb.earlierYearsResult?.closingBalanceCents ?? 0) + 0, label).toBe(sheet.priorYearsResultCents);
    });
    expect(checked).toBeGreaterThan(100);
  });

  it('a card and its row agree, and as booked every line counts', () => {
    each((lines, period, label) => {
      for (const view of ['before_closing', 'as_booked'] as const) {
        const tb = trialBalance(ACCOUNTS, lines, period, view);
        for (const a of ACCOUNTS) {
          const card = ledgerStatement(a, lines, period, view);
          expect(movement(tb.items.find((r) => r.accountId === a.id)) ?? [0, 0, 0, 0], `${label}, ${a.code}, ${view}`).toEqual(movement(card));
          if (view === 'as_booked') expect(card.closingBalanceCents, `${label}, ${a.code}`).toBe(lines.reduce((s, l) => (l.accountId === a.id && l.date <= period.to ? s + l.amountCents : s), 0));
        }
      }
    });
  });
});
