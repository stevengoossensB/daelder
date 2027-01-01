import { describe, expect, it } from 'vitest';
import { type ReversibleEntry, entryReversal } from './reversal';

// B242: the reversal of a purchase or a memoriaal entry takes its VAT out of the return it was in, as long as that is possible.
// B254: when that return is closed in the app, the reversal is a correction on a closed quarter.

const TODAY = '2026-04-05';
const CLOSED = 'de btw van die periode is al afgesloten';
/** Closed up to and including a date, for entries and for VAT. */
const closed = ({ entries = '', vat = '' }: { entries?: string; vat?: string } = {}) => ({ entriesOn: (d: string) => d <= entries, vatOn: (d: string) => (d <= vat ? CLOSED : null) });
const goods: ReversibleEntry = { date: '2026-03-20', vatDate: '2026-03-20', vat: 'return' };
/** Invoiced on 2 April, delivered on 31 March: the VAT follows the delivery date (B166). */
const service: ReversibleEntry = { date: '2026-04-02', vatDate: '2026-03-31', vat: 'return' };

describe('the date and VAT date of a reversal', () => {
  it('are those of the booking while its period is open', () => {
    expect(entryReversal(goods, closed(), TODAY, 'stuk')).toEqual({ date: '2026-03-20', vatDate: '2026-03-20', correctsQuarter: null, notice: null });
    expect(entryReversal(service, closed(), TODAY, 'stuk')).toEqual({ date: '2026-04-02', vatDate: '2026-03-31', correctsQuarter: null, notice: null });
  });

  it('with the VAT closed without a return in the app: today, no VAT date of its own, and what that means', () => {
    const r = entryReversal(goods, closed({ vat: '2026-03-31' }), TODAY, 'stuk');
    expect(r).toMatchObject({ date: TODAY, vatDate: null });
    expect(r.notice).toBe(
      'De btw van dit stuk hoort bij het eerste kwartaal van 2026, maar de btw van die periode is al afgesloten. De tegenboeking haalt de btw daarom uit het kwartaal waarin je tegenboekt. ' +
        'Dat mag als de correctie over het eerste kwartaal van 2026 in totaal hooguit EUR 1.000 is. Is het meer, dan is een suppletie bij de Belastingdienst nodig. Daelder maakt die alleen over een kwartaal waarvan de aangifte in Daelder is afgesloten.',
    );
  });

  it('a service delivered in a closed quarter keeps the date of the booking, which is in an open one', () => {
    expect(entryReversal(service, closed({ vat: '2026-03-31' }), TODAY, 'stuk')).toMatchObject({ date: '2026-04-02', vatDate: null, notice: expect.stringContaining('het eerste kwartaal van 2026') });
  });

  it('a closed year takes no entry, but its VAT can still be open', () => {
    const booked: ReversibleEntry = { date: '2025-12-30', vatDate: '2026-01-10', vat: 'return' };
    expect(entryReversal(booked, closed({ entries: '2025-12-31', vat: '2025-12-31' }), TODAY, 'stuk')).toEqual({ date: TODAY, vatDate: '2026-01-10', correctsQuarter: null, notice: null });
  });

  it('without VAT a closed VAT quarter does not matter', () => {
    const booked: ReversibleEntry = { ...goods, vat: 'none' };
    expect(entryReversal(booked, closed({ vat: '2026-03-31' }), TODAY, 'stuk')).toEqual({ date: '2026-03-20', vatDate: null, correctsQuarter: null, notice: null });
    expect(entryReversal(booked, closed({ entries: '2026-03-31', vat: '2026-03-31' }), TODAY, 'stuk')).toEqual({ date: TODAY, vatDate: null, correctsQuarter: null, notice: null });
  });

  it('is never before the booking', () => {
    expect(entryReversal({ date: '2026-05-01', vatDate: '2026-03-31', vat: 'return' }, closed({ vat: '2026-05-31' }), TODAY, 'stuk').date).toBe('2026-05-01');
  });

  it('a VAT transfer has no VAT for a return, but a closed VAT quarter does not take it either', () => {
    const transfer: ReversibleEntry = { ...goods, vat: 'accounts' };
    expect(entryReversal(transfer, closed(), TODAY, 'boeking')).toEqual({ date: '2026-03-20', vatDate: null, correctsQuarter: null, notice: null });
    expect(entryReversal(transfer, closed({ vat: '2026-03-31' }), TODAY, 'boeking')).toEqual({ date: TODAY, vatDate: null, correctsQuarter: null, notice: null });
  });

  it('names what is reversed', () => {
    const notice = (what: 'stuk' | 'boeking') => entryReversal(goods, closed({ vat: '2026-03-31' }), TODAY, what).notice!;
    expect(notice('boeking')).toMatch(/^De btw van deze boeking hoort bij het eerste kwartaal van 2026, maar /);
    expect(notice('stuk').slice('De btw van dit stuk'.length)).toBe(notice('boeking').slice('De btw van deze boeking'.length));
  });
});

describe('a reversal that corrects a closed quarter (B254)', () => {
  const Q1 = { year: 2026, quarter: 1 };
  const Q2 = { start: '2026-04-01', end: '2026-06-30' };
  const Q3 = { start: '2026-07-01', end: '2026-09-30' };
  const on = (quarter: { year: number; quarter: number }, firstQuarterWithoutReturn: { start: string; end: string }, open = false) => ({ quarter, open, firstQuarterWithoutReturn });

  it('keeps the date it had before, takes a VAT date in the first quarter without a return, and says so', () => {
    const r = entryReversal({ ...goods, corrects: on(Q1, Q2) }, closed({ vat: '2026-03-31' }), TODAY, 'stuk');
    expect(r).toEqual({
      date: TODAY,
      vatDate: TODAY,
      correctsQuarter: Q1,
      notice:
        'De btw van dit stuk zit in de afgesloten aangifte over het eerste kwartaal van 2026. De tegenboeking wordt een correctie op die aangifte. ' +
        'Of die mee kan in de volgende aangifte of dat er een suppletie nodig is, blijkt bij het afsluiten van het kwartaal.',
    });
    expect(entryReversal({ ...service, corrects: on(Q1, Q2) }, closed({ vat: '2026-03-31' }), TODAY, 'stuk')).toMatchObject({ date: '2026-04-02', vatDate: '2026-04-02', correctsQuarter: Q1 });
    // Later quarters can be closed too: the VAT date never lies in one of them.
    expect(entryReversal({ ...service, corrects: on(Q1, Q3) }, closed({ vat: '2026-06-30' }), '2026-08-01', 'stuk')).toMatchObject({ date: '2026-08-01', vatDate: '2026-08-01' });
    expect(entryReversal({ ...goods, corrects: on(Q1, Q2) }, closed({ vat: '2026-03-31' }), '2026-08-01', 'stuk')).toMatchObject({ date: '2026-08-01', vatDate: '2026-06-30' });
  });

  it('of a correction that is still open cancels it out, on its own date while that is open', () => {
    const correction: ReversibleEntry = { date: '2026-03-20', vatDate: '2026-04-01', vat: 'return', corrects: on(Q1, Q2, true) };
    expect(entryReversal(correction, closed({ vat: '2026-03-31' }), TODAY, 'boeking')).toEqual({
      date: '2026-03-20',
      vatDate: '2026-04-01',
      correctsQuarter: Q1,
      notice: 'Deze boeking is een correctie op de aangifte over het eerste kwartaal van 2026, en staat nog in geen aangifte of suppletie. De tegenboeking wordt ook een correctie op die aangifte. Samen heffen ze elkaar op.',
    });
  });

  it('of a correction that went along in a later return corrects that one', () => {
    const declared: ReversibleEntry = { date: '2026-03-20', vatDate: '2026-04-01', vat: 'return', corrects: on({ year: 2026, quarter: 2 }, Q3) };
    const r = entryReversal(declared, closed({ vat: '2026-06-30' }), '2026-07-08', 'boeking');
    expect(r).toMatchObject({ date: '2026-07-08', vatDate: '2026-07-08', correctsQuarter: { year: 2026, quarter: 2 } });
    expect(r.notice).toMatch(/^De btw van deze boeking zit in de afgesloten aangifte over het tweede kwartaal van 2026\./);
  });
});
