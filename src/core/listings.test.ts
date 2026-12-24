import { describe, expect, it } from 'vitest';
import { type ListingCustomer, type ListingLine, clientListing, intraListing, isIntraVatId, normalizeVatId } from './listings';
import { vatPeriodRange } from './reports';
import { type Rubric } from './vat';

const customer = (contactId: string, vatId: string | null, name = contactId, countryCode = 'DE'): ListingCustomer => ({ contactId, vatId, name, countryCode });
const base = (amountCents: number, vatRubric: Rubric, c: ListingCustomer | null, over: Partial<ListingLine> = {}): ListingLine => ({ amountCents, vatDate: '2026-02-02', vatRubric, vatComponent: 'base', codeBaseRubric: vatRubric, customer: c, ...over });
const vat = (amountCents: number, vatRubric: Rubric, c: ListingCustomer | null, over: Partial<ListingLine> = {}): ListingLine => ({ ...base(amountCents, vatRubric, c, over), vatComponent: 'vat' });
const q1 = vatPeriodRange('quarter', 2026, 1);

describe('VAT numbers', () => {
  it.each([
    ['de 123.456.789', 'DE123456789'],
    ['BE 0123/456-749', 'BE0123456749'],
    ['  ', null],
    [null, null],
  ])('normalizes %j', (input, expected) => expect(normalizeVatId(input)).toBe(expected));

  it.each([
    ['DE123456789', true],
    ['EL123456789', true],
    ['XI123456789', true],
    ['HR12345678901', true],
    ['BE0123456749', false],
    ['GB123456789', false],
    ['123456789', false],
    [null, false],
  ])('%s is a number of another member state: %s', (input, expected) => expect(isIntraVatId(input)).toBe(expected));
});

describe('intra-Community listing (BE10)', () => {
  const kunde = customer('c1', 'DE123456789', 'Kunde GmbH');
  const klant = customer('c2', 'FR12345678901', 'Exemple SARL', 'FR');

  it('groups per customer and per kind within the period; a credit note lowers its own kind', () => {
    const listing = intraListing(
      [
        base(-40000, '44', kunde),
        base(-10000, '44', { ...kunde, vatId: 'de 123.456.789' }),
        base(5000, '48', kunde, { codeBaseRubric: '44' }),
        base(-70000, '46', kunde),
        base(1000, '48', kunde, { codeBaseRubric: '46' }),
        base(-20000, '44', klant),
        base(-99999, '44', klant, { vatDate: '2026-04-01' }),
        base(-500, '03', klant),
        vat(-105, '54', klant),
      ],
      q1,
    );
    expect(listing.items.map((r) => [r.vatId, r.countryCode, r.code, r.amountCents])).toEqual([
      ['DE123456789', 'DE', 'L', 69000],
      ['DE123456789', 'DE', 'S', 45000],
      ['FR12345678901', 'FR', 'S', 20000],
    ]);
    expect(listing).toMatchObject({ totalCents: 134000, missingVatIdCents: 0 });
  });

  it('a month only has the supplies of that month', () => {
    const lines = [base(-100, '44', kunde, { vatDate: '2026-01-31' }), base(-200, '44', kunde, { vatDate: '2026-02-01' })];
    expect(intraListing(lines, vatPeriodRange('month', 2026, 2)).totalCents).toBe(200);
  });

  it('supplies without a usable VAT number are listed last and counted as missing', () => {
    const listing = intraListing([base(-40000, '44', null), base(-1000, '44', customer('c9', null, 'Zonder btw-nummer')), base(-300, '44', kunde)], q1);
    expect(listing.items.map((r) => r.vatId)).toEqual(['DE123456789', null, null]);
    expect(listing).toMatchObject({ totalCents: 41300, missingVatIdCents: 41000 });
  });

  it('Greece: country GR, VAT prefix EL', () => {
    expect(intraListing([base(-100, '44', customer('c3', 'EL123456789', 'Pelatis', 'GR'))], q1).items[0]).toMatchObject({ countryCode: 'GR', vatId: 'EL123456789' });
  });
});

describe('annual customer listing (BE11)', () => {
  const a = customer('a', 'BE0123456749', 'Klant A', 'BE');
  const b = customer('b', 'BE0876543270', 'Klant B', 'BE');

  it('lists Belgian VAT-registered customers above EUR 250 excl. VAT, credit notes deducted', () => {
    const listing = clientListing(
      [
        base(-30000, '03', a),
        vat(-6300, '54', a),
        base(-10000, '45', a, { vatDate: '2026-12-31' }),
        base(2000, '49', a, { codeBaseRubric: '03' }),
        vat(420, '64', a),
        base(-25000, '01', b), // exactly the threshold: not above it
        vat(-1500, '54', b),
        base(-90000, '03', customer('p', null, 'Particulier', 'BE')),
        base(-90000, '44', customer('d', 'DE123456789')),
        base(-90000, '03', b, { vatDate: '2025-12-31' }),
      ],
      2026,
    );
    expect(listing.items).toEqual([{ vatId: 'BE0123456749', name: 'Klant A', contactId: 'a', turnoverCents: 38000, vatCents: 5880 }]);
    expect(listing).toMatchObject({ turnoverCents: 38000, vatCents: 5880, belowThreshold: 1, invalidVatIds: [] });
  });

  it('exempt supplies (article 44) and exports stay out, also when credited', () => {
    const listing = clientListing([base(-90000, '47', a), base(90000, '49', a, { codeBaseRubric: '47' }), { ...base(-90000, '03', a), vatRubric: null, vatComponent: null }], 2026);
    expect(listing.items).toEqual([]);
  });

  it('reports a customer whose VAT number fails the check digits', () => {
    const listing = clientListing([base(-30000, '03', customer('x', 'BE0123456789', 'Fout nummer', 'BE'))], 2026);
    expect(listing.invalidVatIds).toEqual([{ vatId: 'BE0123456789', name: 'Fout nummer', contactId: 'x' }]);
  });
});
