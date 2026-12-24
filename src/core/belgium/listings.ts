import { isEuCountry, isValidEnterpriseNumber, vatIdCountry } from './identifiers';
import { type Cents } from '../money';
import { type Period, ReportError, assertPeriod } from '../reports';
import { type VatComponent, type VatTag } from '../vat';

/**
 * The two listings next to the VAT return (docs/beslissingen-belgie.md BE10, BE11): the intra-Community
 * listing per VAT period and the annual listing of Belgian VAT-registered customers.
 */

export interface ListingCustomer {
  contactId: string | null;
  name: string | null;
  vatId: string | null;
  countryCode: string | null;
}

export interface ListingLine {
  amountCents: Cents;
  vatDate: string;
  vatRubric?: VatTag | null;
  vatComponent?: VatComponent | null;
  /** The base grid of the line's VAT code: tells goods from services on a credit note (48). */
  codeBaseRubric?: VatTag | null;
  customer: ListingCustomer | null;
}

export function normalizeVatId(vatId: string | null | undefined): string | null {
  const v = (vatId ?? '').replace(/[\s./-]/g, '').toUpperCase();
  return v === '' ? null : v;
}

const inPeriod = (date: string, p: Period) => date >= p.from && date <= p.to;

function add(a: Cents, b: Cents): Cents {
  const n = a + b;
  if (!Number.isSafeInteger(n)) throw new ReportError('amount out of range');
  return n === 0 ? 0 : n;
}

const customerKey = (vatId: string | null, c: ListingCustomer | null) => (vatId ? `vat:${vatId}` : c?.contactId ? `contact:${c.contactId}` : 'unknown');

function byCustomer(a: { vatId: string | null; contactId: string | null }, b: { vatId: string | null; contactId: string | null }): number {
  if (!a.vatId !== !b.vatId) return a.vatId ? -1 : 1;
  const ka = a.vatId ?? a.contactId ?? '';
  const kb = b.vatId ?? b.contactId ?? '';
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

// ===== Intra-Community listing =====

/** L: goods (46). S: services (44). Triangular trade (T) is not supported. */
export type IntraCode = 'L' | 'S';

export interface IntraRow {
  vatId: string | null;
  countryCode: string | null;
  name: string | null;
  contactId: string | null;
  code: IntraCode;
  amountCents: Cents;
}

export interface IntraListing {
  period: Period;
  items: IntraRow[];
  /** Equals 44 + 46 - 48 of the return. */
  totalCents: Cents;
  /** The part of customers without a usable VAT number of another member state. */
  missingVatIdCents: Cents;
}

export function isIntraVatId(vatId: string | null): vatId is string {
  if (vatId === null || !/^[A-Z]{2}[0-9A-Z+*]{2,12}$/.test(vatId)) return false;
  const country = vatIdCountry(vatId);
  // XI: goods in Northern Ireland still count as intra-Community.
  return country !== 'BE' && (isEuCountry(country) || country === 'XI');
}

/** EU supplies per customer and per kind; a credit note counts negative in its own period. */
export function intraListing(lines: readonly ListingLine[], period: Period): IntraListing {
  assertPeriod(period);
  const groups = new Map<string, IntraRow>();
  for (const l of lines) {
    if (l.vatComponent !== 'base' || !inPeriod(l.vatDate, period)) continue;
    const rubric = l.vatRubric === '48' ? l.codeBaseRubric : l.vatRubric;
    if (rubric !== '44' && rubric !== '46') continue;
    const code: IntraCode = rubric === '46' ? 'L' : 'S';
    const vatId = normalizeVatId(l.customer?.vatId);
    const key = `${customerKey(vatId, l.customer)}|${code}`;
    const row = groups.get(key) ?? {
      vatId,
      countryCode: vatId && /^[A-Z]{2}/.test(vatId) ? vatIdCountry(vatId) : (l.customer?.countryCode ?? null),
      name: l.customer?.name ?? null,
      contactId: l.customer?.contactId ?? null,
      code,
      amountCents: 0,
    };
    row.amountCents = add(row.amountCents, -l.amountCents);
    groups.set(key, row);
  }
  const items = [...groups.values()].sort((a, b) => byCustomer(a, b) || (a.code < b.code ? -1 : 1));
  const total = (rows: readonly IntraRow[]) => rows.reduce((a, r) => add(a, r.amountCents), 0);
  return { period, items, totalCents: total(items), missingVatIdCents: total(items.filter((i) => !isIntraVatId(i.vatId))) };
}

// ===== Annual customer listing =====

/** Only customers above EUR 250 excl. VAT in the calendar year are listed. */
export const CLIENT_LISTING_THRESHOLD_CENTS = 25000;

/** Supplies in Belgium: the exempt supplies of article 44 have no grid and stay out. */
const CLIENT_BASE = new Set<VatTag>(['00', '01', '02', '03', '45', '49']);
const CLIENT_VAT = new Set<VatTag>(['54', '64']);

export interface ClientRow {
  vatId: string;
  name: string | null;
  contactId: string | null;
  turnoverCents: Cents;
  vatCents: Cents;
}

export interface ClientListing {
  year: number;
  items: ClientRow[];
  turnoverCents: Cents;
  vatCents: Cents;
  /** Belgian VAT-registered customers at or below the threshold. */
  belowThreshold: number;
  /** Customers with a Belgian VAT number that does not check out; correct the contact first. */
  invalidVatIds: { vatId: string; name: string | null; contactId: string | null }[];
}

export function clientListing(lines: readonly ListingLine[], year: number): ClientListing {
  const period = { from: `${year}-01-01`, to: `${year}-12-31` };
  assertPeriod(period);
  const groups = new Map<string, ClientRow>();
  for (const l of lines) {
    if (!l.vatRubric || !inPeriod(l.vatDate, period)) continue;
    const isBase = l.vatComponent === 'base' && CLIENT_BASE.has(l.vatRubric);
    const isVat = l.vatComponent === 'vat' && CLIENT_VAT.has(l.vatRubric);
    if (!isBase && !isVat) continue;
    // A credit note on an export code also goes to 49, but the export itself is not listed.
    if (l.vatRubric === '49' && l.codeBaseRubric === '47') continue;
    const vatId = normalizeVatId(l.customer?.vatId);
    if (!vatId?.startsWith('BE')) continue;
    const row = groups.get(vatId) ?? { vatId, name: l.customer?.name ?? null, contactId: l.customer?.contactId ?? null, turnoverCents: 0, vatCents: 0 };
    if (isBase) row.turnoverCents = add(row.turnoverCents, -l.amountCents);
    else row.vatCents = add(row.vatCents, -l.amountCents);
    groups.set(vatId, row);
  }
  const all = [...groups.values()].sort(byCustomer);
  const items = all.filter((r) => r.turnoverCents > CLIENT_LISTING_THRESHOLD_CENTS);
  return {
    year,
    items,
    turnoverCents: items.reduce((a, r) => add(a, r.turnoverCents), 0),
    vatCents: items.reduce((a, r) => add(a, r.vatCents), 0),
    belowThreshold: all.length - items.length,
    invalidVatIds: items.filter((r) => !isValidEnterpriseNumber(r.vatId.slice(2))).map(({ vatId, name, contactId }) => ({ vatId, name, contactId })),
  };
}
