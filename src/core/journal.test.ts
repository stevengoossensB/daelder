import { describe, expect, it } from 'vitest';
import { type JournalLineDraft, UnbalancedEntryError, assertValidJournalLines, mergeLines, reverseLines, validateJournalLines } from './journal';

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
    ['rubric without component', [l('a', 100, { vatRubric: '03', vatCode: 'V21' }), l('b', -100)], ['rubric_without_component_or_code']],
    ['rubric without code', [l('a', 100, { vatRubric: '03', vatComponent: 'base' }), l('b', -100)], ['rubric_without_component_or_code']],
    ['component without rubric', [l('a', 100, { vatComponent: 'vat' }), l('b', -100)], ['component_without_rubric']],
    ['rubric, component and code', [l('a', 100, { vatRubric: '59', vatComponent: 'vat', vatCode: 'I21' }), l('b', -100)], []],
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
    const lines = [l('a', 121), l('b', -100, { vatRubric: '03', vatComponent: 'base', vatCode: 'V21' }), l('c', -21)];
    const rev = reverseLines(lines);
    expect(rev.map((x) => x.amountCents)).toEqual([-121, 100, 21]);
    expect(rev[1]?.vatRubric).toBe('03');
    expect(validateJournalLines(rev)).toEqual([]);
  });
});

describe('mergeLines', () => {
  it('merges equal keys and drops zero lines', () => {
    expect(mergeLines([l('a', 1), l('a', 2), l('b', 5), l('b', -5), l('c', -3)])).toEqual([l('a', 3), l('c', -3)]);
  });
});
