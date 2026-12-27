import { type Cents } from './money';

/** Signals for a bv, no advice (PLAN.md fase 11, B87, B119, B120). Pure functions. */

export interface AnnualAccountsDates {
  /** The board prepares the accounts within 5 months. */
  prepareBy: string;
  /** The shareholders adopt them within 2 months after that. */
  adoptBy: string;
  /** Filing within 8 days after adoption. */
  fileBy: string;
  /** Filing when every shareholder is a director too, with the longest extension: 10 months and 8 days after the year. */
  fileByAllDirectors: string;
  /** With the longest extension: 12 months after the year. */
  latestFileBy: string;
}

/** The terms for the accounts of a fiscal year that is a calendar year. */
export function annualAccountsDates(year: number): AnnualAccountsDates {
  const y = String(year + 1).padStart(4, '0');
  return { prepareBy: `${y}-05-31`, adoptBy: `${y}-07-31`, fileBy: `${y}-08-08`, fileByAllDirectors: `${y}-11-08`, latestFileBy: `${y}-12-31` };
}

/**
 * The limit for borrowing from your own company, per 31 December of the year (B120, B154). The last amount also
 * counts for later years; before the first year there was no rule.
 */
export const EXCESSIVE_LOAN_LIMITS: Readonly<Record<number, Cents>> = {
  2023: 70_000_000,
  2024: 50_000_000,
  2025: 50_000_000,
  2026: 50_000_000,
  2027: 42_000_000,
  2028: 34_000_000,
  2029: 26_000_000,
  2030: 18_000_000,
  2031: 10_000_000,
};
const LAST_LIMIT_YEAR = 2031;

export interface ExcessiveLoan {
  year: number;
  limitCents: Cents;
  debtCents: Cents;
  above: boolean;
}

/** Set when the debt of the shareholder to the company is at least 80% of the limit of that year (B120). */
export function excessiveLoan(date: string, debtCents: Cents): ExcessiveLoan | null {
  const year = Number(date.slice(0, 4));
  const limitCents = EXCESSIVE_LOAN_LIMITS[Math.min(year, LAST_LIMIT_YEAR)];
  if (limitCents === undefined || BigInt(debtCents) * 5n < BigInt(limitCents) * 4n) return null;
  return { year, limitCents, debtCents, above: debtCents > limitCents };
}

/** For a stichting or vereniging: the balance sheet and the staat van baten en lasten, six months after the year (B91, B149). */
export function foundationAccountsDates(year: number): { prepareBy: string } {
  return { prepareBy: `${String(year + 1).padStart(4, '0')}-06-30` };
}
