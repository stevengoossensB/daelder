import { describe, expect, it } from 'vitest';
import { type RoundImport, bankBalanceOn, bankRoundCalendar, checkBalance, compareWithLedger, ledgerAdvice, reminderDue, updatedThrough } from './bank-round';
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

describe('bankBalanceOn', () => {
  const october = file('2026-10-01', '2026-10-31', 1000, 1500);
  const november = file('2026-11-01', '2026-11-30', 1500, 1200);
  const december = file('2026-12-01', '2026-12-28', 1200, 1210);
  const days = [
    { date: '2026-10-05', cents: 500 },
    { date: '2026-11-10', cents: -300 },
    { date: '2026-12-28', cents: 10 },
  ];

  it('gives the balance at the end of a day, from the day before the first file through the last day of the last one', () => {
    const on = (date: string) => bankBalanceOn([november, october, december], days, date);
    expect(['2026-09-30', '2026-10-01', '2026-10-05', '2026-10-31', '2026-11-30', '2026-12-28'].map(on)).toEqual([1000, 1000, 1500, 1500, 1200, 1210]);
    expect(on('2026-09-29')).toBeNull();
    expect(on('2026-12-29')).toBeNull();
  });

  it('is unknown from where the files do not connect, and still known before that', () => {
    // November is missing.
    const gap = [october, december];
    const stored = [days[0]!, days[2]!];
    expect(bankBalanceOn(gap, stored, '2026-10-31')).toBe(1500);
    for (const date of ['2026-11-01', '2026-11-30', '2026-12-28']) expect(bankBalanceOn(gap, stored, date), date).toBeNull();
    // Not everything of November is stored: known through October.
    expect(bankBalanceOn([october, november], [days[0]!], '2026-10-31')).toBe(1500);
    expect(bankBalanceOn([october, november], [days[0]!], '2026-11-01')).toBeNull();
    // Of the first file itself: only the balance it opens with.
    expect(bankBalanceOn([october], [], '2026-09-30')).toBe(1000);
    expect(bankBalanceOn([october], [], '2026-10-01')).toBeNull();
  });

  it('a gap after a file of one day leaves that day known', () => {
    const day = file('2026-10-31', '2026-10-31', 1000, 1500);
    expect(bankBalanceOn([day, december], [{ date: '2026-10-31', cents: 500 }], '2026-10-31')).toBe(1500);
    expect(bankBalanceOn([day, december], [{ date: '2026-10-31', cents: 500 }], '2026-11-01')).toBeNull();
    // Not everything of that day is stored.
    expect(bankBalanceOn([day], [], '2026-10-31')).toBeNull();
  });

  it('days without a file in between are known when the balances connect', () => {
    expect(bankBalanceOn([october, file('2026-12-01', '2026-12-28', 1500, 1510)], [days[0]!, days[2]!], '2026-11-15')).toBe(1500);
  });

  it('a file that opens where another one ends does not vouch for what is before it', () => {
    // The payment of 10 February is stored twice. The file from 15 April goes on from the first one, on a day without
    // transactions, so its opening balance is not compared: the first file is only proven up to the file of February.
    const first = file('2026-01-01', '2026-04-15', 100_000, 97_500);
    const february = file('2026-02-01', '2026-02-28', 100_000, 97_500);
    const next = file('2026-04-15', '2026-06-30', 97_500, 107_500);
    const stored = [{ date: '2026-02-10', cents: -5000 }, { date: '2026-05-20', cents: 10_000 }];
    expect(checkBalance([first, february, next], stored)).toEqual({ status: 'mismatch', from: '2026-02-01', to: '2026-06-30', differenceCents: 2500 });
    expect(bankBalanceOn([first, february, next], stored, '2026-01-31')).toBe(100_000);
    for (const date of ['2026-02-01', '2026-03-31', '2026-04-14', '2026-06-30']) expect(bankBalanceOn([first, february, next], stored, date), date).toBeNull();
    // Without the file of February only the balance the first file opens with is sure.
    expect(checkBalance([first, next], stored)).toEqual({ status: 'mismatch', from: '2026-01-01', to: '2026-06-30', differenceCents: 2500 });
    expect(bankBalanceOn([first, next], stored, '2025-12-31')).toBe(100_000);
    expect(bankBalanceOn([first, next], stored, '2026-03-31')).toBeNull();
    // The same for a transaction that is missing.
    expect(bankBalanceOn([first, next], [{ date: '2026-05-20', cents: 10_000 }], '2026-03-31')).toBeNull();
    // With the right transactions the same files connect, and the balance is known on every day.
    const right = [{ date: '2026-02-10', cents: -2500 }, { date: '2026-05-20', cents: 10_000 }];
    expect(['2026-03-31', '2026-04-15', '2026-06-30'].map((date) => bankBalanceOn([first, february, next], right, date))).toEqual([97_500, 97_500, 107_500]);
    // Something missing after the file that goes on leaves everything before it known.
    expect(checkBalance([first, next], [right[0]!])).toEqual({ status: 'mismatch', from: '2026-04-15', to: '2026-06-30', differenceCents: 10_000 });
    expect(bankBalanceOn([first, next], [right[0]!], '2026-03-31')).toBe(97_500);
  });

  it('a file inside another one narrows down where something is wrong', () => {
    // Something of March is missing; the file of February shows that January is right.
    const quarter = file('2026-01-01', '2026-03-31', 1000, 1300);
    const february = file('2026-02-01', '2026-02-28', 1100, 1100);
    const stored = [{ date: '2026-01-10', cents: 100 }];
    expect(checkBalance([quarter, february], stored)).toEqual({ status: 'mismatch', from: '2026-02-01', to: '2026-03-31', differenceCents: 200 });
    expect(bankBalanceOn([quarter, february], stored, '2026-01-31')).toBe(1100);
    expect(bankBalanceOn([quarter, february], stored, '2026-02-01')).toBeNull();
  });

  it('is unknown without a file with balances', () => {
    expect(bankBalanceOn([], days, '2026-10-31')).toBeNull();
    expect(bankBalanceOn([file('2026-10-01', '2026-10-31', null, null)], days, '2026-10-31')).toBeNull();
  });
});

describe('compareWithLedger', () => {
  const imports = [file('2026-01-01', '2026-01-31', 10_000, 12_500)];
  const days = [
    { date: '2026-01-05', cents: 3000, unbookedCents: 0 },
    { date: '2026-01-20', cents: -500, unbookedCents: 0 },
  ];
  const booked = [{ date: '2026-01-05', cents: 3000 }, { date: '2026-01-20', cents: -500 }];
  const opening = { date: '2026-01-01', cents: 10_000 };
  const base = { imports, days, ledger: [...booked, opening], date: '2026-01-31', startedOn: '2026-01-01' };

  it('agrees with a right opening balance, on every day', () => {
    expect(compareWithLedger(base)).toEqual({ date: '2026-01-31', bankCents: 12_500, ledgerCents: 12_500, unbookedCents: 0, differenceCents: 0, since: null, firstDay: null });
    expect(compareWithLedger({ ...base, date: '2026-01-05' })).toMatchObject({ bankCents: 13_000, ledgerCents: 13_000, differenceCents: 0 });
  });

  it('without an opening balance the difference is there from the first day', () => {
    expect(compareWithLedger({ ...base, ledger: booked, startedOn: null })).toEqual({ date: '2026-01-31', bankCents: 12_500, ledgerCents: 2500, unbookedCents: 0, differenceCents: 10_000, since: 'start', firstDay: '2026-01-01' });
  });

  it('what is not booked yet is no difference', () => {
    const open = days.map((d) => ({ ...d, unbookedCents: d.cents }));
    expect(compareWithLedger({ ...base, days: open, ledger: [opening] })).toMatchObject({ ledgerCents: 10_000, unbookedCents: 2500, differenceCents: 0 });
    // Only up to the day itself.
    expect(compareWithLedger({ ...base, days: open, ledger: [opening], date: '2026-01-05' })).toMatchObject({ unbookedCents: 3000, differenceCents: 0 });
  });

  it('a transaction from before the opening balance is in that balance, booked or not', () => {
    const december = { date: '2025-12-10', cents: 400, unbookedCents: 400 };
    const input = { ...base, imports: [file('2025-12-01', '2026-01-31', 9600, 12_500)], days: [december, ...days] };
    expect(compareWithLedger(input)).toMatchObject({ unbookedCents: 0, differenceCents: 0 });
    // A wrong opening balance shows from the day it was booked, not from the first file.
    expect(compareWithLedger({ ...input, ledger: [...booked, { ...opening, cents: 9000 }] })).toMatchObject({ differenceCents: 1000, since: 'start', firstDay: '2026-01-01' });
  });

  it('tells a difference that arose later from one at the start', () => {
    expect(compareWithLedger({ ...base, ledger: [...booked, opening, { date: '2026-01-20', cents: -500 }] })).toMatchObject({ differenceCents: 500, since: 'later', firstDay: '2026-01-01' });
  });

  it('says nothing about a day that a later file does not prove, even when the ledger has the same mistake', () => {
    // Stored twice and booked twice: the ledger agrees with what is stored, not with the bank.
    const imports = [file('2026-01-01', '2026-04-15', 100_000, 97_500), file('2026-04-15', '2026-06-30', 97_500, 107_500)];
    const days = [{ date: '2026-02-10', cents: -5000, unbookedCents: 0 }, { date: '2026-05-20', cents: 10_000, unbookedCents: 0 }];
    const ledger = [{ date: '2026-01-01', cents: 100_000 }, { date: '2026-02-10', cents: -5000 }, { date: '2026-05-20', cents: 10_000 }];
    expect(compareWithLedger({ imports, days, ledger, date: '2026-03-31', startedOn: '2026-01-01' })).toMatchObject({ bankCents: null, differenceCents: null, since: null });
  });

  it('without a balance of the bank there is only the ledger', () => {
    expect(compareWithLedger({ ...base, imports: [] })).toEqual({ date: '2026-01-31', bankCents: null, ledgerCents: 12_500, unbookedCents: 0, differenceCents: null, since: null, firstDay: null });
  });
});

// Two files that each hold a part of the same day (B246). A payment that is equal to one of the other file is taken for
// the same one when it is read, and is then missing from what is stored. The closing balance of the first file still fits.
describe('files that each hold a part of a day', () => {
  const DAY = '2026-11-02';
  const part = (opening: number, closing: number) => file(DAY, DAY, opening, closing);
  const stored = (...cents: number[]) => [{ date: DAY, cents: cents.reduce((a, c) => a + c, 0) }];
  const morning = part(1000, 950);
  const evening = part(950, 900);

  it('a payment that is missing does not show on the day itself, and does with a file of a later day', () => {
    const later = file('2026-11-03', '2026-11-30', 900, 900);
    for (const parts of [[morning, evening], [evening, morning]]) {
      expect(checkBalance(parts, stored(-50))).toEqual({ status: 'ok', date: DAY, balanceCents: 950 });
      expect(checkBalance([...parts, later], stored(-50))).toEqual({ status: 'mismatch', from: DAY, to: DAY, differenceCents: -50 });
      expect(checkBalance([...parts, later], stored(-50, -50))).toEqual({ status: 'ok', date: '2026-11-30', balanceCents: 900 });
    }
  });

  it('two different amounts, or everything stored, connect', () => {
    expect(checkBalance([morning, part(950, 880)], stored(-50, -70))).toEqual({ status: 'ok', date: DAY, balanceCents: 880 });
    expect(checkBalance([morning, evening], stored(-50, -50))).toEqual({ status: 'ok', date: DAY, balanceCents: 900 });
  });

  it('a balance that comes back to an earlier value of the day: complete files connect', () => {
    // 1,000 -> 1,030 -> 980 -> 1,030: the whole day, and the statement of only the second transaction.
    const files = [part(100_000, 103_000), part(103_000, 98_000)];
    const days = stored(3000, -5000, 5000);
    for (const list of [files, [...files].reverse()]) {
      expect(checkBalance(list, days)).toEqual({ status: 'ok', date: DAY, balanceCents: 103_000 });
      expect(bankBalanceOn(list, days, DAY)).toBe(103_000);
      const ledger = [{ date: '2026-01-01', cents: 100_000 }, ...days];
      expect(compareWithLedger({ imports: list, days: [{ ...days[0]!, unbookedCents: 0 }], ledger, date: DAY, startedOn: '2026-01-01' })).toMatchObject({ bankCents: 103_000, differenceCents: 0 });
    }
  });
});

describe('ledgerAdvice', () => {
  it('points at the opening balance as long as that can be filled in', () => {
    const advice = ledgerAdvice({ since: 'start', firstDay: '2026-01-01', startedOn: null });
    expect(advice).toContain('op 1 januari 2026 al');
    expect(advice).toContain('Instellingen, Boekhouding importeren');
  });

  it('says that a starting balance cannot be changed any more, and asks for earlier files when they can be missing', () => {
    const atStart = ledgerAdvice({ since: 'start', firstDay: '2026-01-01', startedOn: '2026-01-01' });
    expect(atStart).toContain('kan niet meer worden gewijzigd in de app');
    expect(atStart).not.toMatch(/Instellingen|bankbestanden/);
    const afterStart = ledgerAdvice({ since: 'start', firstDay: '2026-02-01', startedOn: '2026-01-01' });
    expect(afterStart).toContain('kan niet meer worden gewijzigd in de app');
    expect(afterStart).toContain('Lees eerst de eerdere bankbestanden in');
  });

  it('later: look for a double transaction', () => {
    expect(ledgerAdvice({ since: 'later', firstDay: '2026-01-01', startedOn: null })).toMatch(/1 januari 2026 klopte het nog.*dubbel/);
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
      expect(g.steps.join(' '), String(id)).toContain('3 december 2026');
      expect(guideFor(id, null).steps.join(' ')).not.toMatch(/[{}]|null/);
    }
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
