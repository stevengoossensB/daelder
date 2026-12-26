import { type Cents, MoneyError, formatEuro } from '../money';

/**
 * Payroll totals of the social secretariat: the entry follows the documents, and what the books or the payments show
 * otherwise is a difference to explain (docs/beslissingen-belgie.md BE38). Totals only, nothing per person.
 */
export interface PayrollTotals {
  /** Gross pay in money, without benefits in kind. */
  staffGrossCents: Cents;
  directorGrossCents: Cents;
  /** Social security paid by the employer and withheld from the employee. */
  employerCents: Cents;
  employeeCents: Cents;
  withholdingCents: Cents;
  /** Other amounts withheld, such as the employee's part of meal vouchers. */
  otherCents: Cents;
  netCents: Cents;
}

/** What gross less deductions differs from net; 0 when the totals are right. */
export const payrollGap = (t: PayrollTotals): Cents => t.staffGrossCents + t.directorGrossCents - t.employeeCents - t.withholdingCents - t.otherCents - t.netCents;

export function payrollEntry(t: PayrollTotals): { account: string; cents: Cents }[] {
  const gap = payrollGap(t);
  if (gap !== 0) throw new MoneyError(`Bruto min de inhoudingen is ${formatEuro(Math.abs(gap))} ${gap > 0 ? 'meer' : 'minder'} dan het nettoloon. Kijk de bedragen na op het document.`);
  return [
    { account: '620000', cents: t.staffGrossCents },
    { account: '618000', cents: t.directorGrossCents },
    { account: '621000', cents: t.employerCents },
    { account: '454000', cents: 0 - t.employerCents - t.employeeCents },
    { account: '453000', cents: 0 - t.withholdingCents },
    { account: '489000', cents: 0 - t.otherCents },
    { account: '455000', cents: 0 - t.netCents },
  ].filter((l) => l.cents !== 0);
}

export const PAYROLL_COSTS = ['620000', '618000', '621000'] as const;
export const PAYROLL_DEBTS = ['453000', '454000', '455000'] as const;
export const PAYROLL_KEYS = [...PAYROLL_COSTS, ...PAYROLL_DEBTS] as const;
export type PayrollKey = (typeof PAYROLL_KEYS)[number];
export const PAYROLL_LABELS: Record<PayrollKey, string> = { '620000': 'Brutoloon personeel', '618000': 'Bezoldiging bestuurders', '621000': 'Werkgeversbijdragen', '453000': 'Bedrijfsvoorheffing', '454000': 'Sociale zekerheid', '455000': 'Nettoloon' };

export interface PayrollBooks {
  /** Balance of the year on each cost account. */
  costs: Record<(typeof PAYROLL_COSTS)[number], Cents>;
  /** Owed at the start of the year. */
  opening: Record<(typeof PAYROLL_DEBTS)[number], Cents>;
  paid: Record<(typeof PAYROLL_DEBTS)[number], Cents>;
  /** Paid in January after the year: often what is still open. */
  paidJanuary: Record<(typeof PAYROLL_DEBTS)[number], Cents>;
}

export interface PayrollRow {
  key: PayrollKey;
  documentCents: Cents;
  /** Costs: what is booked. Debts: what was paid. */
  bookedCents: Cents;
  openingCents: Cents;
  paidJanuaryCents: Cents;
  /** Costs: booked less documents. Debts: paid less what was owed. */
  differenceCents: Cents;
}

export function payrollComparison(statements: readonly PayrollTotals[], books: PayrollBooks): PayrollRow[] {
  const sum = (f: (t: PayrollTotals) => Cents) => statements.reduce((n, t) => n + f(t), 0);
  const documents: Record<PayrollKey, Cents> = {
    '620000': sum((t) => t.staffGrossCents), '618000': sum((t) => t.directorGrossCents), '621000': sum((t) => t.employerCents),
    '453000': sum((t) => t.withholdingCents), '454000': sum((t) => t.employerCents + t.employeeCents), '455000': sum((t) => t.netCents),
  };
  return [
    ...PAYROLL_COSTS.map((key) => ({ key, documentCents: documents[key], bookedCents: books.costs[key], openingCents: 0, paidJanuaryCents: 0, differenceCents: books.costs[key] - documents[key] })),
    ...PAYROLL_DEBTS.map((key) => ({ key, documentCents: documents[key], bookedCents: books.paid[key], openingCents: books.opening[key], paidJanuaryCents: books.paidJanuary[key], differenceCents: books.paid[key] - books.opening[key] - documents[key] })),
  ];
}
