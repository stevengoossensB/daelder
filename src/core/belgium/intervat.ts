import { isValidEnterpriseNumber, vatIdCountry } from './identifiers';
import { type ClientListing, type IntraListing, isIntraVatId } from './listings';
import { type Cents, assertCents } from '../money';
import { type VatPeriod } from './periods';
import { type Grid, type GridTotals, GRIDS, negativeGrids } from './grids';

/**
 * The files for Intervat, the filing portal of the Belgian tax administration (BE12): the periodic
 * VAT return, the intra-Community listing and the annual customer listing. The structure follows the
 * published XSD schemas, version 0.9 (BE26); the tests validate the output against them. The user uploads the file.
 */

export class IntervatError extends Error {}

export interface Declarant {
  /** With or without BE and separators. */
  vatId: string | null;
  name: string;
  addressLine1: string | null;
  postalCode: string | null;
  city: string | null;
  email: string | null;
}

/** Who files for the declarant: the accountant (BE120). */
export interface Representative {
  enterpriseNumber: string;
  name: string;
  street: string;
  postalCode: string;
  city: string;
  email: string;
  phone: string;
}

const COMMON = 'http://www.minfin.fgov.be/InputCommon';

// Control characters are not allowed in XML 1.0 at all.
const esc = (s: string) =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c] ?? c);

/** 123456 -> "1234.56" */
export function intervatAmount(cents: Cents): string {
  assertCents(cents);
  const abs = BigInt(Math.abs(cents));
  return `${cents < 0 ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

function declarantXml(d: Declarant): string {
  const number = (d.vatId ?? '').replace(/\D/g, '');
  if (!isValidEnterpriseNumber(number)) throw new IntervatError('Vul bij Instellingen een geldig Belgisch btw-nummer in.');
  const field = (name: string, value: string | null, max: number) => {
    const v = value?.trim();
    return v ? `<${name}>${esc(v.slice(0, max))}</${name}>` : '';
  };
  // An address the schema refuses is left out: it is optional, and the file is not about it.
  const email = d.email && /^[^@\s]+@[^@.\s]+\.[^@\s]+$/.test(d.email.trim()) ? d.email : null;
  return (
    `<ns2:Declarant><VATNumber>${number}</VATNumber>${field('Name', d.name, 200)}${field('Street', d.addressLine1, 200)}` +
    `${field('PostCode', d.postalCode, 15)}${field('City', d.city, 184)}<CountryCode>BE</CountryCode>${field('EmailAddress', email, 254)}</ns2:Declarant>`
  );
}

/** The member state as the schema writes it: Greece is EL, also when the number was entered with GR. */
const issuedBy = (vatId: string) => (vatIdCountry(vatId) === 'GR' ? 'EL' : vatId.slice(0, 2));

const periodXml = (p: Pick<VatPeriod, 'kind' | 'year' | 'number'>) =>
  `<ns2:Period><ns2:${p.kind === 'month' ? 'Month' : 'Quarter'}>${p.number}</ns2:${p.kind === 'month' ? 'Month' : 'Quarter'}><ns2:Year>${p.year}</ns2:Year></ns2:Period>`;

/** The number of the declarant and the period, at most 14 characters: 099999992226K2 for a quarter, 09999999222605 for a month. */
const referenceOf = (d: Declarant, year: number, period: string) => `${(d.vatId ?? '').replace(/\D/g, '')}${String(year % 100).padStart(2, '0')}${period}`;
const periodReference = (d: Declarant, p: Pick<VatPeriod, 'kind' | 'year' | 'number'>) => referenceOf(d, p.year, p.kind === 'month' ? String(p.number).padStart(2, '0') : `K${p.number}`);

function representativeXml(r: Representative, reference: string): string {
  const field = (name: string, value: string, max: number) => `<${name}>${esc(value.trim().slice(0, max))}</${name}>`;
  return (
    `<ns2:Representative><RepresentativeID issuedBy="BE" identificationType="NVAT">${esc(r.enterpriseNumber)}</RepresentativeID>${field('Name', r.name, 200)}${field('Street', r.street, 200)}` +
    `${field('PostCode', r.postalCode, 15)}${field('City', r.city, 184)}<CountryCode>BE</CountryCode>${field('EmailAddress', r.email, 254)}${field('Phone', r.phone, 20)}</ns2:Representative>` +
    `<ns2:RepresentativeReference>${reference}</ns2:RepresentativeReference>`
  );
}

/** One return or listing, with who files it in front and its reference on it. */
function envelope(root: string, count: string, reference: string, representative: Representative | null | undefined, item: { name: string; attributes?: string; body: string }): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<ns2:${root} xmlns="${COMMON}" xmlns:ns2="http://www.minfin.fgov.be/${root}" ${count}="1">${representative ? representativeXml(representative, reference) : ''}` +
    `<ns2:${item.name} SequenceNumber="1"${item.attributes ?? ''} DeclarantReference="${reference}">${item.body}</ns2:${item.name}></ns2:${root}>\n`
  );
}

/** The periodic VAT return. Refused when a grid is negative: the form has no minus sign. */
export function vatReturnXml(input: {
  declarant: Declarant;
  representative?: Representative | null;
  period: VatPeriod;
  totals: GridTotals;
  /** Ask for the refund of the credit in grid 72. */
  askRefund: boolean;
  /** States that there are no customers for the annual listing (last return of the year or of the activity). */
  clientListingNihil: boolean;
}): string {
  const { totals } = input;
  const negative = negativeGrids(totals);
  if (negative.length > 0) throw new IntervatError(`Rooster ${negative.join(', ')} is negatief. Een aangifte kan geen negatieve bedragen bevatten; kijk de boekingen na of verwerk de correctie via Intervat zelf.`);
  if (input.askRefund && totals.totalCents >= 0) throw new IntervatError('Een teruggaaf vragen kan alleen als er btw terug te krijgen is.');
  const amounts: [string, Cents][] = GRIDS.filter((g) => totals.grids[g] !== 0).map((g: Grid) => [g, totals.grids[g]]);
  // Grid 71 or 72 is always there; a nil return has 71 with 0.
  amounts.push(totals.totalCents >= 0 ? ['71', totals.totalCents] : ['72', -totals.totalCents]);
  amounts.sort((a, b) => Number(a[0]) - Number(b[0]));
  const yes = (b: boolean) => (b ? 'YES' : 'NO');
  return envelope(
    'VATConsignment',
    'VATDeclarationsNbr',
    periodReference(input.declarant, input.period),
    input.representative,
    {
      name: 'VATDeclaration',
      body: `${declarantXml(input.declarant)}${periodXml(input.period)}<ns2:Data>` +
      amounts.map(([g, c]) => `<ns2:Amount GridNumber="${Number(g)}">${intervatAmount(c)}</ns2:Amount>`).join('') +
      `</ns2:Data><ns2:ClientListingNihil>${yes(input.clientListingNihil)}</ns2:ClientListingNihil><ns2:Ask Restitution="${yes(input.askRefund)}" Payment="NO"/>`,
    },
  );
}

/** The intra-Community listing of a period. An empty listing is not filed. */
export function intraListingXml(input: { declarant: Declarant; representative?: Representative | null; period: VatPeriod; listing: IntraListing }): string {
  const rows = input.listing.items.filter((r) => r.amountCents !== 0);
  if (rows.length === 0) throw new IntervatError('Er zijn geen intracommunautaire handelingen in deze periode; dan hoef je geen opgave in te dienen.');
  const missing = rows.filter((r) => !isIntraVatId(r.vatId));
  if (missing.length > 0) throw new IntervatError(`Vul het btw-nummer aan van: ${missing.map((r) => r.name ?? 'onbekende klant').join(', ')}.`);
  const total = rows.reduce((a, r) => a + r.amountCents, 0);
  return envelope(
    'IntraConsignment',
    'IntraListingsNbr',
    periodReference(input.declarant, input.period),
    input.representative,
    {
      name: 'IntraListing',
      attributes: ` ClientsNbr="${rows.length}" AmountSum="${intervatAmount(total)}"`,
      body: `${declarantXml(input.declarant)}${periodXml(input.period)}` +
      rows
        .map(
          (r, i) =>
            `<ns2:IntraClient SequenceNumber="${i + 1}"><ns2:CompanyVATNumber issuedBy="${issuedBy(r.vatId!)}">${esc(r.vatId!.slice(2))}</ns2:CompanyVATNumber>` +
            `<ns2:Code>${r.code}</ns2:Code><ns2:Amount>${intervatAmount(r.amountCents)}</ns2:Amount></ns2:IntraClient>`,
        )
        .join(''),
    },
  );
}

/** The annual listing of Belgian VAT-registered customers. */
export function clientListingXml(input: { declarant: Declarant; representative?: Representative | null; listing: ClientListing }): string {
  const { listing } = input;
  if (listing.items.length === 0) throw new IntervatError('Er zijn geen klanten voor de klantenlisting. Duid dat aan in de laatste btw-aangifte van het jaar.');
  if (listing.invalidVatIds.length > 0) throw new IntervatError(`Het btw-nummer klopt niet bij: ${listing.invalidVatIds.map((r) => r.name ?? r.vatId).join(', ')}.`);
  return envelope(
    'ClientListingConsignment',
    'ClientListingsNbr',
    referenceOf(input.declarant, listing.year, 'KL'),
    input.representative,
    {
      name: 'ClientListing',
      attributes: ` ClientsNbr="${listing.items.length}" TurnOverSum="${intervatAmount(listing.turnoverCents)}" VATAmountSum="${intervatAmount(listing.vatCents)}"`,
      body: `${declarantXml(input.declarant)}<ns2:Period>${listing.year}</ns2:Period>` +
      listing.items
        .map(
          (r, i) =>
            `<ns2:Client SequenceNumber="${i + 1}"><ns2:CompanyVATNumber issuedBy="BE">${r.vatId.slice(2)}</ns2:CompanyVATNumber>` +
            `<ns2:TurnOver>${intervatAmount(r.turnoverCents)}</ns2:TurnOver><ns2:VATAmount>${intervatAmount(r.vatCents)}</ns2:VATAmount></ns2:Client>`,
        )
        .join(''),
    },
  );
}
