import { type VatDirection } from './vat';

/**
 * Whether an administration files VAT returns (B82): per quarter, or not at all. Without returns there is no
 * VAT in the books: VAT on a purchase is part of the costs, invoices have no VAT, and no journal line has a
 * VAT rubric (the database refuses it, 0016).
 */
export const VAT_PERIODS = ['quarter', 'none'] as const;
/** In Belgium per quarter or per month (docs/beslissingen-belgie.md BE5). */
export const BELGIAN_VAT_PERIODS = ['quarter', 'month'] as const;
export type VatPeriod = (typeof VAT_PERIODS | typeof BELGIAN_VAT_PERIODS)[number];

/** What both a VatCodeDef and a row of vat_codes have. */
interface CodeLike {
  code: string;
  direction: string;
  mechanism: string;
  baseRubric: string | null;
  vatRubric: string | null;
  deductionRubric: string | null;
}

/** Whether a VAT code computes VAT or ends up in a return, so that it cannot be used without VAT returns. */
export function belongsInVatReturn(c: CodeLike): boolean {
  return c.mechanism !== 'none' || c.baseRubric !== null || c.vatRubric !== null || c.deductionRubric !== null;
}

/** Te vorderen btw, Te betalen btw and Btw-afdracht: without VAT returns nothing is booked there (B115). */
export const VAT_ACCOUNT_ROLES: ReadonlySet<string | null> = new Set(['vat_payable', 'vat_receivable', 'vat_settlement']);

const STANDARD_CODE: Record<VatDirection, string> = { purchase: 'IGEEN', sales: 'VGEEN' };

/** The code the app itself puts on a line without VAT. It stays in use, so it cannot be archived (B239). */
export const isStandardCodeWithoutVat = (code: string): boolean => Object.values(STANDARD_CODE).includes(code);

/** The code for amounts without VAT in the books (IGEEN or VGEEN), or another one that does the same. */
export function codeWithoutVat<T extends CodeLike>(codes: Iterable<T>, direction: VatDirection): T | null {
  const fitting = [...codes].filter((c) => c.direction === direction && !belongsInVatReturn(c));
  return fitting.find((c) => c.code === STANDARD_CODE[direction]) ?? fitting[0] ?? null;
}

/** Dates that take no VAT entries any more, and why. An empty `from` is everything up to and including `to`. */
export interface ClosedVatRange {
  from: string;
  to: string;
  /** Dutch, to follow "maar". */
  reason: string;
  /** A quarter whose return is closed in the app: its VAT can be corrected (B250). */
  isReturn?: boolean;
}

/** Why this date takes no VAT entries any more, or null when it still does. */
export function vatClosedOn(ranges: readonly ClosedVatRange[], date: string): string | null {
  return ranges.find((r) => r.from <= date && date <= r.to)?.reason ?? null;
}
