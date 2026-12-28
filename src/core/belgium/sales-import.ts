import { EU_COUNTRIES } from '../eu';
import { assertValidJournalLines } from '../journal';
import { type Cents } from '../money';
import { type DocumentKind, buildSalesEntry } from '../postings';
import { type SalesInvoiceEntryLine, isIsoDate } from '../sales-invoice';
import { type VatCodeDef, vatOnBase } from '../vat';
import { isValidEnterpriseNumber, isValidVatId, normalizeEnterpriseNumber, vatIdCountry } from './identifiers';
import { type ParsedUbl, type StoredUbl } from './ubl';

/**
 * Sales invoices from an earlier program (docs/beslissingen-belgie.md BE55): read from e-invoices (UBL) or from a
 * table (CSV, Excel), and sorted into what the books already hold and what still has to be booked. Amounts are those
 * of the old invoice. What does not add up is refused with a reason, never corrected.
 */

export interface ImportedCustomer {
  name: string;
  vatId: string | null;
  enterpriseNumber: string | null;
  countryCode: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  postalCode: string | null;
  city: string | null;
}

export interface ImportedVatLine {
  /** The VAT category of an e-invoice; a table has none. */
  category: string | null;
  /** Null when the source gives VAT without a rate that fits it. */
  rateBps: number | null;
  baseCents: Cents;
  vatCents: Cents;
}

/** Amounts are positive, as on the document; the kind gives the sign. */
export interface ImportedInvoice {
  kind: DocumentKind;
  number: string;
  invoiceDate: string;
  deliveryDate: string | null;
  dueDate: string | null;
  /** The invoice a credit note says it credits. */
  creditedNumber: string | null;
  customer: ImportedCustomer;
  reference: string | null;
  description: string | null;
  vatLines: ImportedVatLine[];
  subtotalCents: Cents;
  vatCents: Cents;
  totalCents: Cents;
  /** What the source says is still unpaid. Null when it does not say. */
  openCents: Cents | null;
}

/** One invoice of a source, or why it cannot be read. `source` is the file name or the row. */
export interface ReadInvoice {
  source: string;
  number: string | null;
  invoice: ImportedInvoice | null;
  error: string | null;
  notes: string[];
}

/** Rounding per line can move the VAT of an invoice by some cents; more is no rounding. */
export const VAT_TOLERANCE_CENTS = 5;
const RATES = [2100, 1200, 600];

class Unreadable extends Error {}

/** The numbers of a customer, without the ones that cannot be right. */
function customerNumbers(rawVat: string | null, rawEnterprise: string | null): { vatId: string | null; enterpriseNumber: string | null; notes: string[] } {
  const notes: string[] = [];
  const enterprise = rawEnterprise ? normalizeEnterpriseNumber(rawEnterprise) : null;
  let vat = rawVat?.replace(/[\s.\-/]/g, '').toUpperCase() || null;
  // Many programs keep a Belgian number without its country.
  if (vat && /^\d{9,10}$/.test(vat)) vat = `BE${vat}`;
  if (vat && /^BE\d{9}$/.test(vat)) vat = `BE0${vat.slice(2)}`;
  if (vat && !isValidVatId(vat)) {
    notes.push(`Het btw-nummer ${vat.slice(0, 20)} is ongeldig en is niet overgenomen.`);
    vat = null;
  }
  let enterpriseNumber = vat?.startsWith('BE') ? vat.slice(2) : null;
  if (enterprise && isValidEnterpriseNumber(enterprise)) enterpriseNumber ??= enterprise;
  else if (rawEnterprise?.trim() && !enterpriseNumber) notes.push(`Het ondernemingsnummer ${rawEnterprise.trim().slice(0, 20)} is ongeldig en is niet overgenomen.`);
  return { vatId: vat, enterpriseNumber, notes };
}

function checked(i: Omit<ImportedInvoice, 'subtotalCents' | 'vatCents'>): ImportedInvoice {
  const subtotalCents = i.vatLines.reduce((n, l) => n + l.baseCents, 0);
  const vatCents = i.vatLines.reduce((n, l) => n + l.vatCents, 0);
  if (i.number.length > 100) throw new Unreadable('Het factuurnummer is langer dan 100 tekens.');
  if (i.vatLines.some((l) => l.baseCents < 0 || l.vatCents < 0)) throw new Unreadable('De factuur heeft voor een btw-tarief een negatief bedrag.');
  if (i.totalCents <= 0) throw new Unreadable('Het totaal is niet groter dan 0.');
  if (subtotalCents + vatCents !== i.totalCents) throw new Unreadable('Het bedrag zonder btw en de btw zijn samen niet het totaal van de factuur.');
  if (i.openCents !== null && (i.openCents < 0 || i.openCents > i.totalCents)) throw new Unreadable('Het openstaande bedrag is negatief of hoger dan het totaal van de factuur.');
  return { ...i, subtotalCents, vatCents };
}

function attempt(source: string, number: string | null, read: (notes: string[]) => ImportedInvoice): ReadInvoice {
  const notes: string[] = [];
  try {
    return { source, number, invoice: read(notes), error: null, notes };
  } catch (e) {
    if (e instanceof Unreadable) return { source, number, invoice: null, error: e.message, notes };
    throw e;
  }
}

// ===== E-invoices =====

/** The sale in an e-invoice that this administration sent. */
export function saleFromUbl(source: string, ubl: Pick<ParsedUbl, 'sale'> & { invoice: Omit<StoredUbl, 'otherBuyer'> }): ReadInvoice {
  const u = ubl.invoice;
  return attempt(source, u.invoiceNumber, (notes) => {
    if (!u.invoiceNumber) throw new Unreadable('Het factuurnummer ontbreekt.');
    if (!u.buyer.name) throw new Unreadable('De naam van de klant ontbreekt.');
    if (u.currency !== 'EUR') throw new Unreadable(`De factuur is in ${u.currency}. Alleen facturen in euro worden ingelezen.`);
    if (u.roundingCents !== 0) notes.push('Het te betalen bedrag op de factuur is afgerond. Het totaal hier is zonder die afronding.');
    const numbers = customerNumbers(u.buyer.vatId, u.buyer.enterpriseNumber);
    notes.push(...numbers.notes);
    return checked({
      kind: u.creditNote ? 'credit_note' : 'invoice',
      number: u.invoiceNumber,
      invoiceDate: u.invoiceDate,
      deliveryDate: u.deliveryDate,
      dueDate: u.dueDate,
      creditedNumber: u.creditNote ? ubl.sale.creditedNumber : null,
      customer: {
        name: u.buyer.name,
        ...ubl.sale.buyer,
        vatId: numbers.vatId,
        enterpriseNumber: numbers.enterpriseNumber,
      },
      reference: ubl.sale.reference,
      description: u.description || null,
      vatLines: u.vatLines,
      totalCents: u.totalCents,
      openCents: null,
    });
  });
}

// ===== Tables =====

export const TABLE_COLUMNS = {
  number: { label: 'Factuurnummer', names: ['factuurnummer', 'factuurnr', 'nummer', 'nr', 'documentnummer', 'invoicenumber', 'invoiceno', 'number', 'numerofacture', 'numero', 'nfacture'] },
  invoiceDate: { label: 'Factuurdatum', names: ['factuurdatum', 'datum', 'documentdatum', 'invoicedate', 'date', 'datefacture'] },
  customer: { label: 'Naam van de klant', names: ['klant', 'klantnaam', 'naamklant', 'naam', 'bedrijfsnaam', 'customer', 'customername', 'client', 'nomclient', 'nom'] },
  base: { label: 'Bedrag zonder btw', names: ['bedragexclbtw', 'totaalexclbtw', 'exclbtw', 'bedragzonderbtw', 'totaalexcl', 'bedragexcl', 'excl', 'maatstafvanheffing', 'maatstaf', 'netto', 'nettobedrag', 'subtotaal', 'subtotal', 'totalexclvat', 'amountexclvat', 'net', 'montanthtva', 'totalhtva', 'htva', 'totalht'] },
  vat: { label: 'Btw-bedrag', names: ['btw', 'btwbedrag', 'bedragbtw', 'totaalbtw', 'vat', 'vatamount', 'tva', 'montanttva', 'totaltva'] },
  total: { label: 'Totaal met btw', names: ['totaal', 'totaalinclbtw', 'bedraginclbtw', 'inclbtw', 'totaalincl', 'bedragincl', 'incl', 'bedrag', 'brutobedrag', 'total', 'totalinclvat', 'amountinclvat', 'amount', 'totaltvac', 'montanttvac', 'tvac', 'totalttc'] },
  rate: { label: 'Btw-tarief', names: ['btwtarief', 'btwpercentage', 'btwperc', 'btwpct', 'tarief', 'vatrate', 'vatpct', 'vatpercentage', 'tauxtva', 'tvapct', 'taux'] },
  kind: { label: 'Soort (factuur of creditnota)', names: ['soort', 'type', 'documenttype', 'kind', 'typedocument'] },
  creditedNumber: { label: 'Creditnota van factuur', names: ['creditnotavanfactuur', 'oorspronkelijkefactuur', 'creditedinvoice', 'factureoriginale'] },
  dueDate: { label: 'Vervaldatum', names: ['vervaldatum', 'vervaldag', 'duedate', 'echeance', 'dateecheance'] },
  deliveryDate: { label: 'Leverdatum', names: ['leverdatum', 'leveringsdatum', 'deliverydate', 'datelivraison'] },
  open: { label: 'Nog te betalen', names: ['openstaand', 'openstaandbedrag', 'openbedrag', 'open', 'saldo', 'nogtebetalen', 'tebetalen', 'openamount', 'balance', 'solde', 'solderestant'] },
  vatId: { label: 'Btw-nummer klant', names: ['btwnummer', 'btwnr', 'btwnummerklant', 'klantbtwnummer', 'vatnumber', 'vatid', 'numerotva', 'ntva'] },
  enterpriseNumber: { label: 'Ondernemingsnummer klant', names: ['ondernemingsnummer', 'kbonummer', 'enterprisenumber', 'numeroentreprise'] },
  addressLine1: { label: 'Adres', names: ['adres', 'straat', 'straatennummer', 'address', 'street', 'adresse', 'rue'] },
  postalCode: { label: 'Postcode', names: ['postcode', 'zip', 'zipcode', 'postalcode', 'codepostal'] },
  city: { label: 'Gemeente', names: ['gemeente', 'plaats', 'stad', 'woonplaats', 'city', 'ville', 'localite'] },
  countryCode: { label: 'Land', names: ['land', 'landcode', 'country', 'countrycode', 'pays'] },
  reference: { label: 'Referentie', names: ['referentie', 'ref', 'reference', 'uwreferentie'] },
  description: { label: 'Omschrijving', names: ['omschrijving', 'beschrijving', 'description', 'libelle'] },
} as const satisfies Record<string, { label: string; names: readonly string[] }>;
export type TableColumn = keyof typeof TABLE_COLUMNS;
export const TABLE_COLUMN_KEYS = Object.keys(TABLE_COLUMNS) as [TableColumn, ...TableColumn[]];
/** Which column of the file (from 0) holds what. */
export type TableMapping = Partial<Record<TableColumn, number>>;

export interface TableRow {
  /** The row in the file, from 1. */
  line: number;
  cells: string[];
}

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/%/g, 'pct').replace(/[^a-z0-9]/g, '');

/** What the titles of the columns say; the user corrects it. */
export function suggestMapping(header: readonly string[]): TableMapping {
  const names = header.map(plain);
  const out: TableMapping = {};
  for (const key of TABLE_COLUMN_KEYS) {
    for (const name of TABLE_COLUMNS[key].names) {
      const at = names.indexOf(name);
      if (at >= 0 && !Object.values(out).includes(at)) {
        out[key] = at;
        break;
      }
    }
  }
  return out;
}

/** What the mapping still misses before a row can be read. */
export function missingColumns(m: TableMapping): string[] {
  const missing = (['number', 'invoiceDate', 'customer'] as const).filter((k) => m[k] === undefined).map((k): string => TABLE_COLUMNS[k].label);
  if ([m.base, m.vat, m.total].filter((c) => c !== undefined).length < 2) missing.push('twee van de drie bedragen (zonder btw, btw, totaal met btw)');
  return missing;
}

/** A table whose first row holds the titles. The separator is the one that splits that row most. */
export function guessSeparator(text: string): ';' | ',' | '\t' {
  const first = text.split(/\r?\n/, 1)[0]!.replace(/"[^"]*"/g, '');
  const count = (c: string) => first.split(c).length;
  return ([';', '\t', ','] as const).reduce((best, c) => (count(c) > count(best) ? c : best), ';' as ';' | ',' | '\t');
}

/**
 * An amount as people and programs write it, into cents. "1.234" can be a thousand or a decimal number and is
 * refused; in Excel a point is always decimal, and a sum there can be a hair off a whole cent.
 */
export function tableAmount(raw: string, label: string, excel = false): Cents {
  let t = raw.replace(/[\s\u00a0\u202f'€]|EUR/gi, '');
  let negative = false;
  const wrapped = /^\((.*)\)$/.exec(t);
  if (wrapped) [negative, t] = [true, wrapped[1]!];
  if (/^[-\u2212]|[-\u2212]$/.test(t)) [negative, t] = [!negative, t.replace(/^[-\u2212]|[-\u2212]$/, '')];
  t = t.replace(/^\+/, '');
  const fail = (why = 'is geen geldig bedrag') => new Unreadable(`${label} ${why}: "${raw.trim().slice(0, 30)}".`);
  let whole: string;
  let decimals: string;
  if (excel && /^\d+(\.\d+)?$/.test(t)) {
    [whole, decimals = ''] = t.split('.') as [string, string?];
    const tail = decimals.slice(2).padEnd(4, '0').slice(0, 4);
    if (tail === '9999') {
      const up = BigInt(whole + decimals.slice(0, 2)) + 1n;
      return sign(up);
    }
    if (tail !== '0000') throw fail('heeft meer dan twee decimalen');
    decimals = decimals.slice(0, 2);
  } else {
    if (/^\d{1,3}[.,]\d{3}$/.test(t)) throw fail('is niet duidelijk (duizendtal of decimalen)');
    const grouped = /^(\d{1,3}(?:([.,])\d{3})+)(?:([.,])(\d{1,2}))?$/.exec(t);
    const simple = /^(\d+)(?:[.,](\d{1,2})0*)?$/.exec(t);
    if (grouped && grouped[2] !== grouped[3] && !(grouped[1]!.includes('.') && grouped[1]!.includes(','))) [whole, decimals] = [grouped[1]!.replace(/[.,]/g, ''), grouped[4] ?? ''];
    else if (simple) [whole, decimals] = [simple[1]!, simple[2] ?? ''];
    else throw fail();
  }
  return sign(BigInt(whole + decimals.padEnd(2, '0')));

  function sign(v: bigint): Cents {
    if (v > 1_000_000_000_000n) throw fail('is te groot');
    const n = Number(v);
    return negative && n !== 0 ? -n : n;
  }
}

/** dd/mm/yyyy, d-m-yyyy, yyyy-mm-dd, or the day number of Excel. */
export function tableDate(raw: string, label: string, excel = false): string {
  const t = raw.trim().replace(/[ T]\d{1,2}:\d{2}(:\d{2})?.*$/, '');
  let iso = t;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (m) iso = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  // Day 25569 is 1970-01-01; five digits cover 1927 to 2173.
  else if (excel && /^\d{5}(\.\d+)?$/.test(t)) iso = new Date((Number(t.slice(0, 5)) - 25569) * 86_400_000).toISOString().slice(0, 10);
  if (!isIsoDate(iso)) throw new Unreadable(`${label} is geen geldige datum: "${raw.trim().slice(0, 30)}".`);
  return iso;
}

function tableRate(raw: string, excel: boolean): number {
  const m = /^(\d{1,2})(?:[.,](\d{1,2})\d*)?$/.exec(raw.replace(/[\s%]/g, ''));
  if (!m) throw new Unreadable(`Het btw-tarief is geen geldig percentage: "${raw.trim().slice(0, 20)}".`);
  const bps = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  // A cell with the format "percentage" holds 0.21.
  return excel && !raw.includes('%') && bps > 0 && bps < 100 ? bps * 100 : bps;
}

/** The rate that explains the VAT, when exactly one does. */
function rateFor(baseCents: Cents, vatCents: Cents): number | null {
  if (vatCents === 0) return 0;
  const fits = RATES.filter((r) => Math.abs(vatOnBase(baseCents, r) - vatCents) <= Math.min(VAT_TOLERANCE_CENTS, Math.floor(baseCents / 100)));
  return fits.length === 1 ? fits[0]! : null;
}

const CREDIT = /^(c|cn|cr|creditnota|creditfactuur|credit|creditnote|notedecredit|nc|381)$/;
const COUNTRY_NAMES: Record<string, string> = { belgie: 'BE', belgique: 'BE', belgium: 'BE', nederland: 'NL', paysbas: 'NL', netherlands: 'NL', frankrijk: 'FR', france: 'FR', duitsland: 'DE', allemagne: 'DE', germany: 'DE', luxemburg: 'LU', luxembourg: 'LU' };

/** The invoices of a table: a row per invoice, or a row per VAT rate with the same number. */
export function salesFromTable(rows: readonly TableRow[], mapping: TableMapping, excel = false): ReadInvoice[] {
  const cell = (r: TableRow, k: TableColumn) => (mapping[k] === undefined ? '' : (r.cells[mapping[k]] ?? '').trim());
  const groups = new Map<string, TableRow[]>();
  const out: ReadInvoice[] = [];
  for (const r of rows) {
    if (r.cells.every((c) => c.trim() === '')) continue;
    const number = cell(r, 'number');
    // A row without a number is named too: a total at the bottom, or an invoice that would otherwise be lost.
    if (!number) out.push({ source: `Rij ${r.line}`, number: null, invoice: null, error: 'Het factuurnummer ontbreekt.', notes: [] });
    else groups.set(number, [...(groups.get(number) ?? []), r]);
  }
  for (const [number, group] of groups) {
    const source = group.length === 1 ? `Rij ${group[0]!.line}` : `Rijen ${group.map((r) => r.line).join(', ')}`;
    out.push(attempt(source, number, (notes) => readGroup(number, group, notes)));
  }
  return out;

  function readGroup(number: string, group: TableRow[], notes: string[]): ImportedInvoice {
    const first = group[0]!;
    for (const k of ['invoiceDate', 'customer', 'kind'] as const) {
      if (group.some((r) => cell(r, k) !== cell(first, k))) throw new Unreadable(`De rijen met dit nummer hebben niet dezelfde ${k === 'invoiceDate' ? 'datum' : k === 'customer' ? 'klant' : 'soort'}.`);
    }
    const customer = cell(first, 'customer');
    if (!customer) throw new Unreadable('De naam van de klant ontbreekt.');
    const amountOf = (r: TableRow, k: 'base' | 'vat' | 'total' | 'open') => (cell(r, k) === '' ? null : tableAmount(cell(r, k), TABLE_COLUMNS[k].label, excel));
    const stated = group.map((r) => ({ base: amountOf(r, 'base'), vat: amountOf(r, 'vat'), total: amountOf(r, 'total'), rate: cell(r, 'rate') }));
    // A program can repeat the total of the invoice on every row; then it says nothing about the row.
    const repeated = group.length > 1 && stated.every((s) => s.total !== null && s.total === stated[0]!.total && s.base !== null && s.vat !== null);
    const lines = stated.map((s) => {
      const base = s.base ?? (s.total !== null && s.vat !== null ? s.total - s.vat : null);
      const vat = s.vat ?? (s.total !== null && base !== null ? s.total - base : null);
      if (base === null || vat === null) throw new Unreadable('Er ontbreken bedragen: twee van de drie (zonder btw, btw, totaal) zijn nodig.');
      return { base, vat, total: s.total ?? base + vat, rate: s.rate };
    });
    const repeats = repeated && lines.reduce((n, l) => n + l.base + l.vat, 0) === stated[0]!.total;
    // Two rows that are the same are an invoice that is in the file twice, unless the total on them says otherwise.
    if (!repeats && new Set(group.map((r) => JSON.stringify(r.cells))).size < group.length) throw new Unreadable('Deze factuur staat twee keer in het bestand.');
    const total = repeats ? stated[0]!.total! : lines.reduce((n, l) => n + l.total, 0);
    const word = plain(cell(first, 'kind'));
    const credit = CREDIT.test(word) || total < 0;
    const s = credit && total < 0 ? -1 : 1;
    const open = [...new Set(group.map((r) => amountOf(r, 'open')).filter((v) => v !== null))];
    if (open.length > 1) throw new Unreadable('De rijen met dit nummer hebben niet hetzelfde openstaande bedrag.');
    const numbers = customerNumbers(cell(first, 'vatId') || null, cell(first, 'enterpriseNumber') || null);
    notes.push(...numbers.notes);
    const land = cell(first, 'countryCode');
    const country = COUNTRY_NAMES[plain(land)] ?? (/^[A-Za-z]{2}$/.test(land) ? land.toUpperCase() : null);
    if (land && !country) notes.push(`Het land "${land.slice(0, 30)}" is niet herkend.`);
    const optional = (k: TableColumn, max: number) => cell(first, k).slice(0, max) || null;
    const optionalDate = (k: 'dueDate' | 'deliveryDate') => (cell(first, k) ? tableDate(cell(first, k), TABLE_COLUMNS[k].label, excel) : null);
    return checked({
      kind: credit ? 'credit_note' : 'invoice',
      number,
      invoiceDate: tableDate(cell(first, 'invoiceDate'), 'De factuurdatum', excel),
      deliveryDate: optionalDate('deliveryDate'),
      dueDate: optionalDate('dueDate'),
      creditedNumber: credit ? optional('creditedNumber', 100) : null,
      customer: {
        name: customer.slice(0, 200),
        vatId: numbers.vatId,
        enterpriseNumber: numbers.enterpriseNumber,
        countryCode: country ?? (numbers.vatId ? vatIdCountry(numbers.vatId) : null),
        addressLine1: optional('addressLine1', 200),
        addressLine2: null,
        postalCode: optional('postalCode', 20),
        city: optional('city', 100),
      },
      reference: optional('reference', 200),
      description: optional('description', 500),
      vatLines: lines.map((l) => {
        const [baseCents, vatCents] = [s * l.base || 0, s * l.vat || 0];
        return { category: null, rateBps: l.rate ? tableRate(l.rate, excel) : rateFor(baseCents, vatCents), baseCents, vatCents };
      }),
      totalCents: s * total,
      openCents: open.length ? s * open[0]! || 0 : null,
    });
  }
}

// ===== What to do with an invoice =====

/** `reference`: paid and in the old books. `open`: in the old books and unpaid. `booked`: not in any books yet. */
export const IMPORT_TREATMENTS = ['reference', 'open', 'booked'] as const;
export type ImportTreatment = (typeof IMPORT_TREATMENTS)[number];

export interface BooksPeriods {
  /** The first day kept in Daelder; everything before it is in the opening balance. */
  start: string;
  /** Years that were imported from another program. */
  imported: readonly { start: string; end: string }[];
  isClosed: (date: string, hasVat: boolean) => boolean;
}

/** Whether the books hold this invoice already, so that revenue and VAT never count twice. */
export function inTheBooks(date: string, books: BooksPeriods): boolean {
  return date < books.start || books.imported.some((p) => p.start <= date && date <= p.end);
}

export type VatCodeChoice = { code: string; error: null } | { code: null; error: string };

/** The VAT code of a line that has to be booked. `zeroCode` is the user's choice for a line that only says 0%. */
export function salesVatCode(l: ImportedVatLine, customer: Pick<ImportedCustomer, 'vatId' | 'countryCode'>, zeroCode: string | null): VatCodeChoice {
  const is = (code: string): VatCodeChoice => ({ code, error: null });
  const no = (error: string): VatCodeChoice => ({ code: null, error });
  if (l.rateBps === null) return no('Het btw-tarief is niet duidelijk. Geef per tarief een rij met hetzelfde factuurnummer.');
  if (l.rateBps !== 0) {
    if (!RATES.includes(l.rateBps) || (l.category !== null && l.category !== 'S')) return no(`Btw van ${l.rateBps / 100}% bestaat in België niet voor een verkoop.`);
    if (Math.abs(vatOnBase(l.baseCents, l.rateBps) - l.vatCents) > VAT_TOLERANCE_CENTS) return no(`De btw past niet bij het tarief van ${l.rateBps / 100}%. Boek deze factuur zelf.`);
    return is(`V${l.rateBps / 100}`);
  }
  if (l.vatCents !== 0) return no('De factuur rekent btw bij een tarief van 0%.');
  const country = customer.vatId ? vatIdCountry(customer.vatId) : customer.countryCode;
  const otherEu = country !== 'BE' && (EU_COUNTRIES as readonly string[]).includes(country ?? '');
  switch (l.category) {
    case 'Z':
      return is('V0');
    case 'AE':
      if (country === 'BE') return is('VVERL');
      return otherEu ? is('VEUD') : no('De btw is verlegd, maar de klant is niet uit België of een ander EU-land.');
    case 'K':
      return otherEu ? is('VEUG') : no('Een levering binnen de EU vereist een klant uit een ander EU-land.');
    case 'G':
      return is('VEXP');
    case 'E':
      return is('VVRIJ');
    case 'O':
      return is('VGEEN');
    default:
      return zeroCode ? is(zeroCode) : no('De factuur heeft geen btw. Kies hierboven waarom.');
  }
}

/**
 * The journal entry of an imported invoice with the VAT as printed on it. A credit note lowers the open amount of its
 * invoice as far as there is one, the same way as one made in the app.
 */
export function importedSalesEntry(input: {
  kind: DocumentKind;
  lines: readonly { accountId: string; vatCode: string; baseCents: Cents; vatCents: Cents }[];
  codes: ReadonlyMap<string, VatCodeDef>;
  accounts: { debtors: string; vatPayable: string };
  originalOpenCents: Cents;
}): SalesInvoiceEntryLine[] {
  const perCode = new Map<string, { baseCents: Cents; vatCents: Cents }>();
  for (const l of input.lines) {
    const t = perCode.get(l.vatCode) ?? { baseCents: 0, vatCents: 0 };
    perCode.set(l.vatCode, { baseCents: t.baseCents + l.baseCents, vatCents: t.vatCents + l.vatCents });
  }
  const entry = buildSalesEntry({
    kind: input.kind,
    lines: input.lines.map((l) => ({ accountId: l.accountId, amountCents: l.baseCents, vatCode: l.vatCode })),
    codes: input.codes,
    accounts: input.accounts,
    vatTotals: [...perCode].map(([vatCode, t]) => ({ vatCode, ...t, chargedVatCents: t.vatCents })),
  });
  const out = entry.flatMap((l): SalesInvoiceEntryLine[] => {
    if (l.accountId !== input.accounts.debtors) return [l];
    if (input.kind === 'invoice') return [{ ...l, openItem: 'self' }];
    const toOriginal = Math.min(-l.amountCents, Math.max(0, input.originalOpenCents));
    const rest = -l.amountCents - toOriginal;
    return [...(toOriginal > 0 ? [{ ...l, amountCents: -toOriginal, openItem: 'original' as const }] : []), ...(rest > 0 ? [{ ...l, amountCents: -rest, openItem: 'self' as const }] : [])];
  });
  assertValidJournalLines(out);
  return out;
}

// ===== Numbers and files =====

/** The counter in a number of the app's own series, or null when the number is not one of those. */
export function seriesValue(format: string, invoiceDate: string, number: string): number | null {
  const pattern = format.split(/(\{(?:jjjj|jj|n+)\})/).map((part) => {
    if (part === '{jjjj}') return invoiceDate.slice(0, 4);
    if (part === '{jj}') return invoiceDate.slice(2, 4);
    if (/^\{n+\}$/.test(part)) return `(\\d{${part.length - 2},8})`;
    return part.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
  });
  const m = new RegExp(`^${pattern.join('')}$`).exec(number);
  return m ? Number(m[1]) : null;
}

const stem = (filename: string) => filename.toLowerCase().replace(/\.[a-z0-9]{1,4}$/, '');
const loose = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The PDF whose name is or contains this invoice number. Null when there is none or more than one. */
export function pdfForInvoice(number: string, filenames: readonly string[]): string | null {
  const wanted = loose(number);
  if (!wanted) return null;
  const names = filenames.map((f) => ({ f, name: loose(stem(f)) }));
  const exact = names.filter((n) => n.name === wanted);
  const hits = exact.length ? exact : names.filter((n) => `-${n.name}-`.includes(`-${wanted}-`));
  // A short number such as "12" also turns up in dates and amounts.
  return hits.length === 1 && (exact.length === 1 || wanted.length >= 4) ? hits[0]!.f : null;
}
