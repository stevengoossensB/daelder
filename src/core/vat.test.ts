import { describe, expect, it } from 'vitest';
import { STANDARD_VAT_CODES } from './seed-data';
import { documentVatTotals, isReverseCharged, isReverseChargedSale, saleHasRate, vatCodeMap, vatFromGross, vatOnBase } from './vat';

const codes = vatCodeMap(STANDARD_VAT_CODES);

describe('vatOnBase: rounding half away from zero (B8)', () => {
  it.each([
    // base, rate, vat
    [10000, 2100, 2100],
    [1250, 2100, 263], // 262,5 -> 263
    [-1250, 2100, -263], // negative: -262,5 -> -263
    [1150, 900, 104], // 103,5 -> 104
    [-1150, 900, -104],
    [1149, 900, 103], // 103,41
    [2, 2100, 0], // 0,42
    [3, 2100, 1], // 0,63
    [-2, 2100, 0],
    [50, 100, 1], // 0,5 -> 1
    [-50, 100, -1],
    [49, 100, 0],
    [10000, 0, 0],
  ])('base %i at %i bps -> %i', (base, bps, vat) => {
    expect(vatOnBase(base, bps)).toBe(vat);
  });
});

describe('vatFromGross', () => {
  it.each([
    [12100, 2100, 10000, 2100],
    [10900, 900, 10000, 900],
    [100, 2100, 83, 17], // 17,355 -> 17
    [-12100, 2100, -10000, -2100],
    [1000, 0, 1000, 0],
    [1, 2100, 1, 0],
  ])('gross %i at %i bps -> base %i, vat %i', (gross, bps, base, vat) => {
    expect(vatFromGross(gross, bps)).toEqual({ baseCents: base, vatCents: vat });
  });
});

describe('documentVatTotals: per invoice per code, not per line', () => {
  it('rounds once per code over the summed base', () => {
    // Per line: 3 x 52,5 -> 3 x 53 = 159. Per invoice: 750 x 21% = 157,5 -> 158.
    const totals = documentVatTotals(
      [
        { amountCents: 250, vatCode: 'V21' },
        { amountCents: 250, vatCode: 'V21' },
        { amountCents: 250, vatCode: 'V21' },
      ],
      codes,
    );
    expect(totals).toEqual([{ vatCode: 'V21', baseCents: 750, vatCents: 158, chargedVatCents: 158 }]);
  });

  it('handles several rates on one invoice', () => {
    const totals = documentVatTotals(
      [
        { amountCents: 1250, vatCode: 'V21' },
        { amountCents: 1150, vatCode: 'V9' },
        { amountCents: 999, vatCode: 'V0' },
        { amountCents: 1, vatCode: 'V21' },
      ],
      codes,
    );
    expect(totals).toEqual([
      { vatCode: 'V21', baseCents: 1251, vatCents: 263, chargedVatCents: 263 }, // 262,71
      { vatCode: 'V9', baseCents: 1150, vatCents: 104, chargedVatCents: 104 }, // 103,5
      { vatCode: 'V0', baseCents: 999, vatCents: 0, chargedVatCents: 0 },
    ]);
  });

  it('a negative document rounds to the mirror image', () => {
    const pos = documentVatTotals([{ amountCents: 1250, vatCode: 'V21' }], codes);
    const neg = documentVatTotals([{ amountCents: -1250, vatCode: 'V21' }], codes);
    expect(neg[0]?.vatCents).toBe(-(pos[0]?.vatCents ?? 0));
  });

  it('computes self-assessed VAT for reverse charge but charges none', () => {
    expect(documentVatTotals([{ amountCents: 1250, vatCode: 'IEUD' }], codes)).toEqual([
      { vatCode: 'IEUD', baseCents: 1250, vatCents: 263, chargedVatCents: 0 },
    ]);
  });

  it('rejects unknown codes', () => {
    expect(() => documentVatTotals([{ amountCents: 1, vatCode: 'X' }], codes)).toThrow();
  });
});

describe('standard VAT codes (PLAN.md paragraph 7)', () => {
  it.each([
    ['V21', 'sales', 2100, 'charged', '1a', '1a', null, 'invoice_date'],
    ['V9', 'sales', 900, 'charged', '1b', '1b', null, 'invoice_date'],
    ['V0', 'sales', 0, 'none', '1e', null, null, 'invoice_date'],
    ['VVERL', 'sales', 0, 'none', '1e', null, null, 'invoice_date'],
    ['VEUD', 'sales', 0, 'none', '3b', null, null, 'delivery_date'],
    ['VVRIJ', 'sales', 0, 'none', null, null, null, 'invoice_date'],
    ['VGEEN', 'sales', 0, 'none', null, null, null, 'invoice_date'],
    ['I21', 'purchase', 2100, 'charged', null, null, '5b', 'invoice_date'],
    ['I9', 'purchase', 900, 'charged', null, null, '5b', 'invoice_date'],
    ['IGEEN', 'purchase', 0, 'none', null, null, null, 'invoice_date'],
    ['IVERL', 'purchase', 2100, 'reverse_charge', '2a', '2a', '5b', 'invoice_date'],
    ['IEUD', 'purchase', 2100, 'reverse_charge', '4b', '4b', '5b', 'delivery_date'],
    ['IEUG', 'purchase', 2100, 'reverse_charge', '4b', '4b', '5b', 'invoice_date'],
    ['IBEUD', 'purchase', 2100, 'reverse_charge', '4a', '4a', '5b', 'delivery_date'],
  ])('%s', (code, direction, rateBps, mechanism, baseRubric, vatRubric, deductionRubric, periodBasis) => {
    expect(codes.get(code)).toMatchObject({ direction, rateBps, mechanism, baseRubric, vatRubric, deductionRubric, periodBasis });
  });

  it('has exactly the fourteen codes of the plan', () => {
    expect(STANDARD_VAT_CODES).toHaveLength(14);
  });

  it('VVERL and VEUD require a customer VAT id and print "btw verlegd" (B14)', () => {
    for (const c of STANDARD_VAT_CODES) {
      const needs = c.code === 'VVERL' || c.code === 'VEUD';
      expect(c.requiresCustomerVatId).toBe(needs);
      expect(isReverseChargedSale(c), c.code).toBe(needs);
      expect(isReverseCharged(c.invoiceNote), c.code).toBe(needs);
    }
  });

  it('VVRIJ says on the invoice that it is exempt; no other code has a text (B235)', () => {
    expect(STANDARD_VAT_CODES.filter((c) => c.invoiceNote).map((c) => [c.code, c.invoiceNote])).toEqual([['VVERL', 'Btw verlegd'], ['VEUD', 'Btw verlegd'], ['VVRIJ', 'Vrijgesteld van btw']]);
  });

  it('a sale has a rate only when it is taxed, also at the zero rate (B235)', () => {
    expect(STANDARD_VAT_CODES.filter((c) => c.direction === 'sales').map((c) => [c.code, saleHasRate(c)])).toEqual([['V21', true], ['V9', true], ['V0', true], ['VVERL', false], ['VEUD', false], ['VVRIJ', false], ['VGEEN', false]]);
  });

  it('an own code follows its rubric: export in 3a has no rate column, an own zero rate in 1e has (B235)', () => {
    const v0 = STANDARD_VAT_CODES.find((c) => c.code === 'V0')!;
    expect(saleHasRate({ ...v0, baseRubric: '3a' })).toBe(false);
    expect(saleHasRate({ ...v0, requiresCustomerVatId: false })).toBe(true);
    expect(saleHasRate({ ...v0, requiresCustomerVatId: true })).toBe(false);
  });
});
