import { describe, expect, it } from 'vitest';
import { isBalanced } from './journal';
import { type AppropriationInput, ResultAppropriationError, buildResultAppropriation, dividendTax, isPaidInCapital } from './result-appropriation';

const accounts = { unappropriated: 'result', otherReserves: 'reserves', dividendPayable: 'dividend', dividendTaxPayable: 'tax' };
const build = (over: Partial<AppropriationInput>) => buildResultAppropriation({ resultCents: 0, dividendWithTaxCents: 0, dividendWithoutTaxCents: 0, reserves: [], accounts, ...over });
const amounts = (r: ReturnType<typeof build>) => Object.fromEntries(r.lines.map((l) => [l.accountId, l.amountCents]));

describe('dividendTax', () => {
  it.each([[0, 0], [100000, 15000], [666, 0], [667, 100], [1333, 100], [1334, 200], [123456, 18500], [9007199254740991, 1351079888211100]])('is 15%% of %i cents, down to whole euros: %i', (gross, tax) => {
    expect(dividendTax(gross)).toBe(tax);
  });
});

describe('buildResultAppropriation', () => {
  it('splits a profit into dividend with and without withholding, a chosen reserve and the other reserves', () => {
    const r = build({ resultCents: 1004400, dividendWithTaxCents: 100000, dividendWithoutTaxCents: 300000, reserves: [{ accountId: 'statutory', amountCents: 50000 }] });
    expect(amounts(r)).toEqual({ result: 1004400, dividend: -385000, tax: -15000, statutory: -50000, reserves: -554400 });
    expect(r).toMatchObject({ dividendTaxCents: 15000, dividendPayableCents: 385000, otherReservesCents: 554400 });
    expect(isBalanced(r.lines)).toBe(true);
  });

  it('puts all of a profit in the other reserves without dividend, and takes a loss from them', () => {
    expect(amounts(build({ resultCents: 5000 }))).toEqual({ result: 5000, reserves: -5000 });
    expect(amounts(build({ resultCents: -433350 }))).toEqual({ result: -433350, reserves: 433350 });
  });

  it('takes the part of a dividend above the result from the other reserves', () => {
    const r = build({ resultCents: 1000, dividendWithoutTaxCents: 1500 });
    expect(amounts(r)).toEqual({ result: 1000, dividend: -1500, reserves: 500 });
    expect(r.otherReservesCents).toBe(-500);
    expect(amounts(build({ dividendWithTaxCents: 10000 }))).toEqual({ dividend: -8500, tax: -1500, reserves: 10000 });
  });

  it('leaves out lines of 0 and adds amounts for the same reserve', () => {
    expect(amounts(build({ resultCents: 1000, dividendWithoutTaxCents: 1000 }))).toEqual({ result: 1000, dividend: -1000 });
    expect(amounts(build({ resultCents: 1000, reserves: [{ accountId: 'reserves', amountCents: 400 }] }))).toEqual({ result: 1000, reserves: -1000 });
    expect(amounts(build({ resultCents: 1000, reserves: [{ accountId: 'a', amountCents: 400 }, { accountId: 'a', amountCents: 100 }] }))).toEqual({ result: 1000, a: -500, reserves: -500 });
  });

  it('refuses nothing to appropriate, negative amounts and the result account as a reserve', () => {
    const code = (over: Partial<AppropriationInput>) => {
      try {
        build(over);
      } catch (e) {
        if (e instanceof ResultAppropriationError) return e.code;
        throw e;
      }
      return null;
    };
    expect(code({})).toBe('nothing_to_appropriate');
    expect(code({ resultCents: 100, dividendWithTaxCents: -1 })).toBe('invalid_amount');
    expect(code({ resultCents: 100, dividendWithoutTaxCents: 0.5 })).toBe('invalid_amount');
    expect(code({ resultCents: 100, reserves: [{ accountId: 'a', amountCents: 0 }] })).toBe('invalid_amount');
    expect(code({ resultCents: 100, reserves: [{ accountId: 'result', amountCents: 10 }] })).toBe('invalid_reserve');
  });
});

describe('isPaidInCapital (B152)', () => {
  it('knows the accounts of the chart and the usual names', () => {
    for (const code of ['0600', '0610']) expect(isPaidInCapital({ code, name: 'x' })).toBe(true);
    for (const name of ['Geplaatst kapitaal', 'Gestort en opgevraagd kapitaal', 'Geplaatst en gestort aandelenkapitaal', 'Aandelenkapitaal A', 'Kapitaal', 'Agio', 'Agio reserve', 'Agioreserve gewone aandelen']) expect([name, isPaidInCapital({ code: '0545', name })]).toEqual([name, true]);
    for (const name of ['Wettelijke reserve', 'Statutaire reserve', 'Reserve kapitaalgoederen', 'Overige reserves']) expect([name, isPaidInCapital({ code: '0545', name })]).toEqual([name, false]);
  });
});
