import { describe, expect, it } from 'vitest';
import { reverseLines } from './journal';
import { quarterRange } from './vat-closing';
import {
  correctableThrough,
  correctionTerm,
  correctionVatDate,
  correctionVerdict,
  icpCorrections,
  icpReturn,
  interestFreeThrough,
  isCorrectable,
  joiningQuarter,
  openCorrectionsText,
  rubric3bOfQuarter,
  rubricEffectText,
  supplementDueDate,
  vatCalendar,
} from './vat-correction';
import { type RubricLine } from './vat-report';

/** Lines as the journal holds them: positive is debit. */
const sale = (vat: number, base = 0): RubricLine[] => [
  { amountCents: -base, vatRubric: '1a', vatComponent: 'base' },
  { amountCents: -vat, vatRubric: '1a', vatComponent: 'vat' },
];
const purchase = (vat: number): RubricLine[] => [{ amountCents: vat, vatRubric: '5b', vatComponent: 'vat' }];
const euService = (base: number): RubricLine[] => [{ amountCents: -base, vatRubric: '3b', vatComponent: 'base' }];
const reverseCharge = (base: number, vat: number): RubricLine[] => [
  { amountCents: base, vatRubric: '4b', vatComponent: 'base' },
  { amountCents: -vat, vatRubric: '4b', vatComponent: 'vat' },
  { amountCents: vat, vatRubric: '5b', vatComponent: 'vat' },
];

describe('correctionVatDate (B250: always in the first quarter without a return)', () => {
  it.each([
    ['2026-02-12', '2026-07-01', 'earlier: the first day'],
    ['2026-06-30', '2026-07-01', 'the day before: the first day'],
    ['2026-07-01', '2026-07-01', 'the first day itself'],
    ['2026-08-15', '2026-08-15', 'in the quarter: the booking date'],
    ['2026-09-30', '2026-09-30', 'the last day itself'],
    ['2026-10-01', '2026-09-30', 'later: the last day'],
  ])('%s -> %s (%s)', (bookingDate, expected) => {
    expect(correctionVatDate(bookingDate, quarterRange(2026, 3))).toBe(expected);
  });
});

describe('time limits (B250, B252)', () => {
  it('a quarter can be corrected through the fifth year after its own year', () => {
    expect(correctableThrough('2024-03-31')).toBe('2029-12-31');
    expect(correctableThrough('2024-12-31')).toBe('2029-12-31');
    expect(isCorrectable('2024-03-31', '2029-12-31')).toBe(true);
    expect(isCorrectable('2024-03-31', '2030-01-01')).toBe(false);
  });

  it('a supplement is due eight weeks after the first open correction was booked', () => {
    expect(supplementDueDate('2027-01-15')).toBe('2027-03-12');
    expect(supplementDueDate('2026-12-31')).toBe('2027-02-25');
    expect(supplementDueDate('2028-01-31')).toBe('2028-03-27');
  });

  it('no interest through 31 March of the year after', () => {
    expect(interestFreeThrough('2026-03-31')).toBe('2027-03-31');
    expect(interestFreeThrough('2026-12-31')).toBe('2027-03-31');
  });
});

describe('correctionVerdict (B251: EUR 1,000 per corrected quarter, net)', () => {
  it.each([
    { name: 'EUR 999.99 to pay', lines: sale(99999, 476186), net: 99999, verdict: 'may_join' },
    { name: 'EUR 1,000.00 to pay', lines: sale(100000, 476190), net: 100000, verdict: 'may_join' },
    { name: 'EUR 1,000.01 to pay', lines: sale(100001, 476195), net: 100001, verdict: 'supplement' },
    { name: 'EUR 999.99 back', lines: purchase(99999), net: -99999, verdict: 'may_join' },
    { name: 'EUR 1,000.00 back', lines: purchase(100000), net: -100000, verdict: 'may_join' },
    { name: 'EUR 1,000.01 back', lines: purchase(100001), net: -100001, verdict: 'supplement' },
    { name: 'EUR 1,500 more due and EUR 800 more input VAT is EUR 700', lines: [...sale(150000, 714286), ...purchase(80000)], net: 70000, verdict: 'may_join' },
    { name: 'due and input VAT that net to EUR 1,000.00', lines: [...sale(150000, 714286), ...purchase(50000)], net: 100000, verdict: 'may_join' },
    { name: 'due and input VAT that net to EUR 1,000.01', lines: [...sale(150000, 714286), ...purchase(49999)], net: 100001, verdict: 'supplement' },
    { name: 'due and input VAT that net to EUR 1,000.01 back', lines: [...sale(50000, 238095), ...purchase(150001)], net: -100001, verdict: 'supplement' },
    { name: 'two corrections of EUR 900 count together', lines: [...sale(90000, 428571), ...sale(90000, 428571)], net: 180000, verdict: 'supplement' },
    { name: 'a large one brought under the limit by a later one', lines: [...sale(180000, 857143), ...sale(-90000, -428571)], net: 90000, verdict: 'may_join' },
    { name: 'a reverse-charge purchase nets to zero but has amounts', lines: reverseCharge(1000000, 210000), net: 0, verdict: 'may_join' },
    { name: 'a base without VAT has an amount', lines: [{ amountCents: -5000, vatRubric: '1e', vatComponent: 'base' }], net: 0, verdict: 'may_join' },
    { name: 'only 3b', lines: euService(500000), net: 0, verdict: 'nothing_to_declare' },
    { name: '3b next to VAT', lines: [...euService(500000), ...purchase(8400)], net: -8400, verdict: 'may_join' },
    { name: 'a correction with its reversal', lines: [...sale(210000, 1000000), ...sale(-210000, -1000000)], net: 0, verdict: 'nothing_to_declare' },
    { name: 'no lines', lines: [], net: 0, verdict: 'nothing_to_declare' },
  ] as { name: string; lines: RubricLine[]; net: number; verdict: string }[])('$name: $verdict', ({ lines, net, verdict }) => {
    expect(correctionVerdict(lines)).toEqual({ netVatCents: net, verdict });
  });

  it('a reversal made from the journal lines cancels the correction', () => {
    const lines = [
      { accountId: 'other', amountCents: 40000 },
      { accountId: 'R1400', amountCents: 8400, vatCode: 'I21', vatRubric: '5b', vatComponent: 'vat' },
      { accountId: 'bank', amountCents: -48400 },
    ] as const;
    expect(correctionVerdict(lines)).toEqual({ netVatCents: -8400, verdict: 'may_join' });
    expect(correctionVerdict([...lines, ...reverseLines(lines)])).toEqual({ netVatCents: 0, verdict: 'nothing_to_declare' });
  });
});

describe('rubric3bOfQuarter (B253: the amount for the letter)', () => {
  it('is the filed base plus every 3b correction; other rubrics do not count', () => {
    expect(rubric3bOfQuarter(500000, [])).toBe(500000);
    expect(rubric3bOfQuarter(500000, [...euService(120050), ...euService(-20000), ...sale(2100, 10000)])).toBe(600050);
    expect(rubric3bOfQuarter(0, euService(-40000))).toBe(-40000);
  });
});

describe('icpCorrections (B253: rubric 2a of the ICP return)', () => {
  const customer = (vatId: string | null, name: string, contactId: string, countryCode = 'DE') => ({ vatId, name, contactId, countryCode });
  const l3b = (reported: number, periodStart: string, c: ReturnType<typeof customer> | null) => ({ amountCents: -reported, vatRubric: '3b', vatComponent: 'base', customer: c, periodStart }) as const;
  const de = customer('DE 123.456.789', 'Kunde GmbH', 'c1');
  const be = customer('BE0123456789', 'Klant BVBA', 'c2', 'BE');

  it('per corrected quarter and VAT id, with the sign, oldest quarter first', () => {
    const rows = icpCorrections([
      l3b(30000, '2026-04-01', de),
      l3b(-20000, '2026-01-01', de),
      l3b(50000, '2026-01-01', be),
      l3b(-5000, '2026-01-01', customer('DE123456789', 'Kunde GmbH', 'c1')),
    ]);
    expect(rows).toEqual([
      { year: 2026, quarter: 1, periodStart: '2026-01-01', vatId: 'BE0123456789', countryCode: 'BE', name: 'Klant BVBA', contactId: 'c2', servicesCents: 50000 },
      { year: 2026, quarter: 1, periodStart: '2026-01-01', vatId: 'DE123456789', countryCode: 'DE', name: 'Kunde GmbH', contactId: 'c1', servicesCents: -25000 },
      { year: 2026, quarter: 2, periodStart: '2026-04-01', vatId: 'DE123456789', countryCode: 'DE', name: 'Kunde GmbH', contactId: 'c1', servicesCents: 30000 },
    ]);
  });

  it('a wrong VAT id gives a minus for the one and a plus for the other', () => {
    expect(icpCorrections([l3b(-10000, '2026-01-01', de), l3b(10000, '2026-01-01', be)]).map((r) => [r.vatId, r.servicesCents])).toEqual([
      ['BE0123456789', 10000],
      ['DE123456789', -10000],
    ]);
  });

  it('a correction with its reversal gives no line', () => {
    expect(icpCorrections([l3b(10000, '2026-01-01', de), l3b(-10000, '2026-01-01', de)])).toEqual([]);
  });

  it('the same customer in two quarters is not netted', () => {
    expect(icpCorrections([l3b(10000, '2026-01-01', de), l3b(-10000, '2026-04-01', de)]).map((r) => r.servicesCents)).toEqual([10000, -10000]);
  });

  it('a customer without a VAT id stays visible, and other rubrics are left out', () => {
    const rows = icpCorrections([l3b(10000, '2026-01-01', null), { amountCents: -2100, vatRubric: '1a', vatComponent: 'vat', customer: de, periodStart: '2026-01-01' }]);
    expect(rows).toEqual([{ year: 2026, quarter: 1, periodStart: '2026-01-01', vatId: null, countryCode: null, name: null, contactId: null, servicesCents: 10000 }]);
  });
});

describe('icpReturn (B253: the list of a period with the lines for rubric 2a)', () => {
  const customer = { vatId: 'DE123456789', name: 'Kunde GmbH', contactId: 'c1', countryCode: 'DE' };
  const l3b = (reported: number, vatDate: string, periodStart: string | null, countsFrom = vatDate) =>
    ({ amountCents: -reported, vatDate, vatRubric: '3b', vatComponent: 'base', customer, corrects: periodStart === null ? null : { periodStart, countsFrom } }) as const;
  const lines = [l3b(40000, '2026-07-10', null), l3b(-15000, '2026-08-01', '2026-01-01'), l3b(5000, '2026-09-30', '2026-04-01'), l3b(7000, '2026-10-01', '2026-01-01')];
  const list = (from: string, to: string) => {
    const r = icpReturn(lines, { from, to });
    return [r.items.map((i) => i.servicesCents), r.totalCents, r.corrections.map((c) => [c.quarter, c.vatId, c.servicesCents])];
  };

  it('has the corrections of the period apart, not in the total', () => {
    expect(list('2026-07-01', '2026-09-30')).toEqual([[40000], 40000, [[1, 'DE123456789', -15000], [2, 'DE123456789', 5000]]]);
    expect(list('2026-10-01', '2026-12-31')).toEqual([[], 0, [[1, 'DE123456789', 7000]]]);
    expect(list('2026-01-01', '2026-03-31')).toEqual([[], 0, []]);
  });

  it('a reversal is on the list of the correction it reverses, also when its own VAT date lies in an earlier quarter', () => {
    const pair = [l3b(1250000, '2026-08-10', '2026-01-01'), l3b(-1250000, '2026-06-30', '2026-01-01', '2026-08-10'), l3b(5000, '2026-06-30', '2026-01-01', '2026-08-10')];
    const of = (from: string, to: string) => icpReturn(pair, { from, to }).corrections.map((c) => [c.quarter, c.servicesCents]);
    expect([of('2026-04-01', '2026-06-30'), of('2026-07-01', '2026-09-30')]).toEqual([[], [[1, 5000]]]);
  });

  it('a correction is on the list of the day it counts from, and never on that of the quarter it corrects', () => {
    const only = (vatDate: string) => (from: string, to: string) => icpReturn([l3b(12500, vatDate, '2026-04-01')], { from, to }).corrections.map((c) => [c.quarter, c.servicesCents]);
    for (const vatDate of ['2026-07-01', '2026-08-01', '2026-09-30']) {
      expect([only(vatDate)('2026-04-01', '2026-06-30'), only(vatDate)('2026-07-01', '2026-09-30'), only(vatDate)('2026-10-01', '2026-12-31')], vatDate).toEqual([[], [[2, 12500]], []]);
    }
  });
});

describe('joiningQuarter (B251)', () => {
  it.each([
    ['in the first quarter without a return', '2026-04-01', '2026-05-10', 2],
    ['before it: left open at an earlier closing', '2026-07-01', '2026-05-10', 3],
    ['after it: an earlier quarter was reopened', '2026-04-01', '2026-08-10', 3],
    ['in the next year', '2026-10-01', '2027-01-01', 1],
  ] as const)('the last VAT date lies %s', (_n, start, countsFrom, quarter) => {
    expect(joiningQuarter({ start }, countsFrom)).toMatchObject({ quarter, year: countsFrom === '2027-01-01' ? 2027 : 2026 });
  });
});

describe('rubricEffectText', () => {
  it('names a base as turnover or as what was bought', () => {
    const text = (rubric: '1a' | '2a' | '3b' | '4a' | '4b' | '5b', baseCents: number, vatCents: number) => rubricEffectText({ rubric, baseCents, vatCents });
    expect(text('1a', 40000, 8400)).toBe('1a: omzet EUR 400,00, btw EUR 84,00');
    for (const r of ['2a', '4a', '4b'] as const) expect(text(r, 100000, 21000)).toBe(`${r}: inkoop EUR 1.000,00, btw EUR 210,00`);
    expect(text('5b', 0, 8400)).toBe('5b: btw EUR 84,00');
    expect(text('3b', 12500, 0)).toBe('3b: omzet EUR 125,00');
  });

  it('of a correction that goes along, says that 3b is not in the return but on the ICP list (B253)', () => {
    expect(rubricEffectText({ rubric: '3b', baseCents: 12500, vatCents: 0 }, '2026-08-05')).toBe('3b: omzet EUR 125,00, niet in deze aangifte maar op de ICP-lijst van Q3 2026');
    expect(rubricEffectText({ rubric: '1a', baseCents: 40000, vatCents: 8400 }, '2026-08-05')).toBe('1a: omzet EUR 400,00, btw EUR 84,00');
  });
});

const TERM_PASSED =
  'De Belastingdienst neemt correcties aan tot en met vijf jaar na het jaar van het kwartaal. Voor Q1 2026 was dat 31-12-2031, en die dag is voorbij. ' +
  'De Belastingdienst zegt niet duidelijk of een correctie dan nog mee kan in een aangifte of een suppletie. Vraag dat aan de BelastingTelefoon voordat je iets aangeeft.';
const REVERSE = ' Kan het niet meer, boek dan tegen wat hier open staat.';

describe('the term of a correction that is not declared yet (B250)', () => {
  it('says nothing up to and including the last day', () => {
    expect(correctionTerm('2026-03-31', '2031-12-31')).toEqual({ correctableThrough: '2031-12-31', termPassed: false, termNotice: null });
  });

  it('after that day says what to ask and what to do otherwise', () => {
    expect(correctionTerm('2026-03-31', '2032-01-01')).toEqual({ correctableThrough: '2031-12-31', termPassed: true, termNotice: TERM_PASSED + REVERSE });
    expect(correctionTerm('2026-03-31', '2032-01-01', 'closed_supplement').termNotice).toBe(`${TERM_PASSED} Kan het niet meer, laat de suppletie dan heropenen en boek de correcties tegen.`);
  });

  it('has no notice when there is nothing left to declare', () => {
    expect(correctionTerm('2026-03-31', '2032-01-01', 'nothing')).toEqual({ correctableThrough: '2031-12-31', termPassed: true, termNotice: null });
  });
});

describe('openCorrectionsText (B256)', () => {
  const group = { year: 2026, quarter: 1, count: 1, netVatCents: -8400, verdict: 'may_join' as const, joinsQuarter: { year: 2026, quarter: 3 }, supplementDueDate: '2026-10-05', correctableThrough: '2031-12-31', termPassed: false, termNotice: null };

  it('small: the choice waits at closing', () => {
    expect(openCorrectionsText(group)).toBe('Op Q1 2026 staat 1 correctie open, per saldo EUR 84,00 terug. Bij het afsluiten van Q3 2026 kies je of die meegaat in die aangifte. Je kunt er ook een suppletie van maken.');
    expect(openCorrectionsText({ ...group, count: 2, netVatCents: 0 })).toMatch(/^Op Q1 2026 staan 2 correcties open, per saldo geen btw\. .*of die meegaan/);
  });

  it('above the limit: a supplement, with its last day', () => {
    expect(openCorrectionsText({ ...group, count: 2, netVatCents: 105000, verdict: 'supplement', joinsQuarter: null })).toBe(
      'Op Q1 2026 staan 2 correcties open, per saldo EUR 1.050,00 te betalen. Dat is meer dan EUR 1.000, dus er is een suppletie nodig: uiterlijk 05-10-2026, of eerder als je de fout eerder zag.',
    );
  });

  it('after the last day it ends with what to ask first', () => {
    const late = openCorrectionsText({ ...group, ...correctionTerm('2026-03-31', '2032-01-01') });
    expect(late).toBe(`${openCorrectionsText(group)} ${TERM_PASSED}${REVERSE}`);
  });

  it('nothing to declare: processed at the next closing', () => {
    expect(openCorrectionsText({ ...group, netVatCents: 0, verdict: 'nothing_to_declare', supplementDueDate: null })).toBe('Op Q1 2026 staat 1 correctie open, maar er verandert geen bedrag in een aangifte. Ze telt als verwerkt zodra je Q3 2026 afsluit.');
  });
});

describe('where VAT can still go (B250)', () => {
  const calendar = vatCalendar([
    { from: '', to: '2025-12-31', reason: 'voor de start' },
    { from: '2026-01-01', to: '2026-03-31', reason: 'dicht', isReturn: true },
    { from: '2026-04-01', to: '2026-06-30', reason: 'dicht', isReturn: true },
  ]);

  it('a quarter with a return takes corrections, with a VAT date after the last return', () => {
    expect([calendar.closedOn('2026-02-01'), calendar.correctionOn('2026-02-01', '2026-02-01')]).toEqual(['dicht', '2026-07-01']);
    expect(calendar.correctionOn('2026-03-31', '2026-08-12')).toBe('2026-08-12');
    expect(calendar.correctionOn('2026-04-01', '2026-11-02')).toBe('2026-09-30');
  });

  it('an open quarter and a period closed elsewhere take none', () => {
    expect([calendar.closedOn('2026-07-01'), calendar.correctionOn('2026-07-01', '2026-07-01')]).toEqual([null, null]);
    expect([calendar.closedOn('2025-11-01'), calendar.correctionOn('2025-11-01', '2026-07-01')]).toEqual(['voor de start', null]);
    expect(vatCalendar([]).correctionOn('2026-02-01', '2026-02-01')).toBeNull();
  });
});
