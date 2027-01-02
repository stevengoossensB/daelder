import { describe, expect, it } from 'vitest';
import { type MissingPdf, missingPdfNotices, missingPdfText } from './missing-pdfs';

const missing = (number: string, reason: MissingPdf['reason'], over: Partial<MissingPdf> = {}): MissingPdf => ({ number, reason, kind: 'invoice', invoiceDate: '2026-06-15', customer: 'Klant BV', ...over });

describe('what the export of documents says about invoices without a pdf', () => {
  it('says nothing when every invoice has one', () => {
    expect(missingPdfNotices([])).toEqual([]);
    expect(missingPdfText([])).toBeNull();
  });

  it('names one invoice whose pdf could not be made, and points to the list', () => {
    expect(missingPdfNotices([missing('2026-0001', 'failed')])).toEqual([
      'Van 1 verkoopfactuur kon geen pdf worden gemaakt, dus die zit niet in de zip: 2026-0001. Maak de export later nog een keer.',
      'De hele lijst staat in niet-in-de-export.txt in de zip.',
    ]);
  });

  it('names five at most and counts the others', () => {
    const seven = [1, 2, 3, 4, 5, 6, 7].map((n) => missing(`2026-000${n}`, 'failed'));
    expect(missingPdfNotices(seven)[0]).toBe('Van 7 verkoopfacturen kon geen pdf worden gemaakt, dus die zitten niet in de zip: 2026-0001, 2026-0002, 2026-0003, 2026-0004, 2026-0005 en nog 2. Maak de export later nog een keer.');
  });

  it('says how many are left for the next export, and where the original of an imported invoice is', () => {
    expect(missingPdfNotices([missing('V-1', 'imported'), missing('V-2', 'imported'), missing('2026-0009', 'left')])).toEqual([
      'De export maakt per keer hooguit een halve minuut lang pdf\'s die er nog niet zijn. Van 1 verkoopfactuur is er nog geen, dus die zit niet in de zip. Maak de export nog een keer, dan gaat hij verder.',
      '2 verkoopfacturen komen uit je vorige pakket en zitten niet in de zip: V-1, V-2. Daelder maakt daar geen pdf van. De originelen staan in dat pakket.',
      'De hele lijst staat in niet-in-de-export.txt in de zip.',
    ]);
    expect(missingPdfNotices([missing('V-1', 'imported')])[0]).toBe('1 verkoopfactuur komt uit je vorige pakket en zit niet in de zip: V-1. Daelder maakt daar geen pdf van. Het origineel staat in dat pakket.');
  });

  it('lists every one of them in the file, per reason', () => {
    const text = missingPdfText([missing('V-1', 'imported', { invoiceDate: '2024-12-02' }), missing('2026-0001', 'failed'), missing('2026-0002', 'left', { kind: 'credit_note' })])!;
    expect(text.split('\r\n')).toEqual([
      '\ufeffVerkoopfacturen waarvan geen pdf in deze zip zit',
      '',
      'De pdf kon niet worden gemaakt. Maak de export later nog een keer.',
      '- Factuur 2026-0001 van 15-06-2026, Klant BV',
      '',
      'De pdf is nog niet gemaakt. De export doet dat per keer hooguit een halve minuut lang. Maak de export nog een keer, dan gaat hij verder.',
      '- Creditfactuur 2026-0002 van 15-06-2026, Klant BV',
      '',
      'De factuur komt uit je vorige pakket. Daelder maakt daar geen pdf van. Het origineel staat in dat pakket.',
      '- Factuur V-1 van 02-12-2024, Klant BV',
      '',
    ]);
  });
});
