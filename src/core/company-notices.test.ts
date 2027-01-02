import { describe, expect, it } from 'vitest';
import { annualAccountsDates, annualAccountsNotice, excessiveLoan, unappropriatedYears } from './company-notices';
import { type ReportAccount, type ReportLine } from './reports';
import { buildResultAppropriation } from './result-appropriation';

describe('annualAccountsDates', () => {
  it('gives the terms of a calendar year (B87)', () => {
    expect(annualAccountsDates(2025)).toEqual({ prepareBy: '2026-05-31', adoptBy: '2026-07-31', fileBy: '2026-08-08', fileByAllDirectorsWithoutExtension: '2026-06-08', fileByAllDirectors: '2026-11-08', latestFileBy: '2026-12-31' });
  });
});

describe('excessiveLoan', () => {
  it('reports from 80% of the limit of that year', () => {
    expect(excessiveLoan('2026-06-01', 39_999_999)).toBeNull();
    expect(excessiveLoan('2026-06-01', 40_000_000)).toEqual({ year: 2026, limitCents: 50_000_000, debtCents: 40_000_000, above: false });
    expect(excessiveLoan('2026-06-01', 50_000_000)).toMatchObject({ above: false });
    expect(excessiveLoan('2026-06-01', 50_000_001)).toMatchObject({ above: true });
  });
  it('follows the table per year', () => {
    expect(excessiveLoan('2023-12-31', 60_000_000)).toMatchObject({ limitCents: 70_000_000, above: false });
    expect(excessiveLoan('2027-01-01', 42_000_001)).toMatchObject({ limitCents: 42_000_000, above: true });
    const limits = [2028, 2029, 2030, 2031, 2032, 2040].map((y) => excessiveLoan(`${y}-12-31`, 900_000_000)?.limitCents);
    expect(limits).toEqual([34_000_000, 26_000_000, 18_000_000, 10_000_000, 10_000_000, 10_000_000]);
  });
  it('is silent before the rule existed, and when the company owes the shareholder', () => {
    expect(excessiveLoan('2022-12-31', 900_000_000)).toBeNull();
    expect(excessiveLoan('2026-12-31', -60_000_000)).toBeNull();
  });
});

describe('unappropriatedYears (B249)', () => {
  const accounts: ReportAccount[] = [
    { id: 'bank', code: '1000', name: 'Bank', type: 'asset' },
    { id: 'result', code: '0660', name: 'Onverdeeld resultaat', type: 'equity', systemRole: 'equity' },
    { id: 'reserves', code: '0650', name: 'Overige reserves', type: 'equity', systemRole: 'other_reserves' },
    { id: 'revenue', code: '8000', name: 'Omzet', type: 'revenue' },
    { id: 'costs', code: '4000', name: 'Kosten', type: 'expense' },
  ];
  let no = 0;
  const entry = (date: string, lines: [string, number][], over: Partial<ReportLine> = {}): ReportLine[] => {
    no += 1;
    return lines.map(([accountId, amountCents], i) => ({ entryId: `e${no}`, entryNo: no, date, vatDate: date, sourceType: 'manual', entryDescription: 'x', lineNo: i + 1, accountId, amountCents, ...over }));
  };
  const profit = (year: number, cents: number) => (cents > 0 ? entry(`${year}-06-01`, [['bank', cents], ['revenue', -cents]]) : entry(`${year}-06-01`, [['costs', -cents], ['bank', cents]]));
  const close = (year: number, cents: number) => entry(`${year}-12-31`, [[cents > 0 ? 'revenue' : 'costs', cents], ['result', -cents]], { sourceType: 'year_close', fiscalYearClosingId: `c${year}` });
  const closed = (year: number, cents: number) => [...profit(year, cents), ...close(year, cents)];
  const appropriate = (date: string, cents: number, over: Partial<ReportLine> = {}) => entry(date, [['result', cents], ['reserves', -cents]], over);
  const years = (date: string, ...lines: ReportLine[][]) => unappropriatedYears(accounts, lines.flat(), date);

  it('finds nothing without a result of an earlier year', () => {
    expect(years('2026-02-01')).toEqual([]);
    expect(years('2025-12-31', closed(2025, 300))).toEqual([]);
    expect(years('2026-02-01', profit(2026, 300))).toEqual([]);
    expect(years('2026-02-01', closed(2024, 5000), appropriate('2025-05-15', 5000))).toEqual([]);
  });

  it('gives a year that is left, closed or not', () => {
    expect(years('2025-02-01', closed(2024, 5000))).toEqual([2024]);
    expect(years('2026-02-01', profit(2025, 300))).toEqual([2025]);
    expect(years('2026-02-01', closed(2025, -300))).toEqual([2025]);
    // A year without a result has nothing to appropriate.
    expect(years('2026-02-01', closed(2024, 5000), entry('2025-02-01', [['bank', 10], ['reserves', -10]]))).toEqual([2024]);
  });

  it('gives every year that is left, oldest first', () => {
    expect(years('2026-02-01', closed(2024, 5000), closed(2025, 300))).toEqual([2024, 2025]);
    expect(years('2026-02-01', closed(2024, 5000), profit(2025, 300))).toEqual([2024, 2025]);
    expect(years('2027-02-01', closed(2023, 10), closed(2024, 5000), closed(2025, 300), closed(2026, 1), appropriate('2024-05-15', 10))).toEqual([2024, 2025, 2026]);
    expect(years('2026-02-01', closed(2024, -300), closed(2025, 5000))).toEqual([2024, 2025]);
  });

  it('leaves out the older year that is appropriated, in time or late', () => {
    const both = [closed(2024, 5000), closed(2025, 300)];
    expect(years('2026-02-01', ...both, appropriate('2025-05-15', 5000))).toEqual([2025]);
    expect(years('2026-06-01', ...both, appropriate('2026-02-01', 5000))).toEqual([2025]);
    expect(years('2026-06-01', ...both, appropriate('2026-02-01', 5300))).toEqual([]);
    expect(years('2026-06-01', ...both, appropriate('2025-05-15', 5000), appropriate('2026-05-15', 300))).toEqual([]);
    // Not yet on the day before.
    expect(years('2026-01-31', ...both, appropriate('2026-02-01', 5000))).toEqual([2024, 2025]);
  });

  it('counts an appropriation dated in the year itself', () => {
    const early = [profit(2024, 5000), appropriate('2024-12-31', 5000), close(2024, 5000)];
    expect(years('2025-02-01', ...early)).toEqual([]);
    expect(years('2026-02-01', ...early, closed(2025, 300))).toEqual([2025]);
    expect(years('2025-02-01', closed(2023, 100), profit(2024, 5000), appropriate('2024-12-31', 5100), close(2024, 5000))).toEqual([]);
  });

  it('gives nothing for a profit and an equal loss, with or without an older year', () => {
    expect(years('2026-02-01', closed(2024, 300), closed(2025, -300))).toEqual([]);
    expect(years('2026-06-01', closed(2023, 100), closed(2024, 300), closed(2025, -300), appropriate('2026-03-01', 100))).toEqual([]);
  });

  it('keeps a year of which a part is left, on whatever days the parts were booked', () => {
    expect(years('2026-02-01', closed(2024, 5000), appropriate('2025-05-15', 2000))).toEqual([2024]);
    expect(years('2026-02-01', closed(2024, 5000), appropriate('2025-05-15', 4000), appropriate('2025-05-16', 1000))).toEqual([]);
    const both = [closed(2024, 5000), closed(2025, 300)];
    expect(years('2026-06-01', ...both, appropriate('2026-02-01', 5000), appropriate('2026-02-01', 100))).toEqual([2025]);
    expect(years('2026-06-01', ...both, appropriate('2026-02-01', 5000), appropriate('2026-02-02', 100))).toEqual([2025]);
    // The oldest result is taken first, also when the amount is that of the last year.
    expect(years('2026-06-01', ...both, appropriate('2026-05-15', 300))).toEqual([2024, 2025]);
    expect(years('2026-06-01', closed(2024, -5000), closed(2025, -300), appropriate('2026-05-15', -1000))).toEqual([2024, 2025]);
  });

  it('follows an appropriation that is taken back, as a reversal or as an entry of its own', () => {
    const both = [closed(2024, 5000), closed(2025, 300), appropriate('2026-02-01', 5300)];
    expect(years('2026-02-09', ...both, appropriate('2026-02-10', -5300))).toEqual([]);
    expect(years('2026-02-10', ...both, appropriate('2026-02-10', -5300))).toEqual([2024, 2025]);
  });

  it('names a year that was reopened and closed again with a higher result', () => {
    const reopened = entry('2024-12-31', [['revenue', -5000], ['result', 5000]], { sourceType: 'year_close', fiscalYearClosingId: 'c2024' });
    const books = [closed(2024, 5000), appropriate('2025-05-15', 5000), reopened];
    expect(years('2025-06-01', ...books)).toEqual([]);
    const more = entry('2024-07-01', [['bank', 800], ['revenue', -800]]);
    const again = entry('2024-12-31', [['revenue', 5800], ['result', -5800]], { sourceType: 'year_close', fiscalYearClosingId: 'c2024b' });
    expect(years('2025-06-01', ...books, more)).toEqual([2024]);
    expect(years('2025-06-01', ...books, more, again)).toEqual([2024]);
    // Not appropriated before: the new result, whatever it is.
    expect(years('2025-06-01', closed(2024, 5000), reopened, entry('2024-07-01', [['costs', 800], ['bank', -800]]))).toEqual([2024]);
  });

  it('gives nothing when more was taken than there was: no result waits', () => {
    expect(years('2026-02-01', closed(2024, 5000), appropriate('2025-05-15', 6000))).toEqual([]);
    // Also after closing again with a lower result than was appropriated.
    expect(years('2025-06-01', profit(2024, 5000), entry('2024-07-01', [['costs', 800], ['bank', -800]]), appropriate('2025-05-15', 5000))).toEqual([]);
    // A dividend paid in advance, after the last year was appropriated and in a first year.
    const books = [closed(2025, 300), appropriate('2026-03-01', 300), appropriate('2026-04-01', 1000)];
    expect(years('2026-06-01', ...books)).toEqual([]);
    expect(years('2027-06-01', ...books, closed(2026, 9000))).toEqual([2026]);
    expect(years('2026-09-01', entry('2026-08-01', [['result', 2000], ['bank', -2000]]))).toEqual([]);
  });

  it('gives every year when nothing was ever booked on the account, also when a loss and a profit are equal', () => {
    const three = [closed(2023, -200), closed(2024, 200), closed(2025, 1000)];
    expect(years('2026-02-01', ...three)).toEqual([2023, 2024, 2025]);
    expect(years('2026-02-01', closed(2023, 1000), closed(2024, -200), profit(2025, 500))).toEqual([2023, 2024, 2025]);
    // Once the two older years are appropriated, the same amount is that of the last year.
    expect(years('2026-02-01', ...three, appropriate('2024-05-01', -200), appropriate('2025-05-01', 200))).toEqual([2025]);
  });

  it('puts what is left on the latest years when a loss is among them', () => {
    // 100 of the oldest year is left by the books; the loss after it took that away, and 200 of the last profit.
    expect(years('2026-02-01', closed(2023, 5000), appropriate('2024-05-01', 4900), closed(2024, -300), closed(2025, 1000))).toEqual([2025]);
    expect(years('2026-02-01', closed(2024, -300), appropriate('2025-05-01', -100), closed(2025, 5000))).toEqual([2025]);
    // A loss of which a part is left, with a later profit that is smaller: no year can be told.
    expect(years('2026-02-01', closed(2024, -700), appropriate('2025-05-01', -356), closed(2025, 100))).toEqual([null]);
  });

  it('gives null for an amount that fits no year, as from an opening balance', () => {
    const opening = (lines: [string, number][]) => entry('2025-01-01', lines, { sourceType: 'opening_balance' });
    const old = opening([['bank', 1000], ['result', -1000]]);
    expect(years('2025-02-01', old)).toEqual([null]);
    expect(years('2026-02-01', old, closed(2025, 300))).toEqual([null]);
    expect(years('2026-02-01', old, appropriate('2025-05-15', 1000), closed(2025, 300))).toEqual([2025]);
    expect(years('2026-06-01', old, closed(2025, 300), appropriate('2026-05-15', 1300))).toEqual([]);
    // An opening balance can also have it on revenue and expenses (B79); closing moves it with the result of the year.
    const onRevenue = opening([['bank', 1000], ['revenue', -1000]]);
    expect(years('2025-02-01', onRevenue)).toEqual([null]);
    expect(years('2026-02-01', onRevenue, profit(2025, 300), close(2025, 1300))).toEqual([null]);
    expect(years('2026-06-01', onRevenue, profit(2025, 300), close(2025, 1300), appropriate('2026-05-15', 1300))).toEqual([]);
    // A loss from before the start.
    expect(years('2025-02-01', opening([['result', 3000], ['bank', -3000]]))).toEqual([null]);
    // A credit amount that no profit explains: put on the account by hand, or more put on a loss than the loss.
    expect(years('2025-02-01', entry('2025-01-01', [['bank', 1000], ['result', -1000]]))).toEqual([null]);
    expect(years('2026-06-01', closed(2025, -300), appropriate('2026-03-01', -500))).toEqual([null]);
    // Walking back stops at a result of the other sign.
    expect(years('2026-02-01', closed(2024, -300), closed(2025, 5000), appropriate('2025-06-01', -1000))).toEqual([null]);
  });

  it('is cleared by what the appropriation of the app books', () => {
    const decide = (date: string, resultCents: number) =>
      entry(date, buildResultAppropriation({ resultCents, dividendWithTaxCents: 100, dividendWithoutTaxCents: 0, reserves: [], accounts: { unappropriated: 'result', otherReserves: 'reserves', dividendPayable: 'bank', dividendTaxPayable: 'bank' } }).lines.map((l) => [l.accountId, l.amountCents]));
    const both = [closed(2024, 5000), closed(2025, 300)];
    expect(years('2026-06-01', ...both, decide('2026-05-01', 5000))).toEqual([2025]);
    expect(years('2026-06-01', ...both, decide('2026-05-01', 5000), decide('2026-05-02', 300))).toEqual([]);
    // Via the latest year: all that is left at once (B117).
    expect(years('2026-06-01', ...both, appropriate('2026-02-01', 100), decide('2026-05-01', 5200))).toEqual([]);
    expect(years('2026-06-01', closed(2024, -300), closed(2025, 5000), decide('2026-05-01', 4700))).toEqual([]);
  });
});

describe('annualAccountsNotice (B249)', () => {
  const message = (years: (number | null)[], date: string) => annualAccountsNotice(years, date)?.message;

  it('is not there when nothing is left', () => {
    expect(annualAccountsNotice([], '2026-02-01')).toBeNull();
  });

  it('names the year and its terms while they are ahead', () => {
    for (const date of ['2026-01-01', '2026-06-08']) {
      expect(annualAccountsNotice([2025], date)).toEqual({
        code: 'annual_accounts',
        message: 'Het resultaat van 2025 is nog niet bestemd. Zonder uitstel moet de jaarrekening uiterlijk 31 juli 2026 zijn vastgesteld en binnen acht dagen daarna zijn gedeponeerd bij KVK. Zijn alle aandeelhouders ook bestuurder, dan is ondertekenen meestal vaststellen: deponeren is dan zonder uitstel uiterlijk 8 juni 2026 en met uitstel uiterlijk 8 november 2026. In andere gevallen is deponeren met uitstel uiterlijk 31 december 2026. Je statuten kunnen anders bepalen.',
      });
    }
  });

  it('puts each term for a bv whose shareholders are all directors in the past once it is over', () => {
    const ahead = 'Zijn alle aandeelhouders ook bestuurder, dan is ondertekenen meestal vaststellen: deponeren is dan zonder uitstel uiterlijk 8 juni 2026 en met uitstel uiterlijk 8 november 2026. In andere gevallen is deponeren met uitstel uiterlijk 31 december 2026.';
    const extensionAhead = 'Zijn alle aandeelhouders ook bestuurder, dan is ondertekenen meestal vaststellen: deponeren was dan zonder uitstel uiterlijk 8 juni 2026 en is met uitstel uiterlijk 8 november 2026. In andere gevallen is deponeren met uitstel uiterlijk 31 december 2026.';
    const bothOver = 'Zijn alle aandeelhouders ook bestuurder, dan is ondertekenen meestal vaststellen: deponeren was dan zonder uitstel uiterlijk 8 juni 2026 en met uitstel uiterlijk 8 november 2026. In andere gevallen is deponeren met uitstel uiterlijk 31 december 2026.';
    const allOver = 'Waren alle aandeelhouders ook bestuurder, dan was ondertekenen meestal vaststellen: deponeren was dan zonder uitstel uiterlijk 8 juni 2026 en met uitstel uiterlijk 8 november 2026. In andere gevallen was deponeren met uitstel uiterlijk 31 december 2026.';
    const cases: [string, string][] = [
      ['2026-06-08', ahead],
      ['2026-06-09', extensionAhead],
      ['2026-07-31', extensionAhead],
      ['2026-08-01', extensionAhead],
      ['2026-11-08', extensionAhead],
      ['2026-11-09', bothOver],
      ['2026-12-31', bothOver],
      ['2027-01-01', allOver],
    ];
    for (const [date, sentences] of cases) expect([date, message([2025], date)]).toEqual([date, expect.stringContaining(` ${sentences} Je statuten kunnen anders bepalen.`)]);
  });

  it('keeps the term without an extension ahead until 31 July', () => {
    expect(message([2025], '2026-07-31')).toContain('Zonder uitstel moet de jaarrekening uiterlijk 31 juli 2026 zijn vastgesteld');
    expect(message([2025], '2026-08-01')).toContain('De termijn om de jaarrekening zonder uitstel vast te stellen is voorbij: dat was 31 juli 2026.');
  });

  it('says which terms are over and which are not, during the year after', () => {
    expect(message([2025], '2026-08-01')).toBe('Het resultaat van 2025 is nog niet bestemd. De termijn om de jaarrekening zonder uitstel vast te stellen is voorbij: dat was 31 juli 2026. Deponeren bij KVK moet binnen acht dagen na het vaststellen. Zijn alle aandeelhouders ook bestuurder, dan is ondertekenen meestal vaststellen: deponeren was dan zonder uitstel uiterlijk 8 juni 2026 en is met uitstel uiterlijk 8 november 2026. In andere gevallen is deponeren met uitstel uiterlijk 31 december 2026. Je statuten kunnen anders bepalen. Daelder weet niet of de jaarrekening al is vastgesteld of gedeponeerd.');
  });

  it('says that all terms are over, and what they were', () => {
    expect(message([2024], '2026-02-01')).toBe('Het resultaat van 2024 is nog niet bestemd. De termijnen voor de jaarrekening van 2024 zijn voorbij. Zonder uitstel moest ze uiterlijk 31 juli 2025 zijn vastgesteld en binnen acht dagen daarna zijn gedeponeerd bij KVK. Waren alle aandeelhouders ook bestuurder, dan was ondertekenen meestal vaststellen: deponeren was dan zonder uitstel uiterlijk 8 juni 2025 en met uitstel uiterlijk 8 november 2025. In andere gevallen was deponeren met uitstel uiterlijk 31 december 2025. Je statuten kunnen anders bepalen. Daelder weet niet of de jaarrekening al is vastgesteld of gedeponeerd.');
  });

  it('names the later years in the same notice', () => {
    expect(message([2024, 2025], '2026-02-01')).toMatch(/^Het resultaat van 2024 is nog niet bestemd\. Dat van 2025 ook niet\. De termijnen voor de jaarrekening van 2024 zijn voorbij\./);
    expect(message([2023, 2024, 2025], '2026-02-01')).toContain('Dat van 2024 en 2025 ook niet.');
  });

  it('names no year and no dates when the year is not known', () => {
    expect(message([null], '2026-02-01')).toBe('Op Onverdeeld resultaat blijft een bedrag staan dat bij geen jaar in de boeken past. Daelder kan daarom niet zien van welk jaar er nog een resultaat moet worden bestemd, en noemt geen termijnen voor de jaarrekening.');
  });
});
