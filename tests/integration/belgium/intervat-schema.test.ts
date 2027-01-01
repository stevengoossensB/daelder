import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { XmlDocument, XsdValidator } from 'libxml2-wasm';
import { xmlRegisterFsInputProviders } from 'libxml2-wasm/lib/nodejs.mjs';
import { describe, expect, it } from 'vitest';
import { type TaggedLine, sumGrids } from '../../../src/core/belgium/grids';
import { type Declarant, clientListingXml, intraListingXml, vatReturnXml } from '../../../src/core/belgium/intervat';
import { type IntraRow } from '../../../src/core/belgium/listings';
import { vatPeriod } from '../../../src/core/belgium/periods';

// Validates the files for Intervat against the official schemas 0.9 (BE26). The schemas are in the repository,
// unchanged; SOURCES.md has their address and hash. Nothing is fetched.

xmlRegisterFsInputProviders();
const DIR = path.resolve(import.meta.dirname, '../../fixtures/belgie/intervat');

function schemaErrors(schema: string, xml: string): string[] {
  using xsd = XmlDocument.fromBuffer(readFileSync(path.join(DIR, schema)), { url: path.join(DIR, schema) });
  using validator = XsdValidator.fromDoc(xsd);
  using doc = XmlDocument.fromString(xml);
  try {
    validator.validate(doc);
    return [];
  } catch (e) {
    return [(e as Error).message];
  }
}

const RETURN = 'NewTVA-in_v0_9.xsd';
const INTRA = 'NewICO-in_v0_9.xsd';
const CLIENTS = 'NewLK-in_v0_9.xsd';

const declarant: Declarant = { vatId: 'BE0999999922', name: 'Testzaak & <Zoon>', addressLine1: 'Straat 1', postalCode: '3000', city: 'Leuven', email: 'boekhouding@example.test' };
const period = vatPeriod('quarter', 2026, 2);
const sale: TaggedLine[] = [
  { amountCents: -10000, vatRubric: '03', vatComponent: 'base' },
  { amountCents: -2100, vatRubric: '54', vatComponent: 'vat' },
];
const purchase: TaggedLine[] = [
  { amountCents: 5000, vatRubric: 'IN', vatComponent: 'base', accountCode: '612000' },
  { amountCents: 1050, vatRubric: '59', vatComponent: 'vat' },
];
const corrections: TaggedLine[] = [
  { amountCents: -1234, vatRubric: '61', vatComponent: 'vat' },
  { amountCents: 567, vatRubric: '62', vatComponent: 'vat' },
];

const vatReturn = (lines: TaggedLine[], over: Partial<Parameters<typeof vatReturnXml>[0]> = {}) => vatReturnXml({ declarant, period, totals: sumGrids(lines), askRefund: false, clientListingNihil: false, ...over });
const intra = (rows: Partial<IntraRow>[]) => {
  const items = rows.map((r): IntraRow => ({ vatId: 'DE123456789', countryCode: 'DE', name: 'Kunde GmbH', contactId: 'c1', code: 'S', amountCents: 40000, ...r }));
  return intraListingXml({ declarant, period, listing: { period: { from: period.start, to: period.end }, items, totalCents: items.reduce((a, r) => a + r.amountCents, 0), missingVatIdCents: 0 } });
};
const clients = (over: Partial<Declarant> = {}) =>
  clientListingXml({ declarant: { ...declarant, ...over }, listing: { year: 2026, items: [{ vatId: 'BE0123456749', name: 'Klant A', contactId: 'a', turnoverCents: 38000, vatCents: 5880 }], turnoverCents: 38000, vatCents: 5880, belowThreshold: 0, invalidVatIds: [] } });

describe('the official schemas', () => {
  it('are unchanged: every file has the hash in SOURCES.md', () => {
    const sources = readFileSync(path.join(DIR, 'SOURCES.md'), 'utf8');
    const listed = [...sources.matchAll(/^\| `([^`]+\.xsd)` \|.*`([0-9a-f]{64})` \|$/gm)].map((m) => [m[1], m[2]]);
    const actual = readdirSync(DIR)
      .filter((f) => f.endsWith('.xsd'))
      .map((f) => [f, createHash('sha256').update(readFileSync(path.join(DIR, f))).digest('hex')]);
    expect(actual).toHaveLength(7);
    expect(new Map(listed as [string, string][])).toEqual(new Map(actual as [string, string][]));
  });

  it('refuse a file that breaks the rules, so a pass means something', () => {
    expect(schemaErrors(RETURN, vatReturn(sale).replace('GridNumber="54"', 'GridNumber="58"'))).not.toEqual([]);
    expect(schemaErrors(INTRA, intra([{}]).replace('issuedBy="DE"', 'issuedBy="GR"'))).not.toEqual([]);
    expect(schemaErrors(CLIENTS, clients().replace('issuedBy="BE"', 'issuedBy="NL"'))).not.toEqual([]);
  });
});

describe('files for Intervat against schema 0.9 (BE12, BE26)', () => {
  it.each<[string, string, () => string]>([
    ['VAT return', RETURN, () => vatReturn([...sale, ...purchase])],
    ['VAT return with refund', RETURN, () => vatReturn(purchase, { askRefund: true })],
    ['VAT return with corrections in 61 and 62', RETURN, () => vatReturn([...sale, ...corrections])],
    ['nil return', RETURN, () => vatReturn([], { period: vatPeriod('month', 2026, 12), clientListingNihil: true })],
    ['intra-Community listing', INTRA, () => intra([{}, { code: 'L', amountCents: -500 }])],
    ['customer listing', CLIENTS, () => clients()],
  ])('%s', (_n, schema, xml) => expect(schemaErrors(schema, xml())).toEqual([]));

  it.each([
    ['Croatia', 'HR12345678901', 'HR'],
    ['Northern Ireland', 'XI123456789', 'XI'],
    ['Greece', 'EL123456789', 'EL'],
    ['Greece, entered with its country code', 'GR123456789', 'EL'],
  ])('a customer in %s', (_n, vatId, issuedBy) => {
    const xml = intra([{ vatId, code: 'L' }]);
    expect(xml).toContain(`issuedBy="${issuedBy}">${vatId.slice(2)}<`);
    expect(schemaErrors(INTRA, xml)).toEqual([]);
  });

  it.each<[string, Partial<Declarant>]>([
    ['an address with a long top-level domain', { email: 'info@zaak.accountants' }],
    ['a subdomain and a plus sign', { email: 'info+btw@mail.zaak.example' }],
    ['no valid e-mail address', { email: 'geen adres' }],
    ['very long details', { name: 'n'.repeat(300), addressLine1: 's'.repeat(300), postalCode: '1'.repeat(30), city: 'g'.repeat(300) }],
    ['only a name', { addressLine1: null, postalCode: null, city: null, email: null }],
  ])('a declarant with %s', (_n, over) => {
    expect(schemaErrors(CLIENTS, clients(over))).toEqual([]);
    expect(schemaErrors(RETURN, vatReturn(sale, { declarant: { ...declarant, ...over } }))).toEqual([]);
  });

  it('keeps an e-mail address that schema 0.9 accepts and leaves out one that it refuses', () => {
    expect(clients({ email: 'info@zaak.accountants' })).toContain('<EmailAddress>info@zaak.accountants</EmailAddress>');
    expect(clients({ email: 'geen adres' })).not.toContain('EmailAddress');
  });
});

describe('who files for the declarant (BE120)', () => {
  const representative = { enterpriseNumber: '0123456749', name: 'Voorbeeld & Co', street: 'Dorp 2', postalCode: '9000', city: 'Gent', email: 'an@voorbeeld.example', phone: '+32 9 000 00 00' };
  it('is in all three files, with a reference', () => {
    const files: [string, string, string][] = [
      [RETURN, vatReturn(sale, { representative }), '099999992226K2'],
      [RETURN, vatReturn(sale, { representative, period: vatPeriod('month', 2026, 5) }), '09999999222605'],
      [INTRA, intraListingXml({ declarant, representative, period, listing: { period: { from: period.start, to: period.end }, items: [{ vatId: 'DE123456789', countryCode: 'DE', name: 'Kunde GmbH', contactId: 'c1', code: 'S', amountCents: 40000 }], totalCents: 40000, missingVatIdCents: 0 } }), '099999992226K2'],
      [CLIENTS, clientListingXml({ declarant, representative, listing: { year: 2026, items: [{ vatId: 'BE0123456749', name: 'Klant A', contactId: 'a', turnoverCents: 38000, vatCents: 5880 }], turnoverCents: 38000, vatCents: 5880, belowThreshold: 0, invalidVatIds: [] } }), '099999992226KL'],
    ];
    for (const [schema, xml, reference] of files) {
      expect(schemaErrors(schema, xml)).toEqual([]);
      expect(xml).toContain('identificationType="NVAT">0123456749</RepresentativeID><Name>Voorbeeld &amp; Co</Name>');
      expect(xml).toContain(`<ns2:RepresentativeReference>${reference}</ns2:RepresentativeReference>`);
      expect(xml).toContain(`DeclarantReference="${reference}"`);
    }
    expect(vatReturn(sale)).not.toContain('Representative');
  });
});
