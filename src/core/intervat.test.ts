import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Declarant, IntervatError, clientListingXml, intervatAmount, intraListingXml, vatReturnXml } from './intervat';
import { type ClientListing, type IntraListing } from './listings';
import { vatPeriod } from './periods';
import { type RubricLine, sumGrids } from './vat-report';

const declarant: Declarant = { vatId: 'BE 0999.999.922', name: 'Testzaak & <Zoon>', addressLine1: 'Straat 1', postalCode: '3000', city: 'Leuven', email: 'boekhouding@example.test' };
const period = vatPeriod('quarter', 2026, 2);

const sale: RubricLine[] = [
  { amountCents: -10000, vatRubric: '03', vatComponent: 'base' },
  { amountCents: -2100, vatRubric: '54', vatComponent: 'vat' },
];
const purchase = (cents: number): RubricLine[] => [
  { amountCents: cents, vatRubric: 'IN', vatComponent: 'base', accountCode: '612000' },
  { amountCents: (cents * 21) / 100, vatRubric: '59', vatComponent: 'vat' },
];
const vatReturn = (lines: RubricLine[], over: Partial<Parameters<typeof vatReturnXml>[0]> = {}) =>
  vatReturnXml({ declarant, period, totals: sumGrids(lines), askRefund: false, clientListingNihil: false, ...over });

const intra = (rows: Partial<IntraListing['items'][number]>[]): IntraListing => ({
  period: { from: period.start, to: period.end },
  items: rows.map((r) => ({ vatId: 'DE123456789', countryCode: 'DE', name: 'Kunde GmbH', contactId: 'c1', code: 'S', amountCents: 40000, ...r })),
  totalCents: 0,
  missingVatIdCents: 0,
});
const clients: ClientListing = {
  year: 2026,
  items: [
    { vatId: 'BE0123456749', name: 'Klant A', contactId: 'a', turnoverCents: 38000, vatCents: 5880 },
    { vatId: 'BE0876543270', name: 'Klant B', contactId: 'b', turnoverCents: 100000, vatCents: 0 },
  ],
  turnoverCents: 138000,
  vatCents: 5880,
  belowThreshold: 0,
  invalidVatIds: [],
};

const amounts = (xml: string) => [...xml.matchAll(/GridNumber="(\d+)">([^<]+)</g)].map((m) => [m[1], m[2]]);

describe('amounts', () => {
  it.each([
    [0, '0.00'],
    [5, '0.05'],
    [123456, '1234.56'],
    [-250, '-2.50'],
  ])('%i -> %s', (cents, text) => expect(intervatAmount(cents)).toBe(text));
});

describe('periodic VAT return (BE12)', () => {
  it('has the non-zero grids in order and 71 for VAT to pay', () => {
    const xml = vatReturn([...sale, ...purchase(5000)]);
    expect(amounts(xml)).toEqual([['3', '100.00'], ['54', '21.00'], ['59', '10.50'], ['71', '10.50'], ['82', '50.00']]);
    expect(xml).toContain('<ns2:Quarter>2</ns2:Quarter><ns2:Year>2026</ns2:Year>');
    expect(xml).toContain('<VATNumber>0999999922</VATNumber><Name>Testzaak &amp; &lt;Zoon&gt;</Name>');
    expect(xml).toContain('Restitution="NO"');
  });

  it('has 72 for a credit, with or without asking for the refund', () => {
    const xml = vatReturn(purchase(5000), { askRefund: true, period: vatPeriod('month', 2026, 5) });
    expect(amounts(xml).at(-2)).toEqual(['72', '10.50']);
    expect(xml).toContain('Restitution="YES"');
    expect(xml).toContain('<ns2:Month>5</ns2:Month>');
  });

  it('a nil return has only 71 with 0', () => {
    expect(amounts(vatReturn([], { clientListingNihil: true }))).toEqual([['71', '0.00']]);
  });

  it.each<[string, () => string]>([
    ['a negative grid', () => vatReturn([{ amountCents: 100, vatRubric: '03', vatComponent: 'base' }])],
    ['a refund without a credit', () => vatReturn(sale, { askRefund: true })],
    ['a declarant without a valid VAT number', () => vatReturn(sale, { declarant: { ...declarant, vatId: 'BE0999999923' } })],
  ])('refuses %s', (_n, run) => expect(run).toThrow(IntervatError));
});

describe('intra-Community listing', () => {
  it('has one row per customer and kind, and the sum', () => {
    const xml = intraListingXml({ declarant, period, listing: intra([{}, { code: 'L', amountCents: 1000 }, { amountCents: 0 }]) });
    expect(xml).toContain('ClientsNbr="2" AmountSum="410.00"');
    expect(xml).toContain('issuedBy="DE">123456789</ns2:CompanyVATNumber><ns2:Code>S</ns2:Code><ns2:Amount>400.00</ns2:Amount>');
  });
  it('refuses an empty listing and a customer without VAT number', () => {
    expect(() => intraListingXml({ declarant, period, listing: intra([]) })).toThrow(IntervatError);
    expect(() => intraListingXml({ declarant, period, listing: intra([{ vatId: null }]) })).toThrow(/Kunde GmbH/);
  });
});

describe('annual customer listing', () => {
  it('has the customers and the sums', () => {
    const xml = clientListingXml({ declarant, listing: clients });
    expect(xml).toContain('ClientsNbr="2" TurnOverSum="1380.00" VATAmountSum="58.80"');
    expect(xml).toContain('<ns2:Period>2026</ns2:Period>');
  });
  it('refuses an empty listing and invalid numbers', () => {
    expect(() => clientListingXml({ declarant, listing: { ...clients, items: [] } })).toThrow(IntervatError);
    expect(() => clientListingXml({ declarant, listing: { ...clients, invalidVatIds: [{ vatId: 'BE1', name: 'Fout', contactId: null }] } })).toThrow(/Fout/);
  });
});

// Set INTERVAT_XSD_DIR to the folder with the Intervat schemas (not in the repository) to validate with xmllint.
const xsdDir = process.env.INTERVAT_XSD_DIR;
describe.skipIf(!xsdDir)('validation against the Intervat schemas', () => {
  it.each<[string, string, () => string]>([
    ['VAT return', 'NewTVA-in_v0_7.xsd', () => vatReturn([...sale, ...purchase(5000)])],
    ['VAT return with refund', 'NewTVA-in_v0_7.xsd', () => vatReturn(purchase(5000), { askRefund: true })],
    ['nil return', 'NewTVA-in_v0_7.xsd', () => vatReturn([], { clientListingNihil: true, period: vatPeriod('month', 2026, 12) })],
    ['intra-Community listing', 'NewICO-in_v0_7.xsd', () => intraListingXml({ declarant, period, listing: intra([{}, { code: 'L' }]) })],
    ['customer listing', 'NewLK-in_v0_7.xsd', () => clientListingXml({ declarant, listing: clients })],
  ])('%s', (_n, schema, xml) => {
    execFileSync('xmllint', ['--noout', '--nonet', '--schema', path.join(xsdDir!, schema), '-'], { input: xml(), stdio: ['pipe', 'pipe', 'pipe'] });
  });
});
