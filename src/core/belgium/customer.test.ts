import { describe, expect, it } from 'vitest';
import { ManualEntryError, buildManualEntryLines } from '../manual-entry';
import { vatCodeMap } from '../vat';
import { belgianCustomerRefusal } from './customer';
import { BELGIAN_VAT_CODES } from './seed-data';

const codes = vatCodeMap(BELGIAN_VAT_CODES);
const berlin = { name: 'Kunde GmbH', countryCode: 'DE', vatId: 'DE123456789' };
const ghent = { name: 'Klant BV', countryCode: 'BE', vatId: 'BE0123456749' };

describe('the customer of a general journal entry with a reverse charge code (BE122)', () => {
  it.each([
    ['VEUD', berlin, null],
    ['VEUG', berlin, null],
    ['VVERL', ghent, null],
    ['VVERL', berlin, /Belgisch btw-nummer/],
    ['VEUD', ghent, /ander EU-land/],
    ['VEUD', { ...berlin, vatId: null }, /vraagt het btw-nummer van de klant/],
    ['VVERL', { ...ghent, vatId: 'BE0123456740' }, /klopt niet/],
  ])('%s', (code, customer, refusal) => {
    const r = belgianCustomerRefusal(codes.get(code)!, customer);
    if (refusal === null) expect(r).toBeNull();
    else expect(r).toMatch(refusal);
  });

  const entry = (customer: typeof berlin | null) =>
    buildManualEntryLines(
      [
        { account: { id: 'X', type: 'asset', systemRole: null }, amountCents: 10000 },
        { account: { id: 'R', type: 'revenue', systemRole: null }, amountCents: -10000, vatCode: codes.get('VVERL')!, ...(customer ? { contactId: 'c1', customer } : {}) },
      ],
      'BE',
    );

  it('keeps the VAT number on the line, and speaks of a Belgian VAT number', () => {
    expect(entry(ghent)[1]).toMatchObject({ vatRubric: '45', customerVatId: 'BE0123456749' });
    expect(() => entry(berlin)).toThrow(/Belgisch btw-nummer/);
    expect(() => entry(null)).toThrow(ManualEntryError);
    expect(() => entry(null)).toThrow(/btw-nummer van de klant/);
  });
});
