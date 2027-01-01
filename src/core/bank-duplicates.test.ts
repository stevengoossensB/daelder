import { describe, expect, it } from 'vitest';
import { type StoredTransaction, possibleDuplicates } from './bank-duplicates';

const X = 'NL02XBNK0000000001';
const Y = 'NL02XBNK0000000002';
const tx = (id: string, importId: string, rest: Partial<StoredTransaction> = {}): StoredTransaction => ({
  id, importId, bankAccountId: 'bank', bookingDate: '2026-11-02', amountCents: -2500, counterpartyIban: null, booked: false, ...rest,
});
const found = (stored: StoredTransaction[], bookedTwice: boolean) => Object.fromEntries([...possibleDuplicates(stored)].filter(([, h]) => h.bookedTwice === bookedTwice).map(([id, h]) => [id, h.other.id]));
/** For the transactions that are not booked. */
const hints = (...stored: StoredTransaction[]) => found(stored, false);
/** For the ones that are booked, and the other one too. */
const twice = (...stored: StoredTransaction[]) => found(stored, true);

describe('possibleDuplicates (B231)', () => {
  it('hints at the one stored later when neither is booked, whichever has the IBAN', () => {
    expect(hints(tx('1', 'csv', { counterpartyIban: X }), tx('2', 'camt'))).toEqual({ 2: '1' });
    expect(hints(tx('2', 'csv', { counterpartyIban: X }), tx('1', 'camt'))).toEqual({ 2: '1' });
  });

  it('hints at the one that is not booked, also when it was stored first', () => {
    expect(hints(tx('1', 'csv', { counterpartyIban: X }), tx('2', 'camt', { booked: true }))).toEqual({ 1: '2' });
    expect(hints(tx('1', 'csv', { counterpartyIban: X, booked: true }), tx('2', 'camt', { booked: true }))).toEqual({});
  });

  it('gives no hint within one import, or for another account, day or amount', () => {
    expect(hints(tx('1', 'csv', { counterpartyIban: X }), tx('2', 'csv'))).toEqual({});
    for (const other of [{ bankAccountId: 'savings' }, { bookingDate: '2026-11-03' }, { amountCents: 2500 }]) expect(hints(tx('1', 'csv', { counterpartyIban: X }), tx('2', 'camt', other))).toEqual({});
  });

  it('gives no hint when both have an IBAN or neither has: the import told those apart already', () => {
    expect(hints(tx('1', 'csv', { counterpartyIban: X }), tx('2', 'camt', { counterpartyIban: Y }))).toEqual({});
    expect(hints(tx('1', 'csv', { counterpartyIban: X }), tx('2', 'camt', { counterpartyIban: X }))).toEqual({});
    expect(hints(tx('1', 'csv'), tx('2', 'camt'))).toEqual({});
    // A counter account that is not an IBAN counts as none, as in the dedupe key.
    expect(hints(tx('1', 'csv', { counterpartyIban: 'P12345678' }), tx('2', 'camt'))).toEqual({});
    expect(hints(tx('1', 'csv', { counterpartyIban: 'P12345678' }), tx('2', 'camt', { counterpartyIban: X }))).toEqual({ 2: '1' });
  });

  it('of several others it names a booked one first, then the one stored first', () => {
    const x = { counterpartyIban: X };
    expect(hints(tx('1', 'a', x), tx('2', 'b', { counterpartyIban: Y }), tx('3', 'c'))).toEqual({ 3: '1' });
    expect(hints(tx('1', 'a', x), tx('2', 'b', { counterpartyIban: Y, booked: true }), tx('3', 'c'))).toEqual({ 3: '2' });
    // The best one is of the same import: the next one from another import.
    expect(hints(tx('1', 'a', { ...x, booked: true }), tx('2', 'a'), tx('3', 'b', { ...x, booked: true }))).toEqual({ 2: '3' });
  });

  it('stays quick with many equal transactions, booked or not', () => {
    const many = Array.from({ length: 40_000 }, (_, i) => tx(String(i).padStart(6, '0'), i < 20_000 ? 'a' : 'b', { counterpartyIban: i < 20_000 ? X : null }));
    for (const booked of [false, true]) {
      const stored = many.map((t) => ({ ...t, booked }));
      const start = performance.now();
      expect(possibleDuplicates(stored).size).toBe(20_000);
      expect(performance.now() - start).toBeLessThan(2000);
    }
  });
});

describe('possibleDuplicates of a pair that is booked twice (B241)', () => {
  const x = { counterpartyIban: X, booked: true };
  const none = { booked: true };

  it('hints at the one stored later, whichever has the IBAN', () => {
    expect(twice(tx('1', 'csv', x), tx('2', 'camt', none))).toEqual({ 2: '1' });
    expect(twice(tx('2', 'csv', x), tx('1', 'camt', none))).toEqual({ 2: '1' });
  });

  it('gives no hint when both have an IBAN or neither has', () => {
    expect(twice(tx('1', 'csv', x), tx('2', 'camt', { ...x, counterpartyIban: Y }))).toEqual({});
    expect(twice(tx('1', 'csv', x), tx('2', 'camt', x))).toEqual({});
    expect(twice(tx('1', 'csv', none), tx('2', 'camt', none))).toEqual({});
  });

  it('gives no hint within one import, or for another account, day or amount', () => {
    expect(twice(tx('1', 'csv', x), tx('2', 'csv', none))).toEqual({});
    for (const other of [{ bankAccountId: 'savings' }, { bookingDate: '2026-11-03' }, { amountCents: 2500 }]) expect(twice(tx('1', 'csv', x), tx('2', 'camt', { ...none, ...other }))).toEqual({});
  });

  it('leaves it to the one that is not booked when only one of the two is', () => {
    for (const [first, second] of [[true, false], [false, true]] as const) {
      const pair = [tx('1', 'csv', { counterpartyIban: X, booked: first }), tx('2', 'camt', { booked: second })];
      expect(twice(...pair)).toEqual({});
      expect(hints(...pair)).toEqual(first ? { 2: '1' } : { 1: '2' });
    }
  });

  it('of several others it names the booked one that was stored first', () => {
    expect(twice(tx('1', 'a', { counterpartyIban: X }), tx('2', 'b', x), tx('3', 'c', x), tx('4', 'd', none))).toEqual({ 4: '2' });
    // The first one is of the same import: the next one from another import, if that was stored earlier.
    expect(twice(tx('1', 'a', x), tx('2', 'b', x), tx('3', 'a', none))).toEqual({ 3: '2' });
    expect(twice(tx('1', 'a', x), tx('2', 'a', none), tx('3', 'b', x))).toEqual({ 3: '2' });
  });
});
