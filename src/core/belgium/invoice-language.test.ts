import { describe, expect, it } from 'vitest';
import { INVOICE_LANGUAGES, invoiceLabels } from '../invoice-language';
import { belgianInvoiceLabels, belgianVatNote, invoiceLabelsFor } from './invoice-language';
import { BELGIAN_VAT_CODES } from './seed-data';

// docs/beslissingen-belgie.md BE63

describe('the words on a Belgian invoice', () => {
  it('differ from the Dutch ones where Belgium says it differently', () => {
    expect(belgianInvoiceLabels('nl')).toMatchObject({ creditNote: 'Creditnota', vatId: 'Btw-nummer', companyRegister: 'RPR', invoice: 'Factuur' });
    expect(belgianInvoiceLabels('fr')).toMatchObject({ creditNote: 'Note de crédit', totalExclVat: 'Total HTVA', companyRegister: 'RPM', invoice: 'Facture' });
  });

  it('change nothing for a Dutch administration', () => {
    for (const l of INVOICE_LANGUAGES) expect(invoiceLabelsFor('NL', l)).toBe(invoiceLabels(l));
    expect(invoiceLabelsFor(undefined, 'nl')).toBe(invoiceLabels('nl'));
  });
});

describe('belgianVatNote', () => {
  const notes = BELGIAN_VAT_CODES.flatMap((c) => c.invoiceNote ?? []);

  it('keeps the Dutch reason, with words of the language in front for every standard text', () => {
    expect(notes.length).toBeGreaterThan(4);
    for (const note of notes) {
      expect(belgianVatNote('nl', note)).toBe(note);
      for (const l of ['en', 'de', 'fr'] as const) expect(belgianVatNote(l, note)).toMatch(new RegExp(`^.+\\. ${note.slice(0, 15)}`));
    }
    expect(belgianVatNote('fr', notes.find((n) => n.startsWith('Verlegging'))!)).toMatch(/^Autoliquidation\. Verlegging van heffing\./);
  });

  it('leaves a text of the user alone', () => {
    expect(belgianVatNote('fr', 'Régime particulier')).toBe('Régime particulier');
    expect(belgianVatNote('en', null)).toBeNull();
  });
});
