import { describe, expect, it } from 'vitest';
import { isBookkeepingCountry } from './countries';
import { isSupportedLegalForm, legalFormsOf } from './legal-forms';
import { BELGIAN_TAGS, RUBRICS, VAT_TAGS, creditNoteRubric, isDutchRubric } from './vat';

describe('the bookkeeping country', () => {
  it('knows the Netherlands and Belgium', () => {
    expect(['NL', 'BE', 'DE', ''].map(isBookkeepingCountry)).toEqual([true, true, false, false]);
  });

  it('a company is only supported in Belgium', () => {
    expect(isSupportedLegalForm('company')).toBe(false);
    expect(isSupportedLegalForm('company', 'BE')).toBe(true);
    expect(isSupportedLegalForm('sole_proprietorship')).toBe(true);
    expect(isSupportedLegalForm('sole_proprietorship', 'BE')).toBe(true);
    expect(legalFormsOf('NL').map((f) => f.id)).toContain('private_limited');
    expect(legalFormsOf('BE').map((f) => f.id)).toContain('company');
  });

  it('the rubrics of both returns do not overlap, so a tag tells its country', () => {
    expect(new Set(VAT_TAGS).size).toBe(RUBRICS.length + BELGIAN_TAGS.length);
    expect(RUBRICS.every(isDutchRubric)).toBe(true);
    expect(BELGIAN_TAGS.some(isDutchRubric)).toBe(false);
  });

  it('a Dutch credit note stays in the rubric of the invoice', () => {
    for (const r of RUBRICS) expect(creditNoteRubric({ direction: 'purchase', mechanism: 'reverse_charge' }, r)).toBe(r);
  });
});
