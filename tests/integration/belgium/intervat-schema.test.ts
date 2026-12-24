import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'vitest';
import { type Declarant, clientListingXml, intraListingXml, vatReturnXml } from '../../../src/core/belgium/intervat';
import { vatPeriod } from '../../../src/core/belgium/periods';
import { type TaggedLine, sumGrids } from '../../../src/core/belgium/grids';

// Validates the files for Intervat with xmllint. The schemas of the tax administration are not in the
// repository: set INTERVAT_XSD_DIR to the folder with NewTVA-in_v0_7.xsd and the others (BE12).

const xsdDir = process.env.INTERVAT_XSD_DIR;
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
const row = { vatId: 'DE123456789', countryCode: 'DE', name: 'Kunde GmbH', contactId: 'c1' };

describe.skipIf(!xsdDir)('files for Intervat against the published schemas', () => {
  it.each<[string, string, () => string]>([
    ['VAT return', 'NewTVA-in_v0_7.xsd', () => vatReturnXml({ declarant, period, totals: sumGrids([...sale, ...purchase]), askRefund: false, clientListingNihil: false })],
    ['VAT return with refund', 'NewTVA-in_v0_7.xsd', () => vatReturnXml({ declarant, period, totals: sumGrids(purchase), askRefund: true, clientListingNihil: false })],
    ['nil return', 'NewTVA-in_v0_7.xsd', () => vatReturnXml({ declarant, period: vatPeriod('month', 2026, 12), totals: sumGrids([]), askRefund: false, clientListingNihil: true })],
    [
      'intra-Community listing',
      'NewICO-in_v0_7.xsd',
      () => intraListingXml({ declarant, period, listing: { period: { from: period.start, to: period.end }, items: [{ ...row, code: 'S', amountCents: 40000 }, { ...row, code: 'L', amountCents: -500 }], totalCents: 39500, missingVatIdCents: 0 } }),
    ],
    [
      'customer listing',
      'NewLK-in_v0_7.xsd',
      () => clientListingXml({ declarant, listing: { year: 2026, items: [{ vatId: 'BE0123456749', name: 'Klant A', contactId: 'a', turnoverCents: 38000, vatCents: 5880 }], turnoverCents: 38000, vatCents: 5880, belowThreshold: 0, invalidVatIds: [] } }),
    ],
  ])('%s', (_n, schema, xml) => {
    execFileSync('xmllint', ['--noout', '--nonet', '--schema', path.join(xsdDir!, schema), '-'], { input: xml(), stdio: ['pipe', 'pipe', 'pipe'] });
  });
});
