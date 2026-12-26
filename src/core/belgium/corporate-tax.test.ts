import { describe, expect, it } from 'vitest';
import { type TaxFacts, type TaxInput, DEFAULT_TAX_INPUT, corporateTax } from './corporate-tax';

// Every amount below is worked out by hand from the rates in BE36.

const facts = (f: Partial<TaxFacts> = {}): TaxFacts => ({
  year: 2026, reservesStart: { '1005': 0, '1006': 0, '1007': 0, '1008': 0 }, reservesEnd: { '1005': 0, '1006': 0, '1007': 0, '1008': 0 },
  resultCents: 0, distributedCents: 0, bookedTaxCents: 0, giftCostCents: 0, receptionCents: 0, carRejectedCents: 0, benefitRejectedCents: 0, investments: [], openingLossCents: null, openingInvestmentCents: null, ...f,
});
const input = (i: Partial<TaxInput> = {}): TaxInput => ({ ...DEFAULT_TAX_INPUT, smallCompany: true, smallReason: 'Klein', restaurantCents: 0, openingLossCents: 0, openingInvestmentCents: 0, openingInvestmentLapsingCents: 0, reducedRate: false, reducedReason: 'Bezoldiging te laag', surchargeExempt: false, advanceCents: [0, 0, 0, 0], ...i });
const code = (t: ReturnType<typeof corporateTax>, c: string) => t.lines.find((l) => l.code === c)?.cents;

describe('corporateTax', () => {
  it('computes a profit year', () => {
    // Result after tax 120.000,00 with 30.000,00 tax booked; distributed 20.000,00.
    const t = corporateTax(
      facts({
        resultCents: 120_000_00, distributedCents: 20_000_00, bookedTaxCents: 30_000_00, reservesStart: { '1005': 1_000_00, '1006': 0, '1007': 0, '1008': 50_000_00 }, reservesEnd: { '1005': 1_000_00, '1006': 0, '1007': 0, '1008': 150_000_00 },
        carRejectedCents: 2_000_00, benefitRejectedCents: 500_00, giftCostCents: 400_00, receptionCents: 1_600_00, investments: [{ id: 'a', name: 'Laptop', costCents: 3_000_00 }],
      }),
      input({ reducedRate: true, reducedReason: 'Bezoldiging boven de grens', restaurantCents: 1_000_00, advanceCents: [10_000_00, 0, 0, 5_000_00], adjustments: [{ code: '1203', cents: 116_00, reason: 'Verkeersboete' }], investments: { a: { category: 'digital', reason: 'Boekhoudpakket' } } }),
    );
    expect(code(t, '1080')).toBe(100_000_00);
    expect(code(t, '1201')).toBe(30_000_00);
    expect(code(t, '1207')).toBe(500_00); // 50% x (400,00 + 600,00)
    expect(code(t, '1208')).toBe(310_00); // 31% x 1.000,00
    expect(code(t, '1240')).toBe(33_426_00);
    expect(code(t, '1301')).toBe(20_000_00);
    expect(code(t, '1410')).toBe(153_426_00);
    expect(code(t, '1427')).toBe(152_926_00);
    expect(code(t, '1437')).toBe(600_00); // 20%
    expect(code(t, '1450')).toBe(152_326_00);
    expect(code(t, '1460')).toBe(152_826_00);
    // 100.000,00 x 20% + 52.826,00 x 25% = 33.206,50
    expect(t.taxCents).toBe(33_206_50);
    // 33.206,50 x 6,75% = 2.241,44 less 10.000,00 x 9% and 5.000,00 x 4,5%
    expect(t.surchargeCents).toBe(2_241_44 - 900_00 - 225_00);
    expect(t.dueCents).toBe(33_206_50 + 1_116_44 - 15_000_00);
    expect(t.provisional).toEqual([]);
  });

  it('taxes the benefit part even in a loss year, and carries the loss and the investment deduction on', () => {
    const t = corporateTax(facts({ resultCents: -10_000_00, reservesEnd: { '1005': 0, '1006': 0, '1007': 0, '1008': -10_000_00 }, benefitRejectedCents: 400_00, investments: [{ id: 'a', name: 'Machine', costCents: 5_000_00 }] }), input({ openingLossCents: 2_000_00, openingInvestmentCents: 100_00, investments: { a: { category: 'basic', reason: 'Nieuw' } } }));
    expect(code(t, '1410')).toBe(-9_600_00);
    expect(code(t, '1427')).toBe(-10_000_00);
    expect(code(t, '1460')).toBe(400_00);
    expect(t.taxCents).toBe(100_00);
    expect([code(t, '1721'), code(t, '1723'), code(t, '1722'), code(t, '1730')]).toEqual([-2_000_00, 0, -10_000_00, -12_000_00]);
    expect(t.closing).toEqual({ lossCents: 12_000_00, investmentCents: 600_00 });
    expect(code(t, '8382')).toBe(600_00);
  });

  it('uses old losses, and holds back 30% above one million', () => {
    const t = corporateTax(facts({ resultCents: 50_000_00, reservesEnd: { '1005': 0, '1006': 0, '1007': 50_000_00, '1008': 0 } }), input({ openingLossCents: 30_000_00 }));
    expect(code(t, '1436')).toBe(30_000_00);
    expect(t.taxCents).toBe(5_000_00);
    expect(t.closing.lossCents).toBe(0);
    const big = facts({ resultCents: 2_000_000_00, reservesEnd: { '1005': 0, '1006': 0, '1007': 2_000_000_00, '1008': 0 } });
    expect(code(corporateTax(big, input({ openingLossCents: 3_000_000_00 })), '1436')).toBe(1_700_000_00);
    expect(code(corporateTax(big, input({ openingLossCents: 3_000_000_00, lossLimitExempt: true })), '1436')).toBe(2_000_000_00);
    expect(code(corporateTax({ ...big, openingLossCents: 7_00 }, input({ openingLossCents: null })), '1436')).toBe(7_00);
  });

  it('claims nothing that was not decided, and says so', () => {
    const t = corporateTax(facts({ year: 2025, resultCents: 1_000_00, reservesEnd: { '1005': 0, '1006': 0, '1007': 0, '1008': 1_000_00 }, receptionCents: 100_00, investments: [{ id: 'a', name: 'Machine', costCents: 5_000_00 }] }), DEFAULT_TAX_INPUT);
    expect(code(t, '1207')).toBe(50_00);
    expect(code(t, '1437')).toBe(0);
    expect(t.taxCents).toBe(262_50);
    expect(t.provisional).toHaveLength(8);
  });

  it('drops the carried deduction that can only be used this year, and uses it first', () => {
    const t = corporateTax(facts({ year: 2025, resultCents: 100_00, reservesEnd: { '1005': 0, '1006': 0, '1007': 100_00, '1008': 0 } }), input({ openingInvestmentCents: 500_00, openingInvestmentLapsingCents: 300_00 }));
    expect(code(t, '1437')).toBe(100_00);
    expect(t.closing.investmentCents).toBe(200_00);
  });

  it('gives a larger company the thematic rate of its year only', () => {
    const at = (year: number, category: 'basic' | 'digital' | 'thematic') => code(corporateTax(facts({ year, investments: [{ id: 'a', name: 'x', costCents: 100_00 }] }), input({ smallCompany: false, investments: { a: { category, reason: 'r' } } })), '8315');
    expect([at(2025, 'basic'), at(2025, 'digital'), at(2025, 'thematic'), at(2026, 'thematic')]).toEqual([0, 0, 30_00, 40_00]);
  });

  it('treats a repaid tax as not taxable and shows a movement it cannot place', () => {
    const t = corporateTax(facts({ resultCents: 1_000_00, bookedTaxCents: -200_00, reservesEnd: { '1005': 0, '1006': 0, '1007': 0, '1008': 700_00 } }), input());
    expect(code(t, '1201')).toBe(0);
    expect(code(t, '1070')).toBe(200_00);
    expect(code(t, '1080')).toBe(500_00);
    expect(t.warnings.some((w) => w.includes('EUR 300,00'))).toBe(true);
    expect(() => corporateTax(facts({ year: 2024 }), input())).toThrow('2025');
  });
});
