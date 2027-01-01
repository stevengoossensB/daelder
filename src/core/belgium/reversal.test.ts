import { describe, expect, it } from 'vitest';
import { BELGIAN_REPLACED_TEXT, belgianClosedServiceDateText, belgianReversalNotice } from './reversal';

describe('reversing in a closed Belgian period (BE116)', () => {
  const texts = [belgianReversalNotice('stuk', 'de btw van die periode is al afgesloten'), belgianReversalNotice('boeking', 'de btw van die periode is al afgesloten'), BELGIAN_REPLACED_TEXT, belgianClosedServiceDateText('2026-02-10', 'de btw van die periode is al afgesloten')];

  it('says in which return the correction comes', () => {
    expect(texts[0]).toBe('De btw van dit stuk blijft in de aangifte waarin het staat, want de btw van die periode is al afgesloten. De tegenboeking haalt de btw uit de aangifte van de periode waarin je tegenboekt.');
    expect(texts[3]).toContain('10-02-2026');
  });

  it('never names the Dutch supplement, its limit or a quarter', () => {
    for (const text of texts) expect(text).not.toMatch(/suppletie|1\.000|Belastingdienst|kwartaal/);
  });
});
