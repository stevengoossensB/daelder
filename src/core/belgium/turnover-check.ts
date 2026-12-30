import { type Cents } from '../money';
import { type VatComponent, type VatTag } from '../vat';
import { type Grid, gridContributions } from './grids';

/**
 * The turnover of a year in the books beside the turnover in its VAT returns (docs/beslissingen-belgie.md BE91).
 * Both come from the same journal lines, so the difference is not a guess: every line that counts on one side only, or
 * in another year, gets the reason why. Pure functions; nothing is booked.
 */

/** Sales on the return: the grids of outgoing transactions, less the credit notes in 48 and 49. */
export const TURNOVER_GRIDS = ['00', '01', '02', '03', '44', '45', '46', '47'] as const satisfies readonly Grid[];
export const CREDIT_NOTE_GRIDS = ['48', '49'] as const satisfies readonly Grid[];

/** Turnover in the books: class 70 of the chart. */
export const isTurnoverAccount = (code: string): boolean => code.startsWith('70');

export const TURNOVER_REASONS = ['in_other_return', 'from_other_year', 'accrual', 'asset_sale', 'outside_return', 'other_income', 'balance_account', 'no_vat_code'] as const;
export type TurnoverReason = (typeof TURNOVER_REASONS)[number];

export const TURNOVER_REASON_TITLES: Record<TurnoverReason, string> = {
  in_other_return: 'Omzet van dit jaar in de aangifte van een ander jaar',
  from_other_year: 'In de aangifte van dit jaar, omzet van een ander jaar',
  accrual: 'Verdeeld over twee jaren',
  asset_sale: 'Verkoop van een investering',
  outside_return: 'Vrijgesteld of buiten de btw',
  other_income: 'In de aangifte, maar niet op een omzetrekening',
  balance_account: 'In de aangifte, maar op een balansrekening',
  no_vat_code: 'Omzet zonder btw-code',
};

/** The reasons that can point to a mistake; the others follow from how the two are counted. */
const TO_CHECK: ReadonlySet<TurnoverReason> = new Set(['balance_account', 'no_vat_code']);
export const isExplained = (r: TurnoverReason): boolean => !TO_CHECK.has(r);

export interface TurnoverLine {
  entryId: string;
  entryNo: number;
  date: string;
  vatDate: string;
  sourceType: string;
  sourceId: string | null;
  description: string;
  accountCode: string;
  accountName: string;
  /** Debit is positive. */
  amountCents: Cents;
  /** A line with a sales VAT code that belongs in no grid (exempt, or outside VAT). */
  codeWithoutGrid: boolean;
  vatRubric: VatTag | null;
  vatComponent: VatComponent | null;
  /** The entry moves income to another year (BE31), or the proceeds of an asset out of turnover (BE30). */
  moves: 'accrual' | 'asset_sale' | null;
}

export interface TurnoverItem extends Pick<TurnoverLine, 'entryId' | 'entryNo' | 'date' | 'vatDate' | 'sourceType' | 'sourceId' | 'description'> {
  /** What this entry adds to books minus returns. */
  differenceCents: Cents;
}

export interface TurnoverGroup {
  reason: TurnoverReason;
  account: string;
  explained: boolean;
  /** Books minus returns. */
  differenceCents: Cents;
  items: TurnoverItem[];
}

export interface TurnoverPeriod {
  start: string;
  end: string;
  /** By booking date. */
  booksCents: Cents;
  /** By VAT date. */
  returnsCents: Cents;
}

export interface TurnoverCheck {
  year: number;
  booksCents: Cents;
  returnsCents: Cents;
  /** Books minus returns: exactly explained plus open. */
  differenceCents: Cents;
  explainedCents: Cents;
  openCents: Cents;
  grids: Partial<Record<Grid, Cents>>;
  periods: TurnoverPeriod[];
  groups: TurnoverGroup[];
}

const num = (n: bigint): Cents => (n === 0n ? 0 : Number(n));
const within = (d: string, p: { start: string; end: string }) => d >= p.start && d <= p.end;

/** What a line adds to the turnover on a return, whatever the year. */
function returned(l: TurnoverLine): Cents {
  const c = gridContributions(l);
  return TURNOVER_GRIDS.reduce((a, g) => a + (c[g] ?? 0), 0) - CREDIT_NOTE_GRIDS.reduce((a, g) => a + (c[g] ?? 0), 0);
}

const isSale = (l: TurnoverLine) => l.vatComponent === 'base' && l.vatRubric !== null && ([...TURNOVER_GRIDS, ...CREDIT_NOTE_GRIDS] as readonly string[]).includes(l.vatRubric);

function reasonOf(l: TurnoverLine, inBooks: boolean): TurnoverReason {
  if (isTurnoverAccount(l.accountCode)) {
    if (isSale(l)) return inBooks ? 'in_other_return' : 'from_other_year';
    if (l.moves) return l.moves;
    return l.codeWithoutGrid ? 'outside_return' : 'no_vat_code';
  }
  return /^[267]/.test(l.accountCode) ? 'other_income' : 'balance_account';
}

/**
 * Compares both sides for a year. `lines` holds at least every line of the year on class 70 and every line with a sales
 * grid by VAT date; the closing entry of a year is left out by itself.
 */
export function turnoverCheck(year: number, lines: readonly TurnoverLine[], periods: readonly { start: string; end: string }[]): TurnoverCheck {
  const whole = { start: `${year}-01-01`, end: `${year}-12-31` };
  const perPeriod = periods.map((p) => ({ start: p.start, end: p.end, books: 0n, returns: 0n }));
  const grids = new Map<Grid, bigint>();
  const groups = new Map<string, { reason: TurnoverReason; account: string; sum: bigint; items: Map<string, TurnoverItem & { sum: bigint }> }>();
  let books = 0n;
  let returns = 0n;
  for (const l of lines) {
    if (l.sourceType === 'year_close') continue;
    const inBooks = isTurnoverAccount(l.accountCode) && within(l.date, whole);
    const onReturn = isSale(l) && within(l.vatDate, whole);
    if (!inBooks && !onReturn) continue;
    const b = inBooks ? BigInt(-l.amountCents) : 0n;
    const r = onReturn ? BigInt(returned(l)) : 0n;
    books += b;
    returns += r;
    for (const p of perPeriod) {
      if (inBooks && within(l.date, p)) p.books += b;
      if (onReturn && within(l.vatDate, p)) p.returns += r;
    }
    if (onReturn) for (const [g, c] of Object.entries(gridContributions(l)) as [Grid, Cents][]) grids.set(g, (grids.get(g) ?? 0n) + BigInt(c));
    if (b === r) continue;
    const reason = reasonOf(l, inBooks);
    const account = `${l.accountCode} ${l.accountName}`;
    const key = `${reason}:${l.accountCode}`;
    const group = groups.get(key) ?? { reason, account, sum: 0n, items: new Map() };
    groups.set(key, group);
    group.sum += b - r;
    const item = group.items.get(l.entryId) ?? { entryId: l.entryId, entryNo: l.entryNo, date: l.date, vatDate: l.vatDate, sourceType: l.sourceType, sourceId: l.sourceId, description: l.description, differenceCents: 0, sum: 0n };
    item.sum += b - r;
    group.items.set(l.entryId, item);
  }
  const listed = [...groups.values()]
    .map((g) => ({
      reason: g.reason,
      account: g.account,
      explained: isExplained(g.reason),
      differenceCents: num(g.sum),
      items: [...g.items.values()].map(({ sum, ...i }) => ({ ...i, differenceCents: num(sum) })).sort((x, y) => x.entryNo - y.entryNo),
    }))
    // An entry and its reversal cancel out: then there is nothing to explain.
    .filter((g) => g.differenceCents !== 0)
    .sort((x, y) => TURNOVER_REASONS.indexOf(x.reason) - TURNOVER_REASONS.indexOf(y.reason) || x.account.localeCompare(y.account));
  const total = (explained: boolean) => num(listed.filter((g) => g.explained === explained).reduce((a, g) => a + BigInt(g.differenceCents), 0n));
  return {
    year,
    booksCents: num(books),
    returnsCents: num(returns),
    differenceCents: num(books - returns),
    explainedCents: total(true),
    openCents: total(false),
    grids: Object.fromEntries([...TURNOVER_GRIDS, ...CREDIT_NOTE_GRIDS].flatMap((g) => (grids.get(g) ? [[g, num(grids.get(g)!)]] : []))),
    periods: perPeriod.map((p) => ({ start: p.start, end: p.end, booksCents: num(p.books), returnsCents: num(p.returns) })),
    groups: listed,
  };
}

/** The facts of the groups that need a look, for the explanation in the year check: open amounts per account. */
export const openFingerprint = (c: Pick<TurnoverCheck, 'groups'>): string =>
  c.groups
    .filter((g) => !g.explained)
    .map((g) => `${g.reason}:${g.account.split(' ')[0]}:${g.differenceCents}`)
    .join(',');
