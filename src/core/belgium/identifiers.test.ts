import { describe, expect, it } from 'vitest';
import { findStructuredCommunications, formatEnterpriseNumber, isValidEnterpriseNumber, isValidVatId, normalizeEnterpriseNumber, structuredCommunication, vatIdCountry } from './identifiers';

// Made-up numbers with valid check digits.
describe('enterprise number', () => {
  it.each([
    ['0123.456.749', '0123456749'],
    ['BE 0123.456.749', '0123456749'],
    ['be0123456749', '0123456749'],
    ['123456749', '0123456749'],
    ['0123/456/749', '0123456749'],
    ['12345', null],
    ['NL123456749B01', null],
    ['', null],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeEnterpriseNumber(input)).toBe(expected);
  });

  it('checks the last two digits', () => {
    expect(isValidEnterpriseNumber('0123456749')).toBe(true);
    expect(isValidEnterpriseNumber('0123456748')).toBe(false);
    expect(isValidEnterpriseNumber('2123456749')).toBe(false);
    expect(formatEnterpriseNumber('0123456749')).toBe('0123.456.749');
  });

  it('a Belgian VAT number needs a valid enterprise number; others only a plausible shape', () => {
    expect(isValidVatId('BE0123456749')).toBe(true);
    expect(isValidVatId('BE0123456748')).toBe(false);
    expect(isValidVatId('BE123456749')).toBe(false);
    expect(isValidVatId('NL123456789B01')).toBe(true);
    expect(isValidVatId('0123456749')).toBe(false);
    expect(vatIdCountry('EL123456789')).toBe('GR');
  });
});

describe('structured communication', () => {
  it.each([
    ['2026-0001', '+++002/0260/00148+++'],
    ['F2026/12', '+++000/0202/61234+++'],
    ['97', '+++000/0000/09797+++'], // remainder 0 is written as 97
    ['geen', null],
    ['12345678901', null],
  ])('%s -> %s', (number, expected) => {
    const r = structuredCommunication(number);
    if (expected === null) expect(r).toBeNull();
    else {
      const digits = r!.replace(/\D/g, '');
      expect(Number(digits.slice(10))).toBe(Number(BigInt(digits.slice(0, 10)) % 97n) || 97);
      expect(r!.replace(/\D/g, '').slice(0, 10)).toBe(expected.replace(/\D/g, '').slice(0, 10));
    }
  });

  it('is found back in the text of a payment', () => {
    const ogm = structuredCommunication('2026-0001')!;
    const digits = ogm.replace(/\D/g, '');
    expect(findStructuredCommunications(`betaling ${ogm} dank`)).toEqual([digits]);
    expect(findStructuredCommunications(`***${digits.slice(0, 3)}/${digits.slice(3, 7)}/${digits.slice(7)}***`)).toEqual([digits]);
    expect(findStructuredCommunications(digits)).toEqual([digits]);
    expect(findStructuredCommunications('123456789012')).toEqual([]);
  });
});
