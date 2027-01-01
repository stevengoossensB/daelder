import { describe, expect, it } from 'vitest';
import { parseCompanyIdentifiers } from '../../src/lib/company-input';

const parse = (v: { vatId?: string; iban?: string }) => {
  const r = parseCompanyIdentifiers({ kvkNumber: '', vatId: '', iban: '', email: '', ...v });
  return r.ok ? r.data : r.field;
};

describe('the company details at Instellingen', () => {
  it('refuses what is not a btw-id', () => {
    for (const vatId of ['hallo', 'NL123456789', 'NL123456789B1', '123456789B01', 'NLHALLO', 'BEHALLO', 'ZZ123456789']) expect(parse({ vatId }), vatId).toBe('vatId');
    expect(parse({ vatId: 'nl 1234.56789 b01' })).toMatchObject({ vatId: 'NL123456789B01' });
    for (const vatId of ['BE0123456789', 'DE123456789', 'EL123456789', 'FRAB123456789', 'ESX1234567X', 'ATU12345678', 'RO1234']) expect(parse({ vatId }), vatId).toMatchObject({ vatId });
    expect(parse({})).toMatchObject({ vatId: null, iban: null });
  });

  it('checks the check digits of the IBAN', () => {
    expect(parse({ iban: 'nl91 abna 0417 1643 00' })).toMatchObject({ iban: 'NL91ABNA0417164300' });
    for (const iban of ['NL91ABNA0417164030', 'NL19ABNA0417164300', 'hallo']) expect(parse({ iban }), iban).toBe('iban');
  });
});
