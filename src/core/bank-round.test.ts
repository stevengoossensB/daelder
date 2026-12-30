import { describe, expect, it } from 'vitest';
import { type RoundImport, bankRoundCalendar, checkBalance, reminderDue, updatedThrough } from './bank-round';
import { BANK_GUIDES, bankOfIban, guideFor } from './bank-guides';

const file = (periodStart: string, periodEnd: string, openingBalanceCents: number | null, closingBalanceCents: number | null): RoundImport => ({ periodStart, periodEnd, openingBalanceCents, closingBalanceCents });

describe('updatedThrough', () => {
  it('is the last day of the files, or the confirmed day when that is later', () => {
    expect(updatedThrough([], null)).toBeNull();
    expect(updatedThrough([file('2026-11-01', '2026-11-30', 0, 0), file('2026-10-01', '2026-10-31', 0, 0)], null)).toBe('2026-11-30');
    expect(updatedThrough([file('2026-11-01', '2026-11-28', 0, 0)], '2026-12-05')).toBe('2026-12-05');
    expect(updatedThrough([file('2026-11-01', '2026-12-28', 0, 0)], '2026-12-05')).toBe('2026-12-28');
    expect(updatedThrough([], '2026-12-05')).toBe('2026-12-05');
  });

  it('does not count the day of the download, or later: that day was not over', () => {
    const december = file('2026-12-01', '2026-12-31', 0, 0);
    expect(updatedThrough([{ ...december, importedOn: '2026-12-29' }], null)).toBe('2026-12-28');
    expect(updatedThrough([{ ...december, importedOn: '2027-01-04' }], null)).toBe('2026-12-31');
  });

  it('a file from before the start only gives the balance on the start date, not that day itself', () => {
    expect(updatedThrough([{ ...file('2027-01-01', '2027-01-01', 600, 600), onlyBefore: true }], null)).toBe('2026-12-31');
  });
});

describe('checkBalance', () => {
  const october = file('2026-10-01', '2026-10-31', 1000, 1500);
  const november = file('2026-11-01', '2026-11-30', 1500, 1200);
  const december = file('2026-12-01', '2026-12-28', 1200, 1210);
  const days = [
    { date: '2026-10-05', cents: 500 },
    { date: '2026-11-10', cents: -300 },
    { date: '2026-12-28', cents: 10 },
  ];

  it('connects from the oldest opening balance to the last closing balance, in any order', () => {
    const ok = { status: 'ok', date: '2026-12-28', balanceCents: 1210 };
    expect(checkBalance([october, november, december], days)).toEqual(ok);
    expect(checkBalance([december, october, november], [...days].reverse())).toEqual(ok);
    // The same file again, and a file that overlaps.
    expect(checkBalance([october, november, november, december, file('2026-10-20', '2026-11-30', 1500, 1200)], days)).toEqual(ok);
  });

  it('points at the period that is missing', () => {
    expect(checkBalance([october, december], [days[0]!, days[2]!])).toEqual({ status: 'mismatch', from: '2026-10-31', to: '2026-11-30', differenceCents: -300 });
  });

  it('days without transactions between two files are not missing', () => {
    expect(checkBalance([october, file('2026-12-01', '2026-12-28', 1500, 1510)], [days[0]!, days[2]!])).toMatchObject({ status: 'ok', balanceCents: 1510 });
  });

  it('points at the last file when only its end does not fit, and at the overlap when a later file starts inside it', () => {
    expect(checkBalance([october, november], [days[0]!])).toEqual({ status: 'mismatch', from: '2026-11-01', to: '2026-11-30', differenceCents: -300 });
    expect(checkBalance([october, file('2026-10-20', '2026-11-30', 1400, 1200)], days)).toEqual({ status: 'mismatch', from: '2026-10-01', to: '2026-10-20', differenceCents: -100 });
  });

  it('a file that was downloaded earlier on the same last day does not disturb a later one', () => {
    // At noon there was one transaction on 28 December, in the evening two.
    const noon = file('2026-12-01', '2026-12-28', 1200, 1205);
    expect(checkBalance([october, november, noon, december], days)).toMatchObject({ status: 'ok', balanceCents: 1210 });
    expect(checkBalance([october, november, december, noon], days)).toMatchObject({ status: 'ok', balanceCents: 1210 });
  });

  it('several statements of one day connect with each other, in any order and next to one of the whole day', () => {
    const morning = file('2026-11-02', '2026-11-02', 100, 150);
    const evening = file('2026-11-02', '2026-11-02', 150, 170);
    const whole = file('2026-11-02', '2026-11-02', 100, 170);
    const next = file('2026-11-03', '2026-11-30', 170, 175);
    const stored = [{ date: '2026-11-02', cents: 70 }, { date: '2026-11-04', cents: 5 }];
    for (const list of [[morning, evening], [evening, morning], [evening, whole, morning], [whole, evening, morning]]) {
      expect(checkBalance(list, stored.slice(0, 1))).toEqual({ status: 'ok', date: '2026-11-02', balanceCents: 170 });
      expect(checkBalance([next, ...list], stored)).toEqual({ status: 'ok', date: '2026-11-30', balanceCents: 175 });
    }
    // Only the evening: the morning is missing.
    expect(checkBalance([file('2026-10-01', '2026-10-31', 0, 100), evening], [{ date: '2026-10-03', cents: 100 }, { date: '2026-11-02', cents: 20 }])).toMatchObject({ status: 'mismatch', differenceCents: 50 });
  });

  it('points at a file itself when the next one connects with it but not everything of it is stored', () => {
    const january = file('2026-01-01', '2026-01-31', 10_000, 20_000);
    const february = file('2026-02-01', '2026-02-28', 20_000, 25_000);
    expect(checkBalance([january, february], [{ date: '2026-01-05', cents: 8000 }, { date: '2026-02-03', cents: 5000 }])).toEqual({ status: 'mismatch', from: '2026-01-01', to: '2026-01-31', differenceCents: 2000 });
  });

  it('is unknown without a file with balances', () => {
    expect(checkBalance([], days)).toEqual({ status: 'unknown' });
    expect(checkBalance([file('2026-10-01', '2026-10-31', null, null)], days)).toEqual({ status: 'unknown' });
    expect(checkBalance([file('2026-09-01', '2026-09-30', null, null), october], [{ date: '2026-09-04', cents: 7 }, ...days])).toMatchObject({ status: 'ok', balanceCents: 1500 });
  });
});

describe('reminderDue', () => {
  const due = (through: string | null, reminder: 'monthly' | 'quarterly' | 'off', today: string) => reminderDue({ updatedThrough: through, reminder, today });

  it('monthly: as soon as the month before is not complete', () => {
    expect(due('2026-11-29', 'monthly', '2026-12-29')).toEqual({ through: '2026-11-30', quarter: null });
    expect(due('2026-11-30', 'monthly', '2026-12-29')).toBeNull();
    expect(due('2026-12-03', 'monthly', '2026-12-31')).toBeNull();
    expect(due('2026-12-03', 'monthly', '2027-01-01')).toEqual({ through: '2026-12-31', quarter: { year: 2026, quarter: 4 } });
  });

  it('names the quarter as long as that is not complete', () => {
    expect(due('2026-09-15', 'monthly', '2026-12-02')).toEqual({ through: '2026-11-30', quarter: { year: 2026, quarter: 3 } });
    expect(due('2026-10-15', 'monthly', '2026-12-02')).toEqual({ through: '2026-11-30', quarter: null });
  });

  it('quarterly: only when the quarter before is not complete', () => {
    expect(due('2026-10-02', 'quarterly', '2026-12-29')).toBeNull();
    expect(due('2026-09-29', 'quarterly', '2026-12-29')).toEqual({ through: '2026-09-30', quarter: { year: 2026, quarter: 3 } });
    expect(due('2026-12-30', 'quarterly', '2027-02-01')).toEqual({ through: '2026-12-31', quarter: { year: 2026, quarter: 4 } });
  });

  it('never when it is off, and not for an account without a file', () => {
    expect(due('2020-01-01', 'off', '2026-12-29')).toBeNull();
    expect(due(null, 'monthly', '2026-12-29')).toBeNull();
  });
});

describe('bank guides', () => {
  it('recognises the bank from the IBAN', () => {
    expect(bankOfIban('NL02ABNA0123456789')).toBe('abnamro');
    expect(bankOfIban('nl20 ingb 0001 2345 67')).toBe('ing');
    expect(bankOfIban('NL13TEST0123456789')).toBeNull();
    // The letters are a bank code only in a Dutch IBAN.
    expect(bankOfIban('GB33INGB20201555555555')).toBeNull();
    expect(bankOfIban('')).toBeNull();
  });

  it('every guide fills in the first day, and has a safe link to the bank', () => {
    for (const id of [...Object.keys(BANK_GUIDES), null] as Parameters<typeof guideFor>[0][]) {
      const g = guideFor(id, '2026-12-03');
      expect(g.steps.length).toBeGreaterThan(1);
      expect(g.steps.join(' ')).not.toMatch(/[{}]/);
      if (g.url) expect(g.url).toMatch(/^https:\/\//);
      if (g.readable) expect(g.steps.join(' '), String(id)).toContain('3 december 2026');
      expect(guideFor(id, null).steps.join(' ')).not.toMatch(/[{}]|null/);
    }
    expect(guideFor('bunq', null).readable).toBe(false);
  });
});

describe('bankRoundCalendar', () => {
  const ics = (reminder: 'monthly' | 'quarterly', today: string) => bankRoundCalendar({ reminder, today, url: 'https://boek.example.nl/bank/bijwerken', uid: 'abc@daelder', stamp: new Date('2026-12-29T10:00:00Z') });

  it('repeats on the first of every month, from the next one', () => {
    const text = ics('monthly', '2026-12-29');
    expect(text).toContain('DTSTART;VALUE=DATE:20270101\r\n');
    expect(text).toContain('RRULE:FREQ=MONTHLY;BYMONTHDAY=1\r\n');
    expect(text).toContain('DTSTAMP:20261229T100000Z\r\n');
    expect(text).toContain('URL:https://boek.example.nl/bank/bijwerken\r\n');
    expect(text.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
    for (const line of text.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
  });

  it('or on the first day after every quarter', () => {
    expect(ics('quarterly', '2026-12-29')).toContain('DTSTART;VALUE=DATE:20270101\r\nRRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=1\r\n');
    expect(ics('quarterly', '2027-01-01')).toContain('DTSTART;VALUE=DATE:20270401\r\n');
  });

  it('folds a long address', () => {
    const url = `https://boek.example.nl/${'a'.repeat(200)}`;
    const text = bankRoundCalendar({ reminder: 'monthly', today: '2026-12-29', url, uid: 'x', stamp: new Date(0) });
    expect(text.replace(/\r\n /g, '')).toContain(`URL:${url}\r\n`);
    for (const line of text.split('\r\n')) expect(line.length).toBeLessThanOrEqual(75);
  });
});
