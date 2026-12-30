import { describe, expect, it } from 'vitest';
import { MoneyError, allocate, centsAsDecimal, divRoundHalfAwayFromZero, formatEuro, parseEuro, sumCents } from './money';

describe('parseEuro', () => {
  it.each([
    ['1.234,56', 123456],
    ['1234,56', 123456],
    ['1234.56', 123456],
    ['1234.5', 123450],
    ['1.234.567', 123456700],
    ['0,01', 1],
    [',5', 50],
    ['-12', -1200],
    ['-0,00', 0],
    ['+7,10', 710],
    ['EUR 1.234,56', 123456],
    ['€ 12,5', 1250],
    ['EUR -1.234,56', -123456],
    ['  42  ', 4200],
  ])('%s -> %i cents', (input, cents) => {
    expect(parseEuro(input)).toBe(cents);
  });

  it.each(['', 'abc', '1,234,56', '1,234', '12,345', '1.23.4', '1e5', '--1', '1.2345,00', '1,2,3', '1.234', '1.250', '-1.000'])('rejects %j', (input) => {
    expect(() => parseEuro(input)).toThrow(MoneyError);
  });
});

describe('formatEuro', () => {
  it.each([
    [0, 'EUR 0,00'],
    [1, 'EUR 0,01'],
    [100, 'EUR 1,00'],
    [123456, 'EUR 1.234,56'],
    [-123456, 'EUR -1.234,56'],
    [100000000, 'EUR 1.000.000,00'],
    [-5, 'EUR -0,05'],
  ])('%i -> %s', (cents, text) => {
    expect(formatEuro(cents)).toBe(text);
  });

  it('rejects non-integers', () => {
    expect(() => formatEuro(1.5)).toThrow(MoneyError);
  });

  it('round-trips through parseEuro', () => {
    for (const c of [0, 1, 99, 100, 123456, -98765, 9007199254740991]) {
      expect(parseEuro(formatEuro(c))).toBe(c);
    }
  });
});

describe('centsAsDecimal', () => {
  it.each([
    [0, '0.00'],
    [7, '0.07'],
    [-1050, '-10.50'],
    [123456789, '1234567.89'],
  ])('%i is %s', (cents, text) => {
    expect(centsAsDecimal(cents)).toBe(text);
  });
});

describe('allocate', () => {
  it.each([
    [100, [1, 1, 1], [34, 33, 33]],
    [-100, [1, 1, 1], [-34, -33, -33]],
    [1, [1, 1], [1, 0]],
    [1000, [1, 2, 7], [100, 200, 700]],
    [10, [3, 3, 4], [3, 3, 4]],
    [5, [0, 1], [0, 5]],
    [0, [1, 2], [0, 0]],
  ])('allocate(%i, %j) = %j', (total, weights, parts) => {
    const result = allocate(total, weights);
    expect(result).toEqual(parts);
    expect(result.reduce((a, b) => a + b, 0)).toBe(total);
  });

  it('rejects empty and zero weights', () => {
    expect(() => allocate(10, [])).toThrow(MoneyError);
    expect(() => allocate(10, [0, 0])).toThrow(MoneyError);
    expect(() => allocate(10, [-1, 2])).toThrow(MoneyError);
  });
});

describe('divRoundHalfAwayFromZero', () => {
  it.each([
    [5n, 10n, 1n],
    [4n, 10n, 0n],
    [15n, 10n, 2n],
    [-5n, 10n, -1n],
    [-4n, 10n, 0n],
    [-15n, 10n, -2n],
    [25n, 10n, 3n],
    [5n, -10n, -1n],
  ])('%s / %s = %s', (n, d, q) => {
    expect(divRoundHalfAwayFromZero(n, d)).toBe(q);
  });
});

describe('sumCents', () => {
  it('sums integers exactly', () => {
    expect(sumCents([1, 2, -3, 9007199254740990])).toBe(9007199254740990);
  });
  it('rejects floats', () => {
    expect(() => sumCents([0.1, 0.2])).toThrow(MoneyError);
  });
});
