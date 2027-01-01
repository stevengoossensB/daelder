import { describe, expect, it } from 'vitest';
import { closedServiceDateText, correctedReversalText, movedReversalText, undoneCorrectionText } from './purchase-reversal';

// B242, B254: what a draft that replaces a reversed purchase says about its VAT.

const CLOSED = 'de btw van die periode is al afgesloten';

describe('what a draft that replaces a reversed document says', () => {
  it('where the reversal took the VAT from, and where this draft belongs', () => {
    const text = movedReversalText('2026-03-20', '2026-04-05');
    expect(text).toContain('waarvan de btw in het eerste kwartaal van 2026 staat');
    expect(text).toContain('uit de aangifte over het tweede kwartaal van 2026');
    expect(text).toContain('Geef dit concept daarom ook een factuurdatum in dat kwartaal');
    expect(text).toMatch(/hooguit EUR 1\.000.*suppletie/);
    expect(text).toMatch(/memoriaalboeking met btw-codes, met het totaal op Crediteuren bij dit stuk, en kies daarbij het eerste kwartaal van 2026 als het kwartaal dat ze verbetert\.$/);
  });

  it('nothing when both are in the same quarter', () => {
    expect(movedReversalText('2026-03-20', '2026-03-31')).toBeNull();
    expect(movedReversalText('2025-02-01', '2026-02-01')).not.toBeNull();
  });

  it('that the reversal is a correction, and this draft can be the other half of it (B254)', () => {
    const text = correctedReversalText({ year: 2026, quarter: 1 }, { year: 2026, quarter: 1 });
    expect(text).toMatch(/^Dit concept vervangt een stuk waarvan de tegenboeking een correctie is op de aangifte over het eerste kwartaal van 2026\. .*samen zijn ze het verschil\./);
    expect(text).toMatch(/Boek je het stuk niet opnieuw, dan is de hele btw van het oude stuk een correctie\.$/);
  });

  it('that the reversal corrects the later return in which the document went along (B254)', () => {
    const text = correctedReversalText({ year: 2026, quarter: 1 }, { year: 2026, quarter: 3 });
    expect(text).toContain('een correctie is op de aangifte over het derde kwartaal van 2026. Daarin was de btw van dat stuk verwerkt.');
    expect(text).toContain('Hoort de btw van dit concept in het eerste kwartaal van 2026, dan wordt het bij het boeken een correctie op die aangifte.');
    expect(text).not.toContain('samen zijn ze het verschil');
  });

  it('that the document was itself a correction and the reversal undid it, also while the quarter is reopened (B254, B255)', () => {
    const start = 'Dit concept vervangt een stuk dat een correctie was op de aangifte over het tweede kwartaal van 2026. De tegenboeking heeft die correctie opgeheven. ';
    expect(undoneCorrectionText({ year: 2026, quarter: 2 }, false)).toBe(`${start}Hoort de btw van dit concept ook in dat kwartaal, dan wordt het bij het boeken weer een correctie op die aangifte.`);
    expect(undoneCorrectionText({ year: 2026, quarter: 2 }, true)).toBe(`${start}Dat kwartaal is heropend. Hoort de btw van dit concept erin, dan komt ze bij het boeken in de aangifte over dat kwartaal zelf.`);
  });
});

describe('a service whose VAT belongs on a delivery date in a closed quarter (B166)', () => {
  const text = (replaced: Parameters<typeof closedServiceDateText>[2]) => closedServiceDateText('2026-03-31', CLOSED, replaced);

  it('a new document: the VAT may have been reported already', () => {
    expect(text(null)).toMatch(/^De btw van deze dienst hoort bij de leverdatum 31-03-2026, en de btw van die periode is al afgesloten\. Is die btw al aangegeven, kies dan de code zonder btw\./);
  });

  it('after a reversal in a later quarter: the VAT goes back into that one', () => {
    const t = text({ vatDate: '2026-03-31', reversalVatDate: '2026-04-05' });
    expect(t).toMatch(/heeft de btw uit het tweede kwartaal van 2026 gehaald\. Maak de leverdatum leeg en geef dit concept een factuurdatum in dat kwartaal/);
    expect(t).toMatch(/Kies geen code zonder btw/);
    expect(t).not.toContain('al aangegeven');
  });

  it('after a reversal in the same quarter: the VAT is in no return any more, so it is a correction', () => {
    const t = text({ vatDate: '2026-03-31', reversalVatDate: '2026-03-31' });
    expect(t).toMatch(/Maak de leverdatum leeg: de btw gaat dan mee in de aangifte van de factuurdatum\. Dat mag als de correctie over het eerste kwartaal van 2026 in totaal hooguit EUR 1\.000 is\./);
    expect(t).toMatch(/Kies geen code zonder btw/);
    expect(t).not.toContain('al aangegeven');
  });
});
