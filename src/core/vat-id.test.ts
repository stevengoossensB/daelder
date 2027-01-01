import { describe, expect, it } from 'vitest';
import { EU_COUNTRIES, countryForVat, isVatId, otherMemberState } from './vat-id';

describe('isVatId', () => {
  it.each([
    ['NL123456789B01', true],
    ['NL123456789B1', false],
    ['NL12345678B01', false],
    ['NL123456789A01', false],
    ['NL123', false],
    ['NL', false],
    ['DE123456789', true],
    ['ATU12345678', true],
    ['FR12345678901', true],
    ['FRXX123456789', true],
    ['IE1234567WA', true],
    ['EL123456789', true],
    // Greece writes EL; GR is its country code, and passes here only as a known country.
    ['GR123456789', true],
    // Romania gives out numbers of 2 to 10 digits (European Commission, VIES, question 11).
    ['RO12', true],
    ['RO1234', true],
    ['RO1234567890', true],
    ['RO1', false],
    ['XI123456789', true],
    ['GB123456789', true],
    ['CH123456789', true],
    ['NO123456789', true],
    ['US123456789', false],
    ['DEHALLO', false],
    ['DE12', false],
    ['123456789', false],
    ['', false],
  ])('%s: %s', (id, valid) => expect(isVatId(id)).toBe(valid));
});

describe('otherMemberState (B234)', () => {
  it.each<[string | null, string | null]>([
    ['DE123456789', 'DE'],
    ['de 123.456.789', 'DE'],
    ['FR-12345678901', 'FR'],
    ['EL123456789', 'GR'],
    ['RO12', 'RO'],
    // A Greek id never starts with GR.
    ['GR123456789', null],
    ['NL123456789B01', null],
    // Northern Ireland counts for goods only.
    ['XI123456789', null],
    ['GB123456789', null],
    ['CH123456789', null],
    ['DEHALLO', null],
    ['123456789', null],
    ['-', null],
    ['', null],
    [null, null],
  ])('%s: %s', (id, country) => expect(otherMemberState(id)).toBe(country));

  it('knows the 27 member states', () => {
    expect(EU_COUNTRIES.size).toBe(27);
    expect(EU_COUNTRIES.has('GB')).toBe(false);
  });
});

describe('countryForVat (B244)', () => {
  it.each([
    // Wet OB 1968 art. 2a lid 1 onder c: Monaco counts as France.
    ['MC', 'FR'],
    ['FR', 'FR'],
    ['NL', 'NL'],
    ['CY', 'CY'],
    // The Isle of Man counts as the United Kingdom, which is outside the EU: nothing changes.
    ['IM', 'IM'],
    [null, null],
    [undefined, null],
  ])('%s: %s', (country, expected) => expect(countryForVat(country)).toBe(expected));
});
