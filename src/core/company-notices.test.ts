import { describe, expect, it } from 'vitest';
import { annualAccountsDates, excessiveLoan } from './company-notices';

describe('annualAccountsDates', () => {
  it('gives the terms of a calendar year (B87)', () => {
    expect(annualAccountsDates(2025)).toEqual({ prepareBy: '2026-05-31', adoptBy: '2026-07-31', fileBy: '2026-08-08', fileByAllDirectors: '2026-11-08', latestFileBy: '2026-12-31' });
  });
});

describe('excessiveLoan', () => {
  it('reports from 80% of the limit of that year', () => {
    expect(excessiveLoan('2026-06-01', 39_999_999)).toBeNull();
    expect(excessiveLoan('2026-06-01', 40_000_000)).toEqual({ year: 2026, limitCents: 50_000_000, debtCents: 40_000_000, above: false });
    expect(excessiveLoan('2026-06-01', 50_000_000)).toMatchObject({ above: false });
    expect(excessiveLoan('2026-06-01', 50_000_001)).toMatchObject({ above: true });
  });
  it('follows the table per year', () => {
    expect(excessiveLoan('2023-12-31', 60_000_000)).toMatchObject({ limitCents: 70_000_000, above: false });
    expect(excessiveLoan('2027-01-01', 42_000_001)).toMatchObject({ limitCents: 42_000_000, above: true });
  });
  it('is silent without a confirmed limit, and when the company owes the shareholder', () => {
    expect(excessiveLoan('2022-12-31', 900_000_000)).toBeNull();
    expect(excessiveLoan('2028-12-31', 900_000_000)).toBeNull();
    expect(excessiveLoan('2026-12-31', -60_000_000)).toBeNull();
  });
});
