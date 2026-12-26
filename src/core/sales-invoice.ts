import { isEuCountry, isValidEnterpriseNumber, isValidVatId } from './belgium/identifiers';
import { type BookkeepingCountry } from './countries';
import { EU_COUNTRIES } from './eu';
import { type JournalLineDraft, assertValidJournalLines } from './journal';
import { type Cents, assertCents, divRoundHalfAwayFromZero } from './money';
import { type DocumentKind, buildSalesEntry } from './postings';
import { type VatCodeDef, type VatTotal, documentVatTotals, vatOnBase } from './vat';
import { type VatPeriod, belongsInVatReturn } from './vat-period';

/** Sales invoices and credit notes: totals, numbering, finalization checks and the journal entry. */

// ===== Dates (ISO yyyy-mm-dd strings, no time zones) =====

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(s: string): boolean {
  const m = ISO_DATE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === s;
}

export function addDays(date: string, days: number): string {
  if (!isIsoDate(date)) throw new Error(`Not a date: ${date}`);
  if (!Number.isSafeInteger(days)) throw new Error('days must be an integer');
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** dd-mm-jjjj */
export function formatDateNl(date: string): string {
  if (!isIsoDate(date)) throw new Error(`Not a date: ${date}`);
  const [y, m, d] = date.split('-');
  return `${d}-${m}-${y}`;
}

// ===== Lines and totals =====

export interface InvoiceLineInput {
  description: string;
  /** Quantity in thousandths (1 = 1000). */
  quantityMilli: number;
  unitPriceCents: Cents;
  vatCode: string;
  revenueAccountId: string;
}

/** quantity x unit price, rounded half away from zero to whole cents. */
export function lineTotalCents(quantityMilli: number, unitPriceCents: Cents): Cents {
  if (!Number.isSafeInteger(quantityMilli)) throw new Error('quantityMilli must be an integer');
  assertCents(unitPriceCents, 'unitPriceCents');
  const v = Number(divRoundHalfAwayFromZero(BigInt(quantityMilli) * BigInt(unitPriceCents), 1000n));
  assertCents(v, 'line total');
  return v === 0 ? 0 : v;
}

export interface InvoiceTotals {
  lineTotals: Cents[];
  perCode: VatTotal[];
  subtotalCents: Cents;
  vatCents: Cents;
  totalCents: Cents;
}

/** What a final credit note already credited for one VAT code of the original invoice. */
export interface CreditedVat {
  vatCode: string;
  rateBps: number;
  baseCents: Cents;
  vatCents: Cents;
}

/**
 * The VAT of a credit note that follows earlier ones for the same invoice (B73): the VAT over
 * everything credited so far including this note, minus the VAT already credited. Rounding each note
 * on its own would make the notes together differ from the invoice. Notes at another rate are left out.
 */
function vatAfterEarlierCredits(t: VatTotal, def: VatCodeDef, creditedBefore: readonly CreditedVat[]): VatTotal {
  const earlier = creditedBefore.filter((c) => c.vatCode === t.vatCode && c.rateBps === def.rateBps);
  if (def.mechanism !== 'charged' || earlier.length === 0) return t;
  const baseBefore = earlier.reduce((a, c) => a + c.baseCents, 0);
  const vatBefore = earlier.reduce((a, c) => a + c.vatCents, 0);
  const vatCents = Math.max(0, vatOnBase(baseBefore + t.baseCents, def.rateBps) - vatBefore);
  return { ...t, vatCents, chargedVatCents: vatCents };
}

/**
 * Totals of an invoice or credit note as printed on the document (always positive amounts; the
 * kind gives the sign). VAT is rounded once per code over the summed base (B8). For a credit note,
 * `creditedBefore` holds the earlier final credit notes of the same invoice (B73).
 */
export function invoiceTotals(
  lines: readonly Pick<InvoiceLineInput, 'quantityMilli' | 'unitPriceCents' | 'vatCode'>[],
  codes: ReadonlyMap<string, VatCodeDef>,
  creditedBefore: readonly CreditedVat[] = [],
): InvoiceTotals {
  const lineTotals = lines.map((l) => lineTotalCents(l.quantityMilli, l.unitPriceCents));
  const perCode = documentVatTotals(
    lines.map((l, i) => ({ amountCents: lineTotals[i] ?? 0, vatCode: l.vatCode })),
    codes,
  ).map((t) => vatAfterEarlierCredits(t, codes.get(t.vatCode)!, creditedBefore));
  const subtotalCents = perCode.reduce((a, t) => a + t.baseCents, 0);
  const vatCents = perCode.reduce((a, t) => a + t.chargedVatCents, 0);
  return { lineTotals, perCode, subtotalCents, vatCents, totalCents: subtotalCents + vatCents };
}

/** The amount with the sign of the document: a credit note is negative. */
export function signedAmount(kind: DocumentKind, cents: Cents): Cents {
  return kind === 'credit_note' && cents !== 0 ? -cents : cents;
}

// ===== Numbering (B13) =====

const NUMBER_TOKEN = /\{(jjjj|jj|n+)\}/g;

/** A format has exactly one counter token {n..} (3 to 8 n's), optionally {jjjj} or {jj}, and plain characters. */
export function validateNumberFormat(format: string): string | null {
  if (format.length < 1 || format.length > 40) return 'Het nummerformaat is 1 tot 40 tekens lang.';
  const counters = format.match(/\{n+\}/g) ?? [];
  if (counters.length !== 1) return 'Het nummerformaat bevat precies een teller, bijvoorbeeld {nnnn}.';
  const n = (counters[0] ?? '').length - 2;
  if (n < 3 || n > 8) return 'De teller heeft 3 tot 8 cijfers, bijvoorbeeld {nnnn}.';
  const rest = format.replace(NUMBER_TOKEN, '');
  if (!/^[A-Za-z0-9\-_/.]*$/.test(rest)) return 'Gebruik naast {jjjj}, {jj} en {nnnn} alleen letters, cijfers en - _ / .';
  return null;
}

/** The number series: one per calendar year of the invoice date when the format contains the year. */
export function invoiceSeriesKey(format: string, invoiceDate: string): string {
  if (!isIsoDate(invoiceDate)) throw new Error(`Not a date: ${invoiceDate}`);
  return /\{jj(jj)?\}/.test(format) ? invoiceDate.slice(0, 4) : 'all';
}

export function formatInvoiceNumber(format: string, invoiceDate: string, value: number): string {
  const err = validateNumberFormat(format);
  if (err) throw new Error(err);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('value must be a positive integer');
  const year = invoiceDate.slice(0, 4);
  return format.replace(NUMBER_TOKEN, (_, token: string) => {
    if (token === 'jjjj') return year;
    if (token === 'jj') return year.slice(2);
    return String(value).padStart(token.length, '0');
  });
}

// ===== Finalization =====

export { EU_COUNTRIES };

export interface PartyForInvoice {
  name: string | null;
  addressLine1: string | null;
  postalCode: string | null;
  city: string | null;
  countryCode: string | null;
  vatId: string | null;
}

export interface FinalizationInput {
  kind: DocumentKind;
  invoiceDate: string;
  deliveryDate: string | null;
  /** The country whose rules the seller follows; the Netherlands when absent. */
  country?: BookkeepingCountry;
  seller: PartyForInvoice & { kvkNumber: string | null; enterpriseNumber?: string | null };
  buyer: PartyForInvoice;
  lines: readonly Pick<InvoiceLineInput, 'description' | 'quantityMilli' | 'unitPriceCents' | 'vatCode'>[];
  codes: ReadonlyMap<string, VatCodeDef>;
  /** `none`: the seller files no VAT returns, so the invoice has no VAT and needs no VAT id (B110). */
  vatPeriod?: VatPeriod;
  /** For a credit note: the invoice it credits. */
  credited?: {
    kind: DocumentKind;
    status: 'draft' | 'final';
    sameContact: boolean;
    totalCents: Cents;
    /** Total of the final credit notes that already credit this invoice. */
    alreadyCreditedCents: Cents;
    /** The VAT per code of those credit notes. */
    creditedBefore?: readonly CreditedVat[];
    /** The base per code of that invoice; null when unknown (an imported open item without its lines). */
    invoiced?: readonly Pick<CreditedVat, 'vatCode' | 'baseCents'>[] | null;
  } | null;
}

export interface FinalizationError {
  code: string;
  message: string;
}

const blank = (s: string | null | undefined) => !s || s.trim() === '';

/**
 * Checks before an invoice gets a number: the mandatory invoice data (B11, B12, B16), reverse charge
 * (B14), the credit note reference (B15) and sane amounts. Closed periods are enforced by the database.
 */
export function validateFinalization(input: FinalizationInput): FinalizationError[] {
  const errors: FinalizationError[] = [];
  const add = (code: string, message: string) => errors.push({ code, message });
  const { seller, buyer } = input;

  if (!isIsoDate(input.invoiceDate)) add('invoice_date', 'De factuurdatum ontbreekt of is ongeldig.');
  if (input.deliveryDate !== null && !isIsoDate(input.deliveryDate)) add('delivery_date', 'De leverdatum is ongeldig.');

  if (blank(seller.name)) add('seller_name', 'Vul bij Instellingen de bedrijfsnaam in.');
  if (blank(seller.addressLine1) || blank(seller.postalCode) || blank(seller.city)) add('seller_address', 'Vul bij Instellingen het volledige adres in (straat, postcode, plaats).');
  if (input.country === 'BE') {
    if (blank(seller.vatId)) add('seller_vat_id', 'Vul bij Instellingen het btw-nummer in.');
    else if (!seller.vatId!.startsWith('BE') || !isValidVatId(seller.vatId!)) add('seller_vat_id', 'Het btw-nummer bij Instellingen is geen geldig Belgisch btw-nummer (BE0123456749).');
    if (blank(seller.enterpriseNumber ?? null)) add('seller_enterprise_number', 'Vul bij Instellingen het ondernemingsnummer in.');
    else if (!isValidEnterpriseNumber(seller.enterpriseNumber!)) add('seller_enterprise_number', 'Het ondernemingsnummer bij Instellingen klopt niet.');
  } else {
    if (blank(seller.vatId)) {
      if (input.vatPeriod !== 'none') add('seller_vat_id', 'Vul bij Instellingen het btw-id in.');
    } else if (!/^NL\d{9}B\d{2}$/.test(seller.vatId!)) add('seller_vat_id', 'Het btw-id heeft de vorm NL123456789B01.');
    if (blank(seller.kvkNumber)) add('seller_kvk', 'Vul bij Instellingen het KVK-nummer in.');
  }

  if (blank(buyer.name)) add('buyer_name', 'De klant heeft geen naam.');
  if (blank(buyer.addressLine1) || blank(buyer.postalCode) || blank(buyer.city) || blank(buyer.countryCode)) add('buyer_address', 'Vul het volledige adres van de klant in.');

  if (input.lines.length === 0) add('no_lines', 'De factuur heeft geen regels.');
  input.lines.forEach((l, i) => {
    if (blank(l.description)) add('line_description', `Regel ${i + 1} heeft geen omschrijving.`);
    if (l.quantityMilli === 0) add('line_quantity', `Regel ${i + 1} heeft aantal 0.`);
  });

  const usedCodes = [...new Set(input.lines.map((l) => l.vatCode))].map((c) => input.codes.get(c));
  if (usedCodes.some((c) => !c)) add('vat_code', 'Een regel heeft een onbekende btw-code.');
  const defs = usedCodes.filter((c): c is VatCodeDef => !!c);
  if (input.vatPeriod === 'none' && defs.some(belongsInVatReturn)) add('vat_code', 'Deze administratie doet geen btw-aangifte, dus de factuur kan geen btw hebben. Sla het concept opnieuw op.');
  if (defs.some((d) => d.direction !== 'sales')) add('vat_code', 'Gebruik op een verkoopfactuur alleen verkoopcodes.');
  if (defs.some((d) => d.requiresCustomerVatId) && blank(buyer.vatId)) {
    add('buyer_vat_id', 'Bij btw verlegd moet het btw-id van de klant op de factuur. Vul het in bij het contact.');
  }
  if (input.country === 'BE') {
    const buyerVatId = (buyer.vatId ?? '').replace(/[\s.]/g, '').toUpperCase();
    if (buyerVatId !== '' && !isValidVatId(buyerVatId)) add('buyer_vat_id', 'Het btw-nummer van de klant klopt niet. Verbeter het bij het contact.');
    if (defs.some((d) => d.baseRubric === '45') && buyerVatId !== '' && !buyerVatId.startsWith('BE')) {
      add('buyer_vat_id', 'De verlegging naar de medecontractant vereist een klant met een Belgisch btw-nummer.');
    }
    if (defs.some((d) => d.baseRubric === '44' || d.baseRubric === '46')) {
      // Goods to Northern Ireland are still intra-Community, services are not (BE26).
      const northernIreland = buyerVatId.startsWith('XI') && (buyer.countryCode === 'GB' || buyer.countryCode === 'XI') && !defs.some((d) => d.baseRubric === '44');
      if (!northernIreland && (buyer.countryCode === 'BE' || !isEuCountry(buyer.countryCode))) add('buyer_country', 'Diensten en leveringen binnen de EU vereisen een klant in een ander EU-land.');
      if (buyerVatId.startsWith('BE')) add('buyer_vat_id', 'Voor een verkoop binnen de EU is een btw-nummer van een ander EU-land nodig.');
    }
  }
  if (defs.some((d) => d.baseRubric === '3b')) {
    const cc = buyer.countryCode ?? '';
    if (cc === 'NL' || !(EU_COUNTRIES as readonly string[]).includes(cc)) add('buyer_country', 'Diensten met btw verlegd naar de EU vereisen een klant in een ander EU-land.');
  }

  if (errors.some((e) => e.code === 'vat_code' || e.code === 'line_quantity')) return errors;
  if (input.lines.length > 0) {
    const totals = invoiceTotals(input.lines, input.codes, input.credited?.creditedBefore);
    if (totals.perCode.some((t) => t.baseCents < 0)) add('negative_base', 'Het bedrag per btw-code mag niet negatief zijn.');
    if (totals.totalCents <= 0) add('total', 'Het totaal moet groter zijn dan 0.');
    if (input.kind === 'credit_note') {
      const c = input.credited;
      if (!c) add('credited', 'Een creditfactuur verwijst naar de oorspronkelijke factuur.');
      else {
        if (c.kind !== 'invoice' || c.status !== 'final') add('credited', 'Alleen een definitieve factuur kan worden gecrediteerd.');
        if (!c.sameContact) add('credited', 'De creditfactuur moet aan dezelfde klant zijn als de oorspronkelijke factuur.');
        if (totals.totalCents + c.alreadyCreditedCents > c.totalCents) add('credited', 'Er wordt meer gecrediteerd dan de oorspronkelijke factuur.');
        // The total alone would let VAT be credited that was never invoiced (B77).
        const base = (rows: readonly Pick<CreditedVat, 'vatCode' | 'baseCents'>[], code: string) => rows.filter((r) => r.vatCode === code).reduce((a, r) => a + r.baseCents, 0);
        for (const t of c.invoiced ? totals.perCode : []) {
          if (input.codes.get(t.vatCode)?.mechanism !== 'charged') continue;
          if (t.baseCents + base(c.creditedBefore ?? [], t.vatCode) > base(c.invoiced!, t.vatCode)) {
            add('credited', `Met btw-code ${t.vatCode} wordt meer gecrediteerd dan er met die code is gefactureerd.`);
          }
        }
      }
    }
  }
  if (input.kind === 'invoice' && input.credited) add('credited', 'Alleen een creditfactuur verwijst naar een andere factuur.');
  if (errors.length === 0) {
    try {
      invoiceVatDate(input);
    } catch (e) {
      add('vat_date', (e as Error).message);
    }
  }
  return errors;
}

/**
 * The VAT date of the journal entry. Codes on delivery date (EU services, B6/O6) use the delivery
 * date, others the invoice date (B10). A credit note always uses its own date (O4).
 */
export function invoiceVatDate(input: Pick<FinalizationInput, 'kind' | 'invoiceDate' | 'deliveryDate' | 'lines' | 'codes'>): string {
  if (input.kind === 'credit_note') return input.invoiceDate;
  const bases = new Set(input.lines.map((l) => input.codes.get(l.vatCode)?.periodBasis ?? 'invoice_date'));
  const onDelivery = bases.has('delivery_date');
  const delivery = input.deliveryDate ?? input.invoiceDate;
  if (onDelivery && bases.has('invoice_date') && delivery !== input.invoiceDate) {
    throw new Error('EU-diensten en andere btw-codes met een afwijkende leverdatum kunnen niet op een factuur; maak twee facturen.');
  }
  return onDelivery ? delivery : input.invoiceDate;
}

// ===== Journal entry =====

export interface SalesInvoiceEntryLine extends JournalLineDraft {
  /** Debtors lines: which open item the line belongs to. */
  openItem?: 'self' | 'original';
}

/**
 * The journal entry of a final invoice or credit note (paragraph 7). Every debtors line carries its
 * open item. A credit note reduces the open item of the original invoice as far as it is open; the
 * rest becomes the credit note's own (negative) open item.
 */
export function buildSalesInvoiceEntry(input: {
  kind: DocumentKind;
  lines: readonly InvoiceLineInput[];
  codes: ReadonlyMap<string, VatCodeDef>;
  accounts: { debtors: string; vatPayable: string };
  /** Credit note: the amount still open on the original invoice (debtors balance). */
  originalOpenCents?: Cents;
  /** Credit note: the VAT of the earlier final credit notes for the same invoice. */
  creditedBefore?: readonly CreditedVat[];
}): SalesInvoiceEntryLine[] {
  const totals = invoiceTotals(input.lines, input.codes, input.creditedBefore);
  const entry = buildSalesEntry({
    kind: input.kind,
    lines: input.lines.map((l, i) => ({ accountId: l.revenueAccountId, amountCents: totals.lineTotals[i] ?? 0, vatCode: l.vatCode })),
    codes: input.codes,
    accounts: input.accounts,
    vatTotals: totals.perCode,
  });
  const out: SalesInvoiceEntryLine[] = [];
  for (const l of entry) {
    if (l.accountId !== input.accounts.debtors || l.vatRubric) {
      out.push(l);
      continue;
    }
    if (input.kind === 'invoice') {
      out.push({ ...l, openItem: 'self' });
      continue;
    }
    const credit = -l.amountCents;
    const open = Math.max(0, input.originalOpenCents ?? 0);
    const toOriginal = Math.min(credit, open);
    if (toOriginal > 0) out.push({ ...l, amountCents: -toOriginal, openItem: 'original' });
    if (credit - toOriginal > 0) out.push({ ...l, amountCents: -(credit - toOriginal), openItem: 'self' });
  }
  assertValidJournalLines(out);
  return out;
}

// ===== Quantities (thousandths, no floating point) =====

/** Parses "2", "1,5", "0.25" or "-1" into thousandths. At most three decimals. */
export function parseQuantityMilli(input: string): number {
  const s = input.trim().replace(/\s+/g, '');
  const m = /^([+-]?)(\d{1,9})(?:[.,](\d{1,3}))?$/.exec(s);
  if (!m) throw new Error(`Geen geldig aantal: "${input}"`);
  const v = Number(m[2]) * 1000 + Number((m[3] ?? '').padEnd(3, '0'));
  const signed = m[1] === '-' ? -v : v;
  return signed === 0 ? 0 : signed;
}

/** Formats thousandths Dutch style: 1500 -> "1,5", 2000 -> "2". */
export function formatQuantity(milli: number): string {
  if (!Number.isSafeInteger(milli)) throw new Error('quantity must be an integer number of thousandths');
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(milli);
  const whole = Math.trunc(abs / 1000);
  const frac = String(abs % 1000).padStart(3, '0').replace(/0+$/, '');
  return `${sign}${whole}${frac ? `,${frac}` : ''}`;
}
