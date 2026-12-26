import { describe, expect, it } from 'vitest';
import { CAR_ACCOUNT_CODES, isCarVatCode } from './car-vat';
import { BELGIAN_CHART, BELGIAN_VAT_CODES } from './seed-data';

describe('the VAT code of the car accounts (BE27)', () => {
  it('only codes that deduct a part of 21% can be chosen', () => {
    expect(BELGIAN_VAT_CODES.filter(isCarVatCode).map((c) => c.code)).toEqual(['I21A50', 'I21A35']);
  });

  it('the car accounts are in the chart and start with 50%', () => {
    expect(BELGIAN_CHART.filter((a) => (CAR_ACCOUNT_CODES as readonly string[]).includes(a.code)).map((a) => [a.code, a.defaultVatCode])).toEqual([['241000', 'I21A50'], ['614100', 'I21A50']]);
    // No other account has a car code, so the choice covers them all.
    expect(BELGIAN_CHART.filter((a) => a.defaultVatCode === 'I21A50')).toHaveLength(CAR_ACCOUNT_CODES.length);
  });
});
