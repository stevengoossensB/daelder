import { describe, expect, it } from 'vitest';
import { type QuarterBooks } from './quarter-state';
import { outsideReturn, ownVatInImportedQuarterText, splitQuarterWarning } from './split-quarter';
import { quarterRange } from './vat-closing';

const books = (b: Partial<QuarterBooks> = {}): QuarterBooks => ({ locks: [], imports: [], start: null, vatStart: null, ...b });
const xaf = (from: string, to: string) => ({ from, to, format: 'xaf_4_0' });
const ADD_UP =
  'Tel de exacte bedragen van de twee pakketten bij elkaar op en rond daarna pas af. De btw over de dagen uit de auditfile staat nog op Te betalen btw en Te vorderen btw. Boek dat saldo met een memoriaalboeking zonder btw-codes naar Btw-afdracht, anders klopt Btw-afdracht niet met wat je betaalt.';
const outside = (year: number, q: number, b: QuarterBooks) => outsideReturn(quarterRange(year, q), b);

describe('outsideReturn', () => {
  it('is the imported part of a quarter', () => {
    const b = books({ imports: [xaf('2025-01-01', '2025-11-30')], start: '2025-01-01', vatStart: '2025-12-01' });
    expect(outside(2025, 4, b)).toEqual({
      reason: 'imported',
      through: '2025-11-30',
      message: `De cijfers tot en met 30-11-2025 zitten niet in deze aangifte, want die dagen komen uit de auditfile. Neem ze over uit je vorige pakket en tel ze erbij op voordat je aangifte doet, ook bij een suppletie. ${ADD_UP}`,
    });
    expect([1, 2, 3].map((q) => outside(2025, q, b))).toEqual([null, null, null]);
    expect(outside(2026, 1, b)).toBeNull();
  });

  it('is the part of a quarter before the start of the VAT in Daelder', () => {
    expect(outside(2025, 4, books({ start: '2025-11-14', vatStart: '2025-11-15' }))).toEqual({
      reason: 'before_start',
      through: '2025-11-14',
      message: 'De cijfers tot en met 14-11-2025 zitten niet in deze aangifte, want je boekhouding in Daelder begint op 15-11-2025. Had je daarvoor al btw aan te geven, neem die dan over uit je vorige pakket en tel die erbij op voordat je aangifte doet, ook bij een suppletie.',
    });
  });

  it('is nothing for a start on the first day of a quarter, without a start, and for a quarter before it', () => {
    expect(outside(2025, 4, books({ start: '2025-10-01', vatStart: '2025-10-01' }))).toBeNull();
    expect(outside(2025, 4, books())).toBeNull();
    expect(outside(2025, 3, books({ start: '2025-11-15', vatStart: '2025-11-15' }))).toBeNull();
  });

  it('is the whole of an open or closed quarter that lies before the start of the VAT in Daelder', () => {
    const early = { start: '2025-09-30', vatStart: '2025-11-15' };
    const whole = {
      reason: 'before_start',
      through: '2025-09-30',
      message: 'Dit hele kwartaal ligt voor de dag waarop je boekhouding in Daelder begint, 15-11-2025, dus de cijfers ervan zitten niet in deze aangifte. Had je toen al btw aan te geven, neem die dan over uit je vorige pakket en tel die erbij op voordat je aangifte doet, ook bij een suppletie.',
    };
    expect(outside(2025, 3, books(early))).toEqual(whole);
    expect(outside(2025, 3, books({ ...early, locks: [{ startDate: '2025-07-01', endDate: '2025-09-30' }] }))).toEqual(whole);
    expect(outside(2025, 4, books(early))).toMatchObject({ through: '2025-11-14' });
    expect(outside(2025, 2, books(early))).toBeNull();
    // A closed year has a lock over all of it, also over the quarters before the start, which have no return.
    const year = [{ startDate: '2025-01-01', endDate: '2025-12-31' }];
    expect([1, 2, 3, 4].map((q) => outside(2025, q, books({ ...early, locks: year }))?.through ?? null)).toEqual([null, null, '2025-09-30', '2025-11-14']);
  });

  it('runs to the start of the VAT in Daelder when that is later in the quarter than the end of the auditfile', () => {
    const b = (vatStart: string) => books({ imports: [xaf('2025-01-01', '2025-10-31')], start: '2025-01-01', vatStart });
    expect(outside(2025, 4, b('2025-12-15'))).toEqual({
      reason: 'imported',
      through: '2025-12-14',
      message: `De cijfers tot en met 14-12-2025 zitten niet in deze aangifte: de dagen tot en met 31-10-2025 komen uit de auditfile, en je boekhouding in Daelder begint pas op 15-12-2025. Neem ze over uit je vorige pakket en tel ze erbij op voordat je aangifte doet, ook bij een suppletie. ${ADD_UP}`,
    });
    expect(outside(2025, 4, b('2026-01-01'))).toMatchObject({ reason: 'imported', through: '2025-12-31' });
    expect(outside(2025, 4, b('2025-02-01'))).toMatchObject({ reason: 'imported', through: '2025-10-31' });
  });

  it('is the part up to the end of an auditfile that lies strictly inside the quarter', () => {
    const b = books({ imports: [xaf('2025-10-10', '2025-11-20')], start: '2025-10-10', vatStart: '2025-11-21' });
    expect(outside(2025, 4, b)).toMatchObject({ reason: 'imported', through: '2025-11-20' });
    expect(outside(2025, 3, b)).toBeNull();
  });

  it('is nothing for a quarter that was filed with the previous package, also when Daelder has the VAT from a day in it', () => {
    const b = books({ imports: [xaf('2025-02-15', '2025-11-30')], start: '2025-01-10', vatStart: '2025-01-10' });
    expect([1, 2, 3].map((q) => outside(2025, q, b))).toEqual([null, null, null]);
  });
});

describe('ownVatInImportedQuarterText', () => {
  const rest = 'Het kwartaal is met je vorige pakket aangegeven, dus deze btw zit in geen aangifte van Daelder. Verbeter die aangifte zelf: tot en met EUR 1.000 tel je het bedrag bij je volgende aangifte op, daarboven doe je een suppletie. Boek het bedrag daarna met een memoriaalboeking zonder btw-codes naar Btw-afdracht.';
  it.each([
    [1, -21000, `In dit kwartaal staat 1 boeking van jezelf met btw, per saldo EUR 210,00 terug. ${rest}`],
    [2, 1050000, `In dit kwartaal staan 2 boekingen van jezelf met btw, per saldo EUR 10.500,00 te betalen. ${rest}`],
    [2, 0, 'In dit kwartaal staan 2 boekingen van jezelf met btw, per saldo geen btw. Het kwartaal is met je vorige pakket aangegeven, dus deze boekingen zitten in geen aangifte van Daelder. Kijk na of die aangifte daardoor verandert, en verbeter haar dan zelf.'],
    [1, 0, 'In dit kwartaal staat 1 boeking van jezelf met btw, per saldo geen btw. Het kwartaal is met je vorige pakket aangegeven, dus deze boeking zit in geen aangifte van Daelder. Kijk na of die aangifte daardoor verandert, en verbeter haar dan zelf.'],
  ])('%i with %i cents', (count, netVatCents, text) => expect(ownVatInImportedQuarterText({ count, netVatCents })).toBe(text));
});

describe('splitQuarterWarning', () => {
  it('says that the return comes from two packages when the auditfile stops inside a quarter', () => {
    expect(splitQuarterWarning('2025-11-30')).toBe(
      'De auditfile loopt tot en met 30-11-2025, en dat is niet de laatste dag van een btw-kwartaal. De aangifte over kwartaal 4 van 2025 stel je daarom samen uit twee pakketten: tot en met 30-11-2025 uit je vorige pakket, vanaf 01-12-2025 uit Daelder.',
    );
    expect(splitQuarterWarning('2025-12-31')).toBeNull();
    expect(splitQuarterWarning('2025-09-30')).toBeNull();
  });
});
