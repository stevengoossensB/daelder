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
    expect(belgianVatNote('fr', notes.find((n) => n.startsWith('Verlegging'))!)).toMatch(/^Autoliquidation\. .+ Verlegging van heffing\./);
  });

  it('gives the whole reason in the language, with the article of the law (BE84)', () => {
    const note = (code: string) => BELGIAN_VAT_CODES.find((c) => c.code === code)!.invoiceNote!;
    const contractor = notes.find((n) => n.startsWith('Verlegging'))!;
    expect(belgianVatNote('fr', contractor)).toBe(
      `Autoliquidation. En l’absence de contestation par écrit, dans un délai d’un mois à compter de la réception de la facture, le client est présumé reconnaître qu’il est un assujetti tenu au dépôt de déclarations périodiques. Si cette condition n’est pas remplie, le client endossera, par rapport à cette condition, la responsabilité quant au paiement de la taxe, des intérêts et des amendes dus. ${contractor}`,
    );
    expect(belgianVatNote('fr', note('VVRIJ'))).toBe(`Exempté de la TVA\u00a0: article 44 du Code de la TVA. ${note('VVRIJ')}`);
    // Every standard text that names an article does so in every language.
    for (const n of notes) for (const l of ['en', 'de', 'fr'] as const) {
      const own = belgianVatNote(l, n)!.slice(0, -n.length);
      for (const [article] of n.matchAll(/\d+(bis)?(\/\d+)?/g)) expect(own, `${l}: ${n}`).toContain(article);
    }
    // The clause of the user is not the standard one, so only its first words are known.
    expect(belgianVatNote('fr', 'Vrijgesteld van btw: eigen tekst')).toBe('Exempté de la TVA. Vrijgesteld van btw: eigen tekst');
  });

  it('leaves a text of the user alone', () => {
    expect(belgianVatNote('fr', 'Régime particulier')).toBe('Régime particulier');
    expect(belgianVatNote('en', null)).toBeNull();
  });
});
