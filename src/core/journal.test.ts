import { describe, expect, it } from 'vitest';
import { EntryDateError, type JournalLineDraft, UnbalancedEntryError, assertEntryDate, assertValidJournalLines, lastEntryDate, mergeLines, reverseLines, validateJournalLines } from './journal';

const l = (accountId: string, amountCents: number, extra: Partial<JournalLineDraft> = {}): JournalLineDraft => ({ accountId, amountCents, ...extra });

describe('validateJournalLines', () => {
  it.each<[string, JournalLineDraft[], string[]]>([
    ['balanced', [l('a', 100), l('b', -100)], []],
    ['balanced with three lines', [l('a', 121), l('b', -100), l('c', -21)], []],
    ['one line', [l('a', 0)], ['too_few_lines', 'zero_amount']],
    ['no lines', [], ['too_few_lines']],
    ['unbalanced', [l('a', 100), l('b', -99)], ['unbalanced']],
    ['zero line', [l('a', 100), l('b', -100), l('c', 0)], ['zero_amount']],
    ['float amount', [l('a', 0.5), l('b', -0.5)], ['not_integer', 'not_integer']],
    ['rubric without component', [l('a', 100, { vatRubric: '1a', vatCode: 'V21' }), l('b', -100)], ['rubric_without_component_or_code']],
    ['rubric without code', [l('a', 100, { vatRubric: '1a', vatComponent: 'base' }), l('b', -100)], ['rubric_without_component_or_code']],
    ['component without rubric', [l('a', 100, { vatComponent: 'vat' }), l('b', -100)], ['component_without_rubric']],
    ['rubric, component and code', [l('a', 100, { vatRubric: '5b', vatComponent: 'vat', vatCode: 'I21' }), l('b', -100)], []],
  ])('%s', (_name, lines, codes) => {
    expect(validateJournalLines(lines).map((e) => e.code)).toEqual(codes);
  });

  it('reports the difference of an unbalanced entry', () => {
    expect(validateJournalLines([l('a', 100), l('b', -90)])).toEqual([{ code: 'unbalanced', differenceCents: 10 }]);
  });

  it('assertValidJournalLines throws UnbalancedEntryError', () => {
    expect(() => assertValidJournalLines([l('a', 1), l('b', 1)])).toThrow(UnbalancedEntryError);
  });
});

describe('reverseLines', () => {
  it('negates every line and stays balanced', () => {
    const lines = [l('a', 121), l('b', -100, { vatRubric: '1a', vatComponent: 'base', vatCode: 'V21' }), l('c', -21)];
    const rev = reverseLines(lines);
    expect(rev.map((x) => x.amountCents)).toEqual([-121, 100, 21]);
    expect(rev[1]?.vatRubric).toBe('1a');
    expect(validateJournalLines(rev)).toEqual([]);
  });
});

describe('mergeLines', () => {
  it('merges equal keys and drops zero lines', () => {
    expect(mergeLines([l('a', 1), l('a', 2), l('b', 5), l('b', -5), l('c', -3)])).toEqual([l('a', 3), l('c', -3)]);
  });
});

describe('the date of an entry', () => {
  it('is refused before 2000 and more than a year ahead', () => {
    for (const d of ['0026-03-01', '1999-12-31', '2027-12-27', '2062-03-01']) expect(() => assertEntryDate(d, '2026-12-26'), d).toThrow(EntryDateError);
    for (const d of ['2000-01-01', '2026-12-26', '2027-12-26']) expect(() => assertEntryDate(d, '2026-12-26'), d).not.toThrow();
    expect(lastEntryDate('2028-02-29')).toBe('2029-02-29');
    expect(() => assertEntryDate('2029-02-28', '2028-02-29')).not.toThrow();
    expect(() => assertEntryDate('2029-03-01', '2028-02-29')).toThrow(EntryDateError);
    // A reversal: up to a year ahead, or up to the date of an original that is later.
    expect(() => assertEntryDate('2027-12-26', '2026-12-26', '2026-03-01')).not.toThrow();
    expect(() => assertEntryDate('2027-12-27', '2026-12-26', '2026-03-01')).toThrow(EntryDateError);
    expect(() => assertEntryDate('2062-03-01', '2026-12-26', '2062-03-01')).not.toThrow();
    expect(() => assertEntryDate('2062-03-02', '2026-12-26', '2062-03-01')).toThrow(EntryDateError);
  });
});
