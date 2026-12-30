import { describe, expect, it } from 'vitest';
import { languageFromCookies } from './languages';
import { Translator, fill, notation } from './translate';

describe('notation', () => {
  it('writes amounts, percentages and dates as the language does', () => {
    expect(notation('fr', 'EUR 1.234,56')).toBe('EUR 1\u00a0234,56');
    expect(notation('en', 'EUR -1.234.567,89')).toBe('EUR -1,234,567.89');
    expect(notation('en', '33,33%')).toBe('33.33%');
    expect(notation('fr', '31-12-2026')).toBe('31/12/2026');
    expect(notation('fr', 'Augustus')).toBe('Août');
    expect(notation('en', 'Januari 2')).toBe('Januari 2');
    expect(notation('fr', '1 januari 2027')).toBe('1er janvier 2027');
    expect(notation('en', '3 maart 2026 om 14:05')).toBe('3 March 2026 at 14:05');
  });

  it('leaves years, account numbers, codes and names alone', () => {
    for (const value of ['2026', '451200', '1.234', '0123.456.749', 'BE0123456749', 'Bakkerij 12,5 graden', '2026-12-31']) {
      expect(notation('en', value)).toBe(value);
    }
  });

  it('changes nothing in Dutch', () => {
    expect(notation('nl', 'EUR 1.234,56')).toBe('EUR 1.234,56');
  });
});

describe('Translator', () => {
  const t = new Translator('en', {
    Opslaan: 'Save',
    'Factuur {0} is niet betaald.': 'Invoice {0} has not been paid.',
    'Er staat nog {0} open bij {1}.': 'At {1} {0} is still open.',
    'Probeer het opnieuw.': 'Try again.',
    'Nog {0} te gaan': '{0} to go',
    facturen: 'invoices',
    '{0}: {1}': '{0}: {1}',
  });

  it('keeps the spaces around a text and leaves what it does not know', () => {
    expect(t.text(' Opslaan ')).toBe(' Save ');
    expect(t.text('Onbekend')).toBe('Onbekend');
    expect(t.text('constructor')).toBe('constructor');
  });

  it('recognises a message that was put together elsewhere, with its values in the notation of the language', () => {
    expect(t.message('Er staat nog EUR 1.234,56 open bij Jansen & Zn.')).toBe('At Jansen & Zn EUR 1,234.56 is still open.');
    expect(t.message('Nog 3 facturen te gaan')).toBe('3 invoices to go');
  });

  it('recognises a message with a part that is only there sometimes', () => {
    const t = new Translator('en', { 'De kosten{0} tellen dubbel.': 'The costs{0} count twice.', 'en de btw': 'and the VAT' });
    expect(t.message('De kosten tellen dubbel.')).toBe('The costs count twice.');
    expect(t.message('De kosten en de btw tellen dubbel.')).toBe('The costs and the VAT count twice.');
  });

  it('translates a row of sentences one by one', () => {
    expect(t.message('Factuur 2026-0001 is niet betaald. Probeer het opnieuw.')).toBe('Invoice 2026-0001 has not been paid. Try again.');
  });

  it('never takes a name for a text with little of its own', () => {
    expect(t.message('Jansen: Opslag')).toBe('Jansen: Opslag');
  });
});

describe('fill', () => {
  it('puts each value in its place', () => expect(fill('{1} of {0}', [3, 1])).toBe('1 of 3'));
});

describe('languageFromCookies', () => {
  it('reads the choice, and is Dutch without a valid one', () => {
    expect(languageFromCookies('a=b; daelder_language=fr')).toBe('fr');
    expect(languageFromCookies('daelder_language=xx')).toBe('nl');
    expect(languageFromCookies(undefined)).toBe('nl');
  });
});
