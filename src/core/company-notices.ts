import { type Cents } from './money';
import { type ReportAccount, type ReportLine, isResultOfEarlierYears } from './reports';

/** Signals for a bv, no advice (PLAN.md fase 11, B87, B119, B120, B249). Pure functions. */

export interface CompanyNotice {
  code: string;
  message: string;
}

export const longDate = (iso: string) => new Intl.DateTimeFormat('nl-NL', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

export interface AnnualAccountsDates {
  /** The board prepares the accounts within 5 months. */
  prepareBy: string;
  /** The shareholders adopt them within 2 months after that. */
  adoptBy: string;
  /** Filing within 8 days after adoption. */
  fileBy: string;
  /**
   * Filing when every shareholder is a director too, without an extension: signing by all directors is the adoption
   * then (BW 2:210 lid 5), so the 2 months for the shareholders do not apply. 5 months and 8 days after the year.
   */
  fileByAllDirectorsWithoutExtension: string;
  /** Filing when every shareholder is a director too, with the longest extension: 10 months and 8 days after the year. */
  fileByAllDirectors: string;
  /** With the longest extension: 12 months after the year. */
  latestFileBy: string;
}

/** The terms for the accounts of a fiscal year that is a calendar year. */
export function annualAccountsDates(year: number): AnnualAccountsDates {
  const y = String(year + 1).padStart(4, '0');
  return {
    prepareBy: `${y}-05-31`,
    adoptBy: `${y}-07-31`,
    fileBy: `${y}-08-08`,
    fileByAllDirectorsWithoutExtension: `${y}-06-08`,
    fileByAllDirectors: `${y}-11-08`,
    latestFileBy: `${y}-12-31`,
  };
}

/**
 * The years before that of `date` whose result is not appropriated yet, oldest first (B249). `[null]` when there is
 * an amount that cannot be put on a year.
 *
 * Counts what stays on Onverdeeld resultaat (the account with the role `equity`) once every earlier year is closed:
 * the results of those years and everything booked on the account but closings, on whatever day. A closing only moves
 * a result to the account, so it makes no difference. What is left is then put on the latest years, because the
 * oldest result is appropriated first, as the appropriation of the app does (B117). A loss and a profit on the
 * account take each other away, so what is left of a loss can sit in a later profit.
 */
export function unappropriatedYears(accounts: readonly ReportAccount[], lines: readonly ReportLine[], date: string): (number | null)[] {
  const current = Number(date.slice(0, 4));
  const unappropriated = accounts.find((a) => a.systemRole === 'equity')?.id;
  const onResult = new Set(accounts.filter((a) => a.type === 'revenue' || a.type === 'expense').map((a) => a.id));
  // Credit positive.
  const perYear = new Map<number, bigint>();
  let left = 0n;
  // From an opening balance: a result of a year that is not in the books.
  let fromBefore = 0n;
  let booked = false;
  for (const l of lines) {
    if (l.date > date || l.fiscalYearClosingId) continue;
    const cents = -BigInt(l.amountCents);
    if (onResult.has(l.accountId) && !isResultOfEarlierYears(l)) {
      const year = Number(l.date.slice(0, 4));
      if (year >= current) continue;
      perYear.set(year, (perYear.get(year) ?? 0n) + cents);
      left += cents;
    } else if (onResult.has(l.accountId) || l.accountId === unappropriated) {
      left += cents;
      booked = true;
      if (l.sourceType === 'opening_balance') fromBefore += cents;
    }
  }
  if (left === 0n) return [];

  const latestFirst = [...perYear].filter(([, cents]) => cents !== 0n).sort(([a], [b]) => b - a);
  const yearsOf = (count: number) => latestFirst.slice(0, count).map(([year]) => year).reverse();
  // Nothing but closings ever came on the account, so every result is still there.
  if (!booked) return yearsOf(latestFirst.length);
  // A debit amount without a loss behind it: more was appropriated or paid out than there was, as with a dividend in
  // advance. That is no result that waits.
  if (left < 0n && fromBefore >= 0n && !latestFirst.some(([, cents]) => cents < 0n)) return [];
  let sum = 0n;
  const sums = latestFirst.map(([, cents]) => (sum += cents));
  const exact = sums.indexOf(left);
  if (exact >= 0) return yearsOf(exact + 1);
  // A part of the oldest of them is appropriated. That can only be told while the results are all a profit or all a loss.
  const sign = (n: bigint) => n > 0n;
  const other = latestFirst.findIndex(([, cents]) => sign(cents) !== sign(left));
  const size = (n: bigint) => (n < 0n ? -n : n);
  const part = sums.slice(0, other < 0 ? undefined : other).findIndex((s) => size(s) > size(left));
  return part >= 0 ? yearsOf(part + 1) : [null];
}

/** The notice about the oldest of those years, with the terms for its accounts (B87, B119, B249); null when there is none. */
export function annualAccountsNotice(years: readonly (number | null)[], date: string): CompanyNotice | null {
  const [year, ...later] = years;
  if (year === undefined) return null;
  const notice = (...sentences: string[]) => ({ code: 'annual_accounts', message: sentences.filter(Boolean).join(' ') });
  // From an opening balance or an auditfile, or an amount that fits no year.
  if (year === null) {
    return notice('Op Onverdeeld resultaat blijft een bedrag staan dat bij geen jaar in de boeken past. Daelder kan daarom niet zien van welk jaar er nog een resultaat moet worden bestemd, en noemt geen termijnen voor de jaarrekening.');
  }
  const d = annualAccountsDates(year);
  const [adoptBy, allDirectors, allDirectorsExtended, latest] = [d.adoptBy, d.fileByAllDirectorsWithoutExtension, d.fileByAllDirectors, d.latestFileBy].map(longDate);
  const others = later.filter((y) => y !== null).map(String);
  const start = [`Het resultaat van ${year} is nog niet bestemd.`, others.length > 0 ? `Dat van ${new Intl.ListFormat('nl').format(others)} ook niet.` : ''];
  const statutes = 'Je statuten kunnen anders bepalen.';
  // Each date in the present tense up to and including the day itself.
  const allOver = date > d.latestFileBy;
  const filing =
    date <= d.fileByAllDirectorsWithoutExtension
      ? `is dan zonder uitstel uiterlijk ${allDirectors} en met uitstel`
      : `was dan zonder uitstel uiterlijk ${allDirectors} en ${date <= d.fileByAllDirectors ? 'is ' : ''}met uitstel`;
  const byShareholders = [
    `${allOver ? 'Waren' : 'Zijn'} alle aandeelhouders ook bestuurder, dan ${allOver ? 'was' : 'is'} ondertekenen meestal vaststellen: deponeren ${filing} uiterlijk ${allDirectorsExtended}.`,
    `In andere gevallen ${allOver ? 'was' : 'is'} deponeren met uitstel uiterlijk ${latest}.`,
  ];
  if (date <= d.adoptBy) {
    return notice(...start, `Zonder uitstel moet de jaarrekening uiterlijk ${adoptBy} zijn vastgesteld en binnen acht dagen daarna zijn gedeponeerd bij KVK.`, ...byShareholders, statutes);
  }
  // The app only knows the appropriation (B119), so a term that is over does not mean it was missed.
  const unknown = 'Daelder weet niet of de jaarrekening al is vastgesteld of gedeponeerd.';
  if (!allOver) {
    return notice(
      ...start,
      // Filing is still in time in the first eight days, for accounts adopted on the last one.
      `De termijn om de jaarrekening zonder uitstel vast te stellen is voorbij: dat was ${adoptBy}. Deponeren bij KVK moet binnen acht dagen na het vaststellen.`,
      ...byShareholders,
      statutes,
      unknown,
    );
  }
  return notice(
    ...start,
    `De termijnen voor de jaarrekening van ${year} zijn voorbij. Zonder uitstel moest ze uiterlijk ${adoptBy} zijn vastgesteld en binnen acht dagen daarna zijn gedeponeerd bij KVK.`,
    ...byShareholders,
    statutes,
    unknown,
  );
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
