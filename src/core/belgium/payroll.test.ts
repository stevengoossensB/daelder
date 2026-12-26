import { describe, expect, it } from 'vitest';
import { type PayrollTotals, payrollComparison, payrollEntry, payrollGap } from './payroll';

const may: PayrollTotals = { staffGrossCents: 300_000, directorGrossCents: 100_000, employerCents: 75_000, employeeCents: 39_210, withholdingCents: 60_000, otherCents: 790, netCents: 300_000 };

describe('payroll', () => {
  it('books the documents, balanced', () => {
    const lines = payrollEntry(may);
    expect(lines).toEqual([
      { account: '620000', cents: 300_000 }, { account: '618000', cents: 100_000 }, { account: '621000', cents: 75_000 },
      { account: '454000', cents: -114_210 }, { account: '453000', cents: -60_000 }, { account: '489000', cents: -790 }, { account: '455000', cents: -300_000 },
    ]);
    expect(lines.reduce((n, l) => n + l.cents, 0)).toBe(0);
    expect(payrollEntry({ ...may, directorGrossCents: 0, netCents: 200_000 }).map((l) => l.account)).not.toContain('618000');
  });

  it('says how far the totals are off instead of making them fit', () => {
    expect(payrollGap(may)).toBe(0);
    expect(payrollGap({ ...may, netCents: 299_999 })).toBe(1);
    expect(() => payrollEntry({ ...may, netCents: 299_999 })).toThrow('EUR 0,01');
  });

  it('puts the documents next to the books and the payments', () => {
    const books = { costs: { '620000': 310_000, '618000': 100_000, '621000': 75_000 }, opening: { '453000': 5_000, '454000': 0, '455000': 0 }, paid: { '453000': 5_000, '454000': 114_210, '455000': 300_000 }, paidJanuary: { '453000': 60_000, '454000': 0, '455000': 0 } };
    const rows = payrollComparison([may], books);
    expect(rows.filter((r) => r.differenceCents !== 0)).toEqual([
      { key: '620000', documentCents: 300_000, bookedCents: 310_000, openingCents: 0, paidJanuaryCents: 0, differenceCents: 10_000 },
      { key: '453000', documentCents: 60_000, bookedCents: 5_000, openingCents: 5_000, paidJanuaryCents: 60_000, differenceCents: -60_000 },
    ]);
  });
});
