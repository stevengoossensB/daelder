import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAIL_TEXTS,
  EXAMPLE_VALUES,
  type InvoiceMailValues,
  MAIL_KINDS,
  MAIL_PLACEHOLDER_NAMES,
  fillMailText,
  isMailAddress,
  mailTemplateErrors,
  mailTextErrors,
  normalizeMailText,
  placeholdersLeft,
  shownMailStatus,
} from './invoice-mail';
import { INVOICE_LANGUAGES } from './invoice-language';

const values: InvoiceMailValues = {
  language: 'nl',
  invoiceDate: '2026-01-15',
  dueDate: '2026-01-29',
  number: '2026-0007',
  customer: 'Klant BV',
  attention: 'Kim de Vries',
  totalCents: 121050,
  openCents: 21050,
  iban: 'NL91ABNA0417164300',
  paymentLink: null,
  companyName: 'Mijn Bedrijf',
};
const body = (text: string, over: Partial<InvoiceMailValues> = {}) => fillMailText({ subject: 'x', body: text }, { ...values, ...over }).body;

describe('fillMailText', () => {
  it('fills in the amounts and the sender, next to what an invoice text knows', () => {
    expect(body('{totaal} | {openstaand} | {iban} | {bedrijfsnaam}')).toBe('EUR 1.210,50 | EUR 210,50 | NL91 ABNA 0417 1643 00 | Mijn Bedrijf');
    expect(body('{factuurnummer} van {factuurdatum}, uiterlijk {vervaldatum}, {maand}, {contactpersoon}')).toBe('2026-0007 van 15-01-2026, uiterlijk 29-01-2026, januari 2026, Kim de Vries');
  });

  it('writes amounts and dates in the language of the invoice', () => {
    expect(body('{totaal} {maand}', { language: 'en' })).toBe('EUR 1,210.50 January 2026');
  });

  it('leaves a field without a value as typed, so that nobody gets a sentence with a hole in it', () => {
    expect(body('Naar {iban}.', { iban: null })).toBe('Naar {iban}.');
  });

  it('fills in the payment link, and leaves the field when the invoice has none', () => {
    expect(body('Betaal via {betaallink}.', { paymentLink: 'https://pay.example/a?b=%20c' })).toBe('Betaal via https://pay.example/a?b=%20c.');
    expect(placeholdersLeft({ subject: 'x', body: body('Betaal via {betaallink}.') })).toEqual(['{betaallink}']);
  });

  it('never fills in what a value itself says', () => {
    expect(body('{klant}', { customer: '{iban}' })).toBe('{iban}');
  });

  it('keeps the subject on one line, whatever a name holds', () => {
    const r = fillMailText({ subject: 'Factuur van {bedrijfsnaam}', body: 'x' }, { ...values, companyName: 'A\r\nBcc: b@example.test\u2028C\u0000' });
    expect(r.subject).toBe('Factuur van A Bcc: b@example.test C');
  });
});

describe('the standard texts', () => {
  it.each(MAIL_KINDS.flatMap((kind) => INVOICE_LANGUAGES.map((language) => [kind, language] as const)))('%s in %s has no unknown field and leaves none', (kind, language) => {
    const text = DEFAULT_MAIL_TEXTS[kind][language];
    expect(mailTemplateErrors(text)).toEqual([]);
    const filled = fillMailText(text, { ...EXAMPLE_VALUES, language });
    expect(placeholdersLeft(filled)).toEqual([]);
    expect(filled.subject).toContain(EXAMPLE_VALUES.number);
    expect(normalizeMailText(text)).toEqual(text);
  });

  it('ask for a payment with an invoice and not with a credit note', () => {
    for (const language of INVOICE_LANGUAGES) {
      expect(DEFAULT_MAIL_TEXTS.invoice[language].body).toContain('{iban}');
      expect(DEFAULT_MAIL_TEXTS.credit_note[language].body).not.toContain('{iban}');
    }
  });
});

describe('what may be saved or sent', () => {
  it('needs a subject of one line and a text, within the limits', () => {
    const ok = { subject: 'Factuur', body: 'Tekst' };
    expect(mailTextErrors(ok)).toEqual([]);
    expect(mailTextErrors({ ...ok, subject: '  ' })).toEqual(['Vul een onderwerp in.']);
    expect(mailTextErrors({ ...ok, body: ' \n ' })).toEqual(['Vul een tekst in.']);
    expect(mailTextErrors({ ...ok, subject: 'a\nBcc: b@example.test' })).toEqual(['Het onderwerp mag maar één regel zijn.']);
    expect(mailTextErrors({ ...ok, subject: 'a'.repeat(201) })).toHaveLength(1);
    expect(mailTextErrors({ ...ok, body: 'a'.repeat(5001) })).toHaveLength(1);
  });

  it('refuses a template with a field that does not exist', () => {
    expect(mailTemplateErrors({ subject: '{factuurnumer}', body: '{totaal} {factuurnumer} {bedrag}' })).toEqual(['Onbekend invulveld: {factuurnumer}, {bedrag}.']);
    expect(mailTemplateErrors({ subject: 'x', body: 'Een {} en { totaal } en {1} blijven gewoon staan.' })).toEqual([]);
  });

  it('finds the fields that are still in a text', () => {
    expect(placeholdersLeft({ subject: '{klant}', body: '{iban} {klant} {iets anders}' })).toEqual(['{klant}', '{iban}']);
  });

  it('stores one kind of line end and no control characters', () => {
    expect(normalizeMailText({ subject: ' a ', body: ' \nb\r\nc\rd\u0000\u2028e\tf  ' })).toEqual({ subject: 'a', body: 'b\nc\nd\ne\tf' });
  });

  it('knows a value for every field it names', () => {
    expect(MAIL_PLACEHOLDER_NAMES).toHaveLength(18);
    for (const p of MAIL_PLACEHOLDER_NAMES) expect(body(p, { paymentLink: EXAMPLE_VALUES.paymentLink }), p).not.toContain('{');
  });
});

describe('isMailAddress', () => {
  it.each(['a@example.test', 'info+facturen@sub.example.nl', "o'neil@example.test", 'a.b_c-d@example-x.test'])('accepts %s', (a) => expect(isMailAddress(a)).toBe(true));
  it.each(['', 'a', 'a@b', 'a b@example.test', 'a@example.test, b@example.test', 'a@example.test;b@example.test', 'Bo <a@example.test>', 'a@example.test\r\nBcc: b@example.test', '"a"@example.test', '.a@example.test', 'a..b@example.test', 'a.@example.test', 'a@-example.test', `${'a'.repeat(65)}@example.test`, `a@${'b.'.repeat(130)}test`])(
    'refuses %j',
    (a) => expect(isMailAddress(a)).toBe(false),
  );
});

describe('shownMailStatus', () => {
  const now = new Date('2026-01-15T12:00:00Z');
  it('calls a mail unknown when it is being sent for more than ten minutes', () => {
    expect(shownMailStatus('sending', new Date('2026-01-15T11:50:00Z'), now)).toBe('sending');
    expect(shownMailStatus('sending', new Date('2026-01-15T11:49:59Z'), now)).toBe('unknown');
    for (const s of ['sent', 'failed', 'unknown'] as const) expect(shownMailStatus(s, new Date('2020-01-01'), now)).toBe(s);
  });
});
