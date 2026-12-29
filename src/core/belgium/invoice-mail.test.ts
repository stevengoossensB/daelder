import { describe, expect, it } from 'vitest';
import { INVOICE_LANGUAGES } from '../invoice-language';
import { DEFAULT_MAIL_TEXTS, MAIL_KINDS, mailTemplateErrors } from '../invoice-mail';
import { defaultMailText } from './invoice-mail';

// docs/beslissingen-belgie.md BE64

describe('defaultMailText', () => {
  it('is the usual text for a Dutch administration', () => {
    for (const kind of MAIL_KINDS) for (const l of INVOICE_LANGUAGES) expect(defaultMailText('NL', kind, l)).toEqual(DEFAULT_MAIL_TEXTS[kind][l]);
  });

  it('asks for the communication on a Belgian invoice, in every language', () => {
    for (const l of INVOICE_LANGUAGES) {
      const text = defaultMailText('BE', 'invoice', l);
      expect(text.body).not.toBe(DEFAULT_MAIL_TEXTS.invoice[l].body);
      expect(mailTemplateErrors(text)).toEqual([]);
    }
    expect(defaultMailText('BE', 'invoice', 'nl').body).toContain('op {iban}, met de mededeling die op de factuur staat.');
  });

  it('says credit note as Belgium does', () => {
    const nl = defaultMailText('BE', 'credit_note', 'nl');
    expect(nl.subject).toBe('Creditnota {factuurnummer} van {bedrijfsnaam}');
    expect(nl.body).toContain('vind je creditnota {factuurnummer}');
    expect(`${nl.subject}${nl.body}`).not.toMatch(/creditfactuur/i);
    const fr = defaultMailText('BE', 'credit_note', 'fr');
    expect(fr.subject).toMatch(/^Note de crédit /);
    expect(fr.body).toContain('ci-joint la note de crédit {factuurnummer}');
    expect(`${fr.subject}${fr.body}`).not.toMatch(/l’avoir|Avoir /);
  });
});
