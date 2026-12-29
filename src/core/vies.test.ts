import { describe, expect, it } from 'vitest';
import { offeredAddress, readViesAnswer, sellsWithoutVatToEu, vatIdCheckState, viesNumber } from './vies';

// BE75. All companies are invented.

describe('the number that goes to VIES', () => {
  it.each([
    ['DE123456789', { countryCode: 'DE', vatNumber: '123456789' }],
    ['EL123456789', { countryCode: 'EL', vatNumber: '123456789' }],
    ['GR123456789', { countryCode: 'EL', vatNumber: '123456789' }],
    ['XI123456789', { countryCode: 'XI', vatNumber: '123456789' }],
    ['be 0123.456.749', { countryCode: 'BE', vatNumber: '0123456749' }],
    ['GB123456789', null],
    ['CHE123456789', null],
    ['DE', null],
    ['', null],
  ])('%s', (vatId, expected) => expect(viesNumber(vatId)).toEqual(expected));
});

describe('the answer of VIES', () => {
  it('reads a valid number, with or without a name', () => {
    expect(readViesAnswer({ countryCode: 'FR', vatNumber: '1', valid: true, name: ' VOORBEELD  SARL ', address: '\n1 RUE X\n75001 PARIS\n' })).toEqual({ status: 'valid', name: 'VOORBEELD SARL', address: '1 RUE X\n75001 PARIS' });
    expect(readViesAnswer({ valid: true, name: '---', address: '---' })).toEqual({ status: 'valid', name: null, address: null });
    expect(readViesAnswer({ valid: true, userError: 'VALID' })).toEqual({ status: 'valid', name: null, address: null });
  });
  it('reads an invalid number', () => {
    expect(readViesAnswer({ valid: false, name: '---', address: '---' })).toEqual({ status: 'invalid' });
    expect(readViesAnswer({ valid: false, userError: 'INVALID' })).toEqual({ status: 'invalid' });
  });
  it.each([
    [{ actionSucceed: false, errorWrappers: [{ error: 'MS_UNAVAILABLE' }] }, 'country'],
    [{ actionSucceed: false, errorWrappers: [{ error: 'MS_MAX_CONCURRENT_REQ' }] }, 'country'],
    [{ actionSucceed: false, errorWrappers: [{ error: 'INVALID_INPUT' }] }, 'input'],
    [{ actionSucceed: false, errorWrappers: [{ error: 'SERVICE_UNAVAILABLE' }] }, 'service'],
    // "Not valid" next to an error says nothing about the number.
    [{ valid: false, userError: 'MS_UNAVAILABLE' }, 'country'],
    [{ valid: false, userError: 'IP_BLOCKED' }, 'service'],
    [{ valid: 'no' }, 'service'],
    [{}, 'service'],
    [null, 'service'],
    ['<html>', 'service'],
  ])('never takes a failure for an invalid number: %j', (body, reason) => expect(readViesAnswer(body)).toEqual({ status: 'unavailable', reason }));
});

describe('the address on offer', () => {
  it.each([
    ['Voorbeeldstraat 1\n1000 Brussel', { addressLine1: 'Voorbeeldstraat 1', addressLine2: '', postalCode: '1000', city: 'Brussel' }],
    ['VOORBEELD 00012\n1234AB PLAATS', { addressLine1: 'VOORBEELD 00012', addressLine2: '', postalCode: '1234AB', city: 'PLAATS' }],
    ['BATIMENT A\n1 RUE X\n75001 PARIS', { addressLine1: 'BATIMENT A', addressLine2: '1 RUE X', postalCode: '75001', city: 'PARIS' }],
    ['BOX 1\n123 45 STAD', { addressLine1: 'BOX 1', addressLine2: '', postalCode: '123 45', city: 'STAD' }],
    ['1, RUE X\nL-1234 LUXEMBOURG', { addressLine1: '1, RUE X', addressLine2: '', postalCode: 'L-1234', city: 'LUXEMBOURG' }],
    ['ALLES OP EEN REGEL 1 1000 STAD', null],
    ['STRAAT 1\nSTAD ZONDER POSTCODE', null],
    ['A\nB\nC\n1000 STAD', null],
    [null, null],
  ])('%j', (address, expected) => expect(offeredAddress(address)).toEqual(expected));
});

describe('a sale without VAT to another member state', () => {
  const reverse = { requiresCustomerVatId: true };
  it.each([
    ['BE', 'DE123456789', [reverse], true],
    ['BE', 'DE123456789', [{ requiresCustomerVatId: false }, reverse], true],
    ['BE', 'XI123456789', [reverse], true],
    ['BE', 'DE123456789', [{ requiresCustomerVatId: false }], false],
    // The domestic reverse charge.
    ['BE', 'BE0123456749', [reverse], false],
    ['NL', 'NL123456789B01', [reverse], false],
    ['NL', 'BE0123456749', [reverse], true],
    ['BE', 'GB123456789', [reverse], false],
    ['BE', null, [reverse], false],
  ] as const)('%s to %s', (country, vatId, codes, expected) => expect(sellsWithoutVatToEu(country, vatId, codes)).toBe(expected));
});

describe('what the last check says today', () => {
  const check = (over = {}) => ({ vatId: 'DE123456789', valid: true, date: '2026-10-01', ...over });
  it.each([
    [null, 'DE123456789', '2026-10-01', 'none'],
    [check(), 'DE123456789', '2026-10-01', 'valid'],
    [check(), 'DE123456789', '2026-12-30', 'valid'],
    [check(), 'DE123456789', '2026-12-31', 'old'],
    [check({ valid: false }), 'DE123456789', '2027-12-31', 'invalid'],
    // The contact got another number since.
    [check(), 'DE999999999', '2026-10-01', 'none'],
  ] as const)('%j for %s on %s', (last, vatId, day, expected) => expect(vatIdCheckState(last, vatId, day)).toBe(expected));
});
