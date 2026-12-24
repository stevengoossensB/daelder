import { describe, expect, it } from 'vitest';
import { STANDARD_VAT_CODES } from './seed-data';
import { creditNoteRubric, documentVatTotals, splitDeductible, vatCodeMap, vatFromGross, vatOnBase } from './vat';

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
        { amountCents: 1150, vatCode: 'V6' },
        { amountCents: 999, vatCode: 'V0' },
        { amountCents: 1, vatCode: 'V21' },
      ],
      codes,
    );
    expect(totals).toEqual([
      { vatCode: 'V21', baseCents: 1251, vatCents: 263, chargedVatCents: 263 }, // 262,71
      { vatCode: 'V6', baseCents: 1150, vatCents: 69, chargedVatCents: 69 },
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

describe('standard VAT codes (docs/beslissingen.md BE1-BE4)', () => {
  it.each([
    ['V21', 'sales', 2100, 'charged', '03', '54', null, 10000],
    ['V12', 'sales', 1200, 'charged', '02', '54', null, 10000],
    ['V6', 'sales', 600, 'charged', '01', '54', null, 10000],
    ['V0', 'sales', 0, 'none', '00', null, null, 10000],
    ['VVERL', 'sales', 0, 'none', '45', null, null, 10000],
    ['VEUD', 'sales', 0, 'none', '44', null, null, 10000],
    ['VEUG', 'sales', 0, 'none', '46', null, null, 10000],
    ['VEXP', 'sales', 0, 'none', '47', null, null, 10000],
    ['VVRIJ', 'sales', 0, 'none', null, null, null, 10000],
    ['VGEEN', 'sales', 0, 'none', null, null, null, 10000],
    ['I21', 'purchase', 2100, 'charged', 'IN', null, '59', 10000],
    ['I12', 'purchase', 1200, 'charged', 'IN', null, '59', 10000],
    ['I6', 'purchase', 600, 'charged', 'IN', null, '59', 10000],
    ['I21A50', 'purchase', 2100, 'charged', 'IN', null, '59', 5000],
    ['INAFTR', 'purchase', 0, 'none', 'IN', null, null, 10000],
    ['I0', 'purchase', 0, 'none', 'IN', null, null, 10000],
    ['IGEEN', 'purchase', 0, 'none', null, null, null, 10000],
    ['IVERL', 'purchase', 2100, 'reverse_charge', '87', '56', '59', 10000],
    ['IVERL6', 'purchase', 600, 'reverse_charge', '87', '56', '59', 10000],
    ['IEUD', 'purchase', 2100, 'reverse_charge', '88', '55', '59', 10000],
    ['IEUG', 'purchase', 2100, 'reverse_charge', '86', '55', '59', 10000],
    ['IBEUD', 'purchase', 2100, 'reverse_charge', '87', '56', '59', 10000],
    ['IINV', 'purchase', 2100, 'reverse_charge', '87', '57', '59', 10000],
  ])('%s', (code, direction, rateBps, mechanism, baseRubric, vatRubric, deductionRubric, deductibleBps) => {
    expect(codes.get(code)).toMatchObject({ direction, rateBps, mechanism, baseRubric, vatRubric, deductionRubric, deductibleBps });
  });

  it('has exactly these codes', () => {
    expect(STANDARD_VAT_CODES).toHaveLength(23);
  });

  it('sales without VAT to a business need its VAT number and a mention on the invoice (BE9)', () => {
    for (const c of STANDARD_VAT_CODES) {
      expect([c.code, c.requiresCustomerVatId]).toEqual([c.code, ['VVERL', 'VEUD', 'VEUG'].includes(c.code)]);
      if (c.requiresCustomerVatId) expect(c.invoiceNote).toBeTruthy();
    }
  });
});

describe('creditNoteRubric (BE3)', () => {
  it.each([
    ['V21', '03', '49'],
    ['V21', '54', '64'],
    ['VVERL', '45', '49'],
    ['VEUD', '44', '48'],
    ['VEUG', '46', '48'],
    ['VEXP', '47', '49'],
    ['I21', 'IN', 'INC'],
    ['I21', '59', '63'],
    ['IEUG', '86', '86C'],
    ['IVERL', '87', '87C'],
    ['IEUD', '88', '88C'],
    ['IEUD', '55', '62'],
    ['IEUD', '59', '62'],
  ] as const)('%s: %s becomes %s', (code, rubric, expected) => {
    expect(creditNoteRubric(codes.get(code)!, rubric)).toBe(expected);
  });
});

describe('splitDeductible (BE4)', () => {
  it.each([
    [2100, 5000, 1050, 1050],
    [2101, 5000, 1051, 1050], // 1050,5 -> 1051
    [-2101, 5000, -1051, -1050],
    [2100, 10000, 2100, 0],
    [2100, 0, 0, 2100],
  ])('%i at %i bps -> %i deductible, %i cost', (vat, bps, deductibleCents, nonDeductibleCents) => {
    expect(splitDeductible(vat, bps)).toEqual({ deductibleCents, nonDeductibleCents });
  });
});
