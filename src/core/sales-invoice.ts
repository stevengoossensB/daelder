import { isEuCountry, isValidEnterpriseNumber, isValidVatId } from './belgium/identifiers';
import { type BookkeepingCountry } from './countries';
import { type JournalLineDraft, assertValidJournalLines } from './journal';
import { type Cents, assertCents, divRoundHalfAwayFromZero } from './money';
import { type DocumentKind, buildSalesEntry } from './postings';
import { normalizeVatId, quarterOf, quarterPeriod } from './reports';
import { type VatCodeDef, type VatTotal, documentVatTotals, isDutchRubric, isReverseCharged, isReverseChargedSale, vatOnBase } from './vat';
import { EU_COUNTRIES, countryForVat, isVatId, otherMemberState } from './vat-id';
import type { VatCalendar } from './vat-correction';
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
    number?: string | null;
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
  // An id of only spaces, dots or dashes is none.
  if (defs.some((d) => d.requiresCustomerVatId) && !normalizeVatId(buyer.vatId)) {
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
  // A credit note keeps the code of its invoice (B233), also when the customer is somewhere else by now.
  if (input.kind === 'invoice' && defs.some((d) => d.baseRubric === '3b')) {
    if (!inOtherMemberState(buyer)) add('buyer_country', 'Diensten met btw verlegd naar de EU vereisen een klant in een ander EU-land.');
  }
  // A code from before the rule in vat-validation.ts. Without VAT returns the code itself is refused above.
  for (const d of input.vatPeriod === 'none' ? [] : defs) {
    if (!isReverseChargedSale(d) || isReverseCharged(d.invoiceNote)) continue;
    add('vat_note', `Bij btw-code ${d.code} is de btw verlegd, maar de tekst van die code zegt dat niet. De wet vraagt de woorden "btw verlegd" op de factuur. Zet ze in de tekst van de btw-code${input.kind === 'invoice' ? ', of gebruik een btw-code die ze heeft' : ''}.`);
  }
  const wrongVatId = customerVatIdError(input, defs);
  if (wrongVatId && !errors.some((e) => e.code === 'buyer_vat_id' || e.code === 'buyer_country')) add('buyer_vat_id', wrongVatId);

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
        // The total alone would let VAT be credited that was never invoiced (B77), or leave the rubric of the invoice as
        // it was and make another one negative (B233). A code that reports nothing stays possible.
        const base = (rows: readonly Pick<CreditedVat, 'vatCode' | 'baseCents'>[], code: string) => rows.filter((r) => r.vatCode === code).reduce((a, r) => a + r.baseCents, 0);
        for (const t of c.invoiced ? totals.perCode : []) {
          if (!belongsInVatReturn(input.codes.get(t.vatCode)!)) continue;
          if (t.baseCents + base(c.creditedBefore ?? [], t.vatCode) > base(c.invoiced!, t.vatCode)) {
            const invoice = c.number ? `factuur ${c.number}` : 'de factuur';
            const invoicedCodes = [...new Set(c.invoiced!.map((r) => r.vatCode))];
            add(
              'credited',
              invoicedCodes.includes(t.vatCode)
                ? `Met btw-code ${t.vatCode} wordt meer gecrediteerd dan er met die code op ${invoice} staat. Crediteer elk bedrag met de btw-code die het op de factuur heeft.`
                : `Op ${invoice} staat geen btw-code ${t.vatCode}. Crediteer met dezelfde btw-code als de factuur: ${invoicedCodes.join(', ')}. Had de factuur zelf de verkeerde btw-code, crediteer hem dan helemaal met dezelfde code en maak een nieuwe factuur.`,
            );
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

const inOtherMemberState = (buyer: Pick<PartyForInvoice, 'countryCode'>) => {
  const country = countryForVat(buyer.countryCode);
  return country !== 'NL' && EU_COUNTRIES.has(country ?? '');
};

/**
 * The VAT id decides where reverse charge is reported (B234): with a Dutch id in 1e, with one of another member state in
 * 3b and the ICP return. A credit note keeps the code of its invoice, also a wrong one (B233).
 */
function customerVatIdError({ kind, vatPeriod, buyer }: FinalizationInput, defs: readonly VatCodeDef[]): string | null {
  if (kind !== 'invoice' || vatPeriod === 'none') return null;
  const id = normalizeVatId(buyer.vatId);
  // Without the customer's VAT id on the invoice, 1e is an ordinary 0% sale.
  if (id && defs.some((d) => d.baseRubric === '1e' && d.requiresCustomerVatId)) {
    if (!id.startsWith('NL')) {
      const euCode = inOtherMemberState(buyer) ? ' Gebruik voor een dienst aan een ondernemer in een ander EU-land de btw-code voor diensten binnen de EU (rubriek 3b).' : '';
      return `Btw verlegd binnen Nederland kan alleen als het btw-id van de klant met NL begint. Bij deze klant staat ${id}.${euCode}`;
    }
    if (!isVatId(id)) return `Btw verlegd binnen Nederland vraagt een geldig Nederlands btw-id van de klant, in de vorm NL123456789B01. Bij deze klant staat ${id}. Pas het aan bij het contact.`;
  }
  if (defs.some((d) => d.baseRubric === '3b') && !otherMemberState(id)) {
    const needed = 'Voor diensten binnen de EU vraagt de ICP-opgave het btw-id van de klant in een ander EU-land.';
    if (!id) return `${needed} Vul het in bij het contact.`;
    return `${needed} ${id} is dat niet.${id.startsWith('GR') ? ' Een Grieks btw-id begint met EL.' : ''} Pas het aan bij het contact.`;
  }
  return null;
}

/**
 * What the user has to check before an invoice for the ICP return is final: the VAT id is of another member state than
 * the customer is in (B234). That can be right, because a business can use the VAT id of another country.
 */
export function icpVatIdNotice(input: Pick<VatDateInput, 'kind' | 'codes' | 'lines' | 'vatPeriod'> & { buyer: Pick<PartyForInvoice, 'countryCode' | 'vatId'> }): string | null {
  const { kind, vatPeriod, buyer } = input;
  if (kind !== 'invoice' || vatPeriod === 'none' || !inOtherMemberState(buyer) || !input.lines.some((l) => input.codes.get(l.vatCode)?.baseRubric === '3b')) return null;
  const country = otherMemberState(buyer.vatId);
  if (!country || country === countryForVat(buyer.countryCode)) return null;
  const id = normalizeVatId(buyer.vatId)!;
  const customerCountry = new Intl.DisplayNames(['nl'], { type: 'region' }).of(buyer.countryCode!);
  return `Het btw-id van de klant begint met ${id.slice(0, 2)}, maar de klant zit in ${customerCountry}. In de ICP-opgave komt het btw-id ${id}. Controleer of dat klopt.`;
}

type VatDateInput = Pick<FinalizationInput, 'kind' | 'invoiceDate' | 'deliveryDate' | 'codes' | 'vatPeriod'> & { lines: readonly Pick<InvoiceLineInput, 'vatCode'>[] };

/**
 * The VAT date of an invoice that is issued in time. Codes on delivery date (EU services, B6/O6) use the
 * delivery date, others the invoice date (B10). A credit note always uses its own date (O4).
 */
export function invoiceVatDate(input: VatDateInput): string {
  if (input.kind === 'credit_note') return input.invoiceDate;
  const bases = new Set(input.lines.map((l) => input.codes.get(l.vatCode)?.periodBasis ?? 'invoice_date'));
  const onDelivery = bases.has('delivery_date');
  const delivery = input.deliveryDate ?? input.invoiceDate;
  if (onDelivery && bases.has('invoice_date') && delivery !== input.invoiceDate) {
    throw new Error('EU-diensten en andere btw-codes met een afwijkende leverdatum kunnen niet op een factuur; maak twee facturen.');
  }
  return onDelivery ? delivery : input.invoiceDate;
}

// ===== Issued too late (B232) =====

/** An invoice that is issued so late that its VAT belongs in an earlier quarter than that of the invoice date. */
export interface LateInvoice {
  deliveryDate: string;
  /** The last day on which the invoice could have been issued in time. */
  latestInvoiceDate: string;
  invoiceDate: string;
  /** The quarter of `latestInvoiceDate`. */
  belongsIn: { year: number; quarter: number };
  /** Why that quarter takes no VAT any more; null when it still does. Then the invoice is a correction on it, or else the VAT stays in the quarter of the invoice date. */
  closedReason: string | null;
}

export interface InvoiceVatTiming {
  /** The VAT date of the journal entry. The date of the entry itself is always the invoice date. */
  vatDate: string;
  late: LateInvoice | null;
  /**
   * The quarter with a return closed in the app that the invoice is a correction on (B250): where the VAT belongs, or that
   * of the invoice date when the quarter where it belongs takes no correction.
   */
  corrects: { year: number; quarter: number } | null;
}

/** The 15th of the month after the supply (Wet OB 1968 art. 34g). */
export function latestInvoiceDate(deliveryDate: string): string {
  return `${addDays(`${deliveryDate.slice(0, 7)}-01`, 31).slice(0, 7)}-15`;
}

/**
 * The VAT date of the journal entry (B10, B232). The VAT of an invoice that is issued too late is due on the last
 * day it could have been issued (Wet OB 1968 art. 13 lid 1 onder a), so in the quarter of that day. When the return of
 * the quarter where the VAT belongs is closed in the app, the invoice is a correction on it (B250). When that quarter takes
 * no VAT any more and no correction either, the VAT stays on the ordinary date, and the same goes for the return of that
 * quarter. A credit note never is a correction. A Belgian invoice keeps the ordinary date
 * (docs/beslissingen-belgie.md BE116, OE74).
 */
const hasBelgianGrid = (d: VatCodeDef) => [d.baseRubric, d.vatRubric].some((r) => r !== null && !isDutchRubric(r));

export function invoiceVatTiming(input: VatDateInput, { closedOn, correctionOn }: VatCalendar): InvoiceVatTiming {
  const { kind, invoiceDate } = input;
  const ordinary = invoiceVatDate(input);
  const defs = input.lines.flatMap((l) => input.codes.get(l.vatCode) ?? []);
  if (kind === 'credit_note' || input.vatPeriod === 'none' || !defs.some(belongsInVatReturn) || defs.some(hasBelgianGrid)) return { vatDate: ordinary, late: null, corrects: null };
  const late = lateFor(input, defs, closedOn);
  const due = late?.latestInvoiceDate ?? ordinary;
  for (const date of [due, ordinary]) {
    if (closedOn(date) === null) return { vatDate: date, late, corrects: null };
    const correction = correctionOn(date, invoiceDate);
    if (correction !== null) return { vatDate: correction, late, corrects: quarterOf(date) };
  }
  return { vatDate: ordinary, late, corrects: null };
}

function lateFor({ invoiceDate, deliveryDate }: VatDateInput, defs: readonly VatCodeDef[], closedOn: VatCalendar['closedOn']): LateInvoice | null {
  if (!deliveryDate || defs.some((d) => d.periodBasis === 'delivery_date')) return null;
  const latest = latestInvoiceDate(deliveryDate);
  if (invoiceDate <= latest) return null;
  const belongsIn = quarterOf(latest);
  if (quarterName(belongsIn) === quarterName(quarterOf(invoiceDate))) return null;
  return { deliveryDate, latestInvoiceDate: latest, invoiceDate, belongsIn, closedReason: closedOn(latest) };
}

export const quarterName = ({ year, quarter }: { year: number; quarter: number }) => `het ${['eerste', 'tweede', 'derde', 'vierde'][quarter - 1]} kwartaal van ${year}`;

/**
 * What the user has to know about where the VAT of an invoice goes: what making it final will do, or what it did. Null
 * when it simply goes with the invoice.
 */
export function vatTimingText({ late, corrects }: Pick<InvoiceVatTiming, 'late' | 'corrects'>, status: 'draft' | 'final'): string | null {
  const start = late && `Deze factuur is te laat: bij een levering op ${formatDateNl(late.deliveryDate)} moest hij uiterlijk op ${formatDateNl(late.latestInvoiceDate)} zijn verstuurd.`;
  const joins = 'Of die mee kan in de volgende aangifte of dat er een suppletie nodig is, blijkt bij het afsluiten van het kwartaal.';
  if (corrects && late && quarterName(corrects) !== quarterName(late.belongsIn)) {
    const belongs = quarterName(late.belongsIn);
    const counts = quarterName(corrects);
    return status === 'draft'
      ? `${start} De btw hoorde in ${belongs}, maar ${late.closedReason}. Daarom telt de btw in ${counts}. ${correctionLimit(belongs)} De aangifte over ${counts} is al afgesloten, dus definitief maken boekt een correctie op die aangifte. ${joins}`
      : `${start} De btw hoorde in ${belongs}, maar telt in ${counts}. ${correctionLimit(belongs)} De aangifte over ${counts} was al afgesloten, dus de factuur is een correctie op die aangifte.`;
  }
  if (corrects) {
    const belongs = `${start ? `${start} De btw` : 'De btw van deze factuur'} hoort in ${quarterName(corrects)}`;
    return status === 'draft'
      ? `${belongs}, en die aangifte is al afgesloten. Definitief maken boekt daarom een correctie op die aangifte. ${joins}`
      : `${belongs}, maar die aangifte was al afgesloten. De factuur is een correctie op die aangifte.`;
  }
  if (!late) return null;
  const belongs = quarterName(late.belongsIn);
  const invoiced = quarterName(quarterOf(late.invoiceDate));
  if (late.closedReason === null) return `${start} De btw ${status === 'draft' ? 'komt' : 'staat'} daarom in ${belongs}, niet in ${invoiced}.`;
  const stays = status === 'draft' ? `maar ${late.closedReason}. Daarom komt de btw in ${invoiced}.` : `maar staat in ${invoiced}.`;
  return `${start} De btw hoorde in ${belongs}, ${stays} ${correctionLimit(belongs)}`;
}

/** What is allowed when VAT is not in the return where it belongs. `quarter`: how the text names that quarter. */
export const correctionLimit = (quarter: string) =>
  `Dat mag als de correctie over ${quarter} in totaal hooguit EUR 1.000 is. Is het meer, dan is een suppletie bij de Belastingdienst nodig. Daelder maakt die alleen over een kwartaal waarvan de aangifte in Daelder is afgesloten.`;

// ===== Drafts to make final before a quarter is closed (B240) =====

type DraftVatInput = Omit<VatDateInput, 'codes' | 'vatPeriod'>;

export interface DraftVatInQuarter {
  /** The VAT date the draft gets when it is made final now. The delivery date for a code that follows it (B6). */
  vatDate: string;
  /** The last day on which the invoice could have been issued in time. */
  latestInvoiceDate: string;
}

/**
 * The drafts dated after the quarter whose VAT goes in it when they are made final now, so before it is closed. The
 * VAT date is that of finalizing (`invoiceVatTiming` with the same calendar), so this never names another quarter.
 * A quarter that takes no VAT any more has none: making the draft final no longer puts the VAT there. Nor does a draft
 * count that becomes a correction on an earlier quarter.
 */
export function draftsWithVatInQuarter<T extends DraftVatInput>(
  quarter: { year: number; quarter: number },
  drafts: readonly T[],
  { calendar, ...administration }: Pick<VatDateInput, 'codes' | 'vatPeriod'> & { calendar: VatCalendar },
): (T & DraftVatInQuarter)[] {
  return drafts.flatMap((draft) => {
    if (draft.kind === 'credit_note' || !draft.deliveryDate) return [];
    let timing: InvoiceVatTiming;
    try {
      timing = invoiceVatTiming({ ...draft, ...administration }, calendar);
    } catch {
      // VAT codes that cannot be on one invoice: making it final refuses that.
      return [];
    }
    const { vatDate, corrects } = timing;
    const { year, quarter: q } = quarterOf(vatDate);
    if (corrects || year !== quarter.year || q !== quarter.quarter || calendar.closedOn(vatDate) !== null) return [];
    if (draft.invoiceDate <= quarterPeriod(year, q).to) return [];
    return [{ ...draft, vatDate, latestInvoiceDate: latestInvoiceDate(draft.deliveryDate) }];
  });
}

/** What to do about these drafts, and what happens otherwise (B250). Null when there are none. */
export function lateDraftsAdvice(drafts: readonly unknown[]): string | null {
  if (drafts.length === 0) return null;
  const one = drafts.length === 1;
  return (
    `Maak ${one ? 'dit concept' : 'deze concepten'} definitief voordat je dit kwartaal afsluit. ` +
    `Daarna kan het ook nog, maar dan ${one ? 'wordt de factuur een correctie' : 'worden de facturen correcties'} op dit kwartaal. Is dat samen meer dan EUR 1.000 aan btw, dan is een suppletie nodig.`
  );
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
