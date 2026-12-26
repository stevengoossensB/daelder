import { isCorrectionGrid } from './belgium/vat-correction';
import { type Cents } from './money';
import { type VatComponent, type VatTag } from './vat';

/** One journal line. Positive is debit, negative is credit. */
export interface JournalLineDraft {
  accountId: string;
  amountCents: Cents;
  description?: string | null;
  vatCode?: string | null;
  vatRubric?: VatTag | null;
  vatComponent?: VatComponent | null;
}

export type JournalValidationError =
  | { code: 'too_few_lines' }
  | { code: 'not_integer'; line: number }
  | { code: 'zero_amount'; line: number }
  | { code: 'unbalanced'; differenceCents: Cents }
  | { code: 'rubric_without_component_or_code'; line: number }
  | { code: 'component_without_rubric'; line: number };

export function validateJournalLines(lines: readonly JournalLineDraft[]): JournalValidationError[] {
  const errors: JournalValidationError[] = [];
  if (lines.length < 2) errors.push({ code: 'too_few_lines' });
  let sum = 0n;
  lines.forEach((l, i) => {
    if (!Number.isSafeInteger(l.amountCents)) {
      errors.push({ code: 'not_integer', line: i });
      return;
    }
    if (l.amountCents === 0) errors.push({ code: 'zero_amount', line: i });
    // A Belgian VAT correction belongs to no invoice and has no VAT code (BE28).
    const correction = l.vatComponent === 'vat' && isCorrectionGrid(l.vatRubric);
    if (l.vatRubric && !correction && (!l.vatComponent || !l.vatCode)) errors.push({ code: 'rubric_without_component_or_code', line: i });
    if (l.vatComponent && !l.vatRubric) errors.push({ code: 'component_without_rubric', line: i });
    sum += BigInt(l.amountCents);
  });
  if (sum !== 0n) errors.push({ code: 'unbalanced', differenceCents: Number(sum) });
  return errors;
}

/** The first day an entry can have. Closing starts at the first entry, and no year before this one can be closed. */
export const FIRST_ENTRY_YEAR = 2000;

export class EntryDateError extends Error {
  constructor(public readonly date: string) {
    super(`Entry date ${date} is before ${FIRST_ENTRY_YEAR} or more than a year ahead`);
  }
}

/** The last day an entry can have: a year from now, so that 2062 is refused but booking ahead is not (B121). */
export function lastEntryDate(today: string): string {
  return `${String(Number(today.slice(0, 4)) + 1).padStart(4, '0')}${today.slice(4)}`;
}

/**
 * Refuses a date with a mistyped year: entries are never deleted. One in 0026 would block every closing, one in
 * 2062 is missing from the figures and can only be reversed in 2062. A reversal cannot be dated before its
 * original, so it may be as late as `originalDate`.
 */
export function assertEntryDate(date: string, today: string, originalDate = ''): void {
  if (date < `${FIRST_ENTRY_YEAR}-01-01` || (date > lastEntryDate(today) && date > originalDate)) throw new EntryDateError(date);
}

export class UnbalancedEntryError extends Error {
  constructor(public readonly errors: JournalValidationError[]) {
    super(`Invalid journal entry: ${errors.map((e) => e.code).join(', ')}`);
  }
}

export function assertValidJournalLines(lines: readonly JournalLineDraft[]): void {
  const errors = validateJournalLines(lines);
  if (errors.length > 0) throw new UnbalancedEntryError(errors);
}

export function isBalanced(lines: readonly JournalLineDraft[]): boolean {
  return validateJournalLines(lines).length === 0;
}

/** The reversal of an entry: the same lines with the opposite sign. */
export function reverseLines(lines: readonly JournalLineDraft[]): JournalLineDraft[] {
  return lines.map((l) => ({ ...l, amountCents: -l.amountCents }));
}

/** Merges lines with the same account and VAT attributes; drops zero lines. Order of first appearance. */
export function mergeLines(lines: readonly JournalLineDraft[]): JournalLineDraft[] {
  const map = new Map<string, JournalLineDraft>();
  for (const l of lines) {
    const key = [l.accountId, l.vatCode ?? '', l.vatRubric ?? '', l.vatComponent ?? '', l.description ?? ''].join('|');
    const prev = map.get(key);
    if (prev) prev.amountCents += l.amountCents;
    else map.set(key, { ...l });
  }
  return [...map.values()].filter((l) => l.amountCents !== 0);
}
