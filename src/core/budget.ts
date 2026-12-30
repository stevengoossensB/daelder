import { type Cents, allocate, divRoundHalfAwayFromZero, sumCents } from './money';
import { type AccountAmount, type Period, type ProfitAndLoss, type ReportAccount, type ReportLine, profitAndLoss } from './reports';

/**
 * A budget per account per year, spread over the months, next to what the books say (docs/beslissingen-belgie.md BE97),
 * for both countries. It is a plan: never a journal entry, and no other report reads it.
 */

export type MonthCents = readonly Cents[];
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

export const monthPeriod = (year: number, month: number): Period => {
  const ym = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
  return { from: `${ym}-01`, to: `${ym}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}` };
};

/** An amount for the year over its months: evenly, or in the proportions of last year when every month there has the same sign. */
export function spreadYear(yearCents: Cents, lastYear?: MonthCents): Cents[] {
  const sizes = lastYear?.map(Math.abs);
  const usable = lastYear && lastYear.some((c) => c !== 0) && (lastYear.every((c) => c >= 0) || lastYear.every((c) => c <= 0));
  return allocate(yearCents, usable ? sizes! : MONTHS.map(() => 1));
}

/** Last year with a percentage more or less, in basis points, each month rounded to the cent. */
export const changedBy = (months: MonthCents, changeBps: number): Cents[] => months.map((c) => Number(divRoundHalfAwayFromZero(BigInt(c) * BigInt(10_000 + changeBps), 10_000n)) || 0);

/** Revenue and costs that can have a budget: what profit and loss shows before the tax on profit. */
export const canHaveBudget = (a: ReportAccount) => (a.type === 'revenue' || a.type === 'expense') && !a.appropriation && a.systemRole !== 'corporate_income_tax';

/** What profit and loss says per account for each month of a year; positive for revenue and for costs. */
export function actualMonths(accounts: readonly ReportAccount[], lines: readonly ReportLine[], year: number): Map<string, Cents[]> {
  const out = new Map<string, Cents[]>();
  for (const month of MONTHS) {
    const p = monthPeriod(year, month);
    const r: ProfitAndLoss = profitAndLoss(accounts, lines.filter((l) => l.date >= p.from && l.date <= p.to), p);
    for (const a of [...r.revenue, ...r.expenses]) {
      const months = out.get(a.accountId) ?? MONTHS.map(() => 0);
      months[month - 1] = a.amountCents;
      out.set(a.accountId, months);
    }
  }
  return out;
}

export interface BudgetTotals {
  /** The budget of the whole year. */
  yearCents: Cents;
  /** The budget of the months that are compared. */
  budgetCents: Cents;
  actualCents: Cents;
  /** Actual minus budget. */
  differenceCents: Cents;
  lastYearCents: Cents;
}

export interface BudgetRow extends BudgetTotals, Omit<AccountAmount, 'amountCents'> {
  /** Null without a budget for this account. */
  monthCents: Cents[] | null;
}

export interface BudgetReport {
  revenue: BudgetRow[];
  expenses: BudgetRow[];
  revenueTotals: BudgetTotals;
  expenseTotals: BudgetTotals;
  /** Revenue minus costs, before the tax on profit. */
  resultTotals: BudgetTotals;
}

const TOTALS = ['yearCents', 'budgetCents', 'actualCents', 'differenceCents', 'lastYearCents'] as const;
const totals = (f: (k: (typeof TOTALS)[number]) => Cents): BudgetTotals => Object.fromEntries(TOTALS.map((k) => [k, f(k)])) as unknown as BudgetTotals;

/** Every account with a budget, or with something booked in the compared months or last year. */
export function budgetReport(accounts: readonly ReportAccount[], budget: ReadonlyMap<string, MonthCents>, actual: ReadonlyMap<string, MonthCents>, lastYear: ReadonlyMap<string, MonthCents>, throughMonth: number): BudgetReport {
  const until = (m: MonthCents | undefined) => sumCents((m ?? []).slice(0, throughMonth));
  const rows = (type: 'revenue' | 'expense') =>
    accounts
      .filter((a) => a.type === type && canHaveBudget(a))
      .map((a) => {
        const months = budget.get(a.id);
        const budgetCents = until(months);
        const actualCents = until(actual.get(a.id));
        return { accountId: a.id, code: a.code, name: a.name, monthCents: months ? [...months] : null, yearCents: sumCents(months ?? []), budgetCents, actualCents, differenceCents: actualCents - budgetCents, lastYearCents: sumCents(lastYear.get(a.id) ?? []) };
      })
      .filter((r) => r.monthCents || r.actualCents !== 0 || r.lastYearCents !== 0)
      .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const revenue = rows('revenue');
  const expenses = rows('expense');
  const revenueTotals = totals((k) => sumCents(revenue.map((r) => r[k])));
  const expenseTotals = totals((k) => sumCents(expenses.map((r) => r[k])));
  return { revenue, expenses, revenueTotals, expenseTotals, resultTotals: totals((k) => revenueTotals[k] - expenseTotals[k]) };
}
