import { z } from 'zod';
import { vatIdCountry } from './belgium/identifiers';
import type { UblLine } from './belgium/ubl';
import { type BookkeepingCountry } from './countries';
import { type Cents, assertCents, divRoundHalfAwayFromZero, formatEuro, sumCents } from './money';
import { type PurchaseLine, StatedVatError, statedVatPerCode } from './postings';
import { isIsoDate } from './sales-invoice';
import { type VatCodeDef, documentVatTotals, vatOnBase } from './vat';
import { EU_COUNTRIES, countryForVat } from './vat-id';
import { type VatPeriod } from './vat-period';

/**
 * Purchase documents (receipts and purchase invoices): the schema of the AI extraction, the
 * proposal it leads to, totals, warnings and the remembered category per supplier. An extraction
 * is only ever a proposal; booking is a separate, confirmed step.
 */

// ===== Decimal text from the API =====

const DECIMAL = /^-?\d+(\.\d{1,2})?$/;

/** "1249.95" -> 124995. The API writes amounts as decimal text with a dot; never a float. */
export function decimalToCents(text: string): Cents {
  if (!DECIMAL.test(text)) throw new Error(`Not a decimal amount: ${JSON.stringify(text)}`);
  const negative = text.startsWith('-');
  const [int = '0', frac = ''] = text.replace('-', '').split('.');
  const cents = BigInt(int) * 100n + BigInt(frac.padEnd(2, '0'));
  const n = Number(negative ? -cents : cents);
  assertCents(n);
  return n === 0 ? 0 : n;
}

/** "21" or "21.00" -> 2100 basis points. */
export function percentToBps(text: string): number {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) throw new Error(`Not a percentage: ${JSON.stringify(text)}`);
  return decimalToCents(text);
}

// ===== The extraction schema (what the API must answer) =====

export const EXTRACTION_PROMPT_VERSION = 'purchase-2026-11-11';

const amount = z.string().regex(DECIMAL).describe('Bedrag als decimale tekst met een punt, bijvoorbeeld "1249.95" of "-5.25".');
const isoDate = z.iso.date().describe('Datum als jjjj-mm-dd.');

/**
 * Strict: every field is required (null when not on the document) and no extra fields are allowed.
 * An answer that does not match is a failed extraction, never a partial proposal.
 */
export const extractionAnswerSchema = z
  .object({
    document_type: z.enum(['receipt', 'invoice', 'credit_note', 'other']).describe('receipt: kassabon of pinbon; invoice: factuur; credit_note: creditfactuur.'),
    supplier: z
      .object({
        name: z.string().nullable().describe('Naam van de leverancier (verkoper), niet van de klant.'),
        vat_id: z.string().nullable().describe('Btw-id van de leverancier, zonder spaties.'),
        kvk_number: z.string().nullable().describe('KVK-nummer van de leverancier (alleen Nederlandse bedrijven).'),
        country_code: z.string().regex(/^[A-Z]{2}$/).nullable().describe('Land van de leverancier als ISO 3166-1 alpha-2.'),
        iban: z.string().nullable().describe('IBAN van de leverancier, zonder spaties.'),
      })
      .strict(),
    invoice_number: z.string().nullable(),
    invoice_date: isoDate.nullable().describe('Factuurdatum of datum van de bon.'),
    delivery_date: isoDate.nullable().describe('Leverdatum of datum van de dienst, alleen als die apart op het stuk staat. Bij een periode de laatste dag ervan; ligt die na de factuurdatum, dan null.'),
    due_date: isoDate.nullable(),
    currency: z.string().regex(/^[A-Z]{3}$/).describe('Valuta als ISO 4217, bijvoorbeeld EUR of USD.'),
    total_amount: amount.describe('Totaal inclusief btw zoals op het stuk, voor verrekening van vooruitbetalingen.'),
    amount_due: amount.nullable().describe('Te betalen bedrag als dat afwijkt van het totaal (bijvoorbeeld door een verrekende vooruitbetaling); anders null.'),
    vat_lines: z
      .array(
        z
          .object({
            rate_percent: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).describe('Btw-percentage, bijvoorbeeld "21" of "9".'),
            base_amount: amount.describe('Bedrag exclusief btw voor dit tarief.'),
            vat_amount: amount.describe('Btw-bedrag voor dit tarief zoals op het stuk.'),
          })
          .strict(),
      )
      .describe('Een regel per btw-tarief zoals op het stuk. Leeg als er geen btw op staat.'),
    vat_treatment: z
      .enum(['charged', 'reverse_charge', 'intra_community', 'none', 'foreign_vat'])
      .describe(
        'charged: Nederlandse btw berekend; reverse_charge: btw verlegd; intra_community: intracommunautaire levering of dienst met 0%; none: geen btw op het stuk; foreign_vat: btw van een ander land dan Nederland.',
      ),
    supply_type: z.enum(['goods', 'services', 'mixed', 'unknown']),
    customer_details_on_document: z.boolean().describe('Staan naam en adres van de klant (de koper) op het stuk?'),
    description: z.string().describe('Korte omschrijving in het Nederlands van wat er is gekocht, hooguit 80 tekens.'),
  })
  .strict();
export type ExtractionAnswer = z.infer<typeof extractionAnswerSchema>;

/** The same schema for a Belgian administration: an enterprise number instead of a KVK number, and Belgian VAT. */
export const belgianExtractionAnswerSchema = extractionAnswerSchema
  .extend({
    supplier: extractionAnswerSchema.shape.supplier
      .omit({ kvk_number: true })
      .extend({
        vat_id: z.string().nullable().describe('Btw-nummer van de leverancier, zonder spaties.'),
        enterprise_number: z.string().nullable().describe('Ondernemingsnummer van de leverancier (alleen Belgische bedrijven), tien cijfers.'),
      })
      .strict(),
    vat_treatment: extractionAnswerSchema.shape.vat_treatment.describe(
      'charged: Belgische btw berekend; reverse_charge: btw verlegd; intra_community: intracommunautaire levering of dienst met 0%; none: geen btw op het stuk; foreign_vat: btw van een ander land dan België.',
    ),
  })
  .strict();
export type BelgianExtractionAnswer = z.infer<typeof belgianExtractionAnswerSchema>;
export const BELGIAN_EXTRACTION_PROMPT_VERSION = 'purchase-be-2026-12-24';

/**
 * What the app itself reads from an e-invoice or from the text in a pdf (ubl.ts, purchase-text.ts). The same
 * fields, but it may leave the total and the customer open: it never guesses, and the user fills in the rest.
 */
export const readingSchema = extractionAnswerSchema.extend({
  total_amount: amount.nullable(),
  customer_details_on_document: z.boolean().nullable(),
});
export type Reading = z.infer<typeof readingSchema>;

export type VatTreatment = ExtractionAnswer['vat_treatment'];

export interface ParsedExtraction {
  documentType: ExtractionAnswer['document_type'];
  /** The enterprise number is only there for a Belgian administration. */
  supplier: { name: string | null; vatId: string | null; kvkNumber: string | null; enterpriseNumber?: string | null; countryCode: string | null; iban: string | null };
  invoiceNumber: string | null;
  invoiceDate: string | null;
  deliveryDate: string | null;
  dueDate: string | null;
  currency: string;
  /** null when the app could not read it with certainty. */
  totalCents: Cents | null;
  amountDueCents: Cents | null;
  vatLines: { rateBps: number; baseCents: Cents; vatCents: Cents }[];
  vatTreatment: VatTreatment;
  supplyType: ExtractionAnswer['supply_type'];
  /** null when unknown. */
  customerDetailsOnDocument: boolean | null;
  description: string;
  /** Only for an electronic invoice (BE29): the VAT per category, and the name of the buyer when that is someone else. */
  ubl?: { lines: UblLine[]; roundingCents: Cents; otherBuyer: string | null };
  /** Only for a document read without AI (BE47): what was not found, in words. */
  local?: { message: string | null };
}

export type ExtractionParseResult = { ok: true; value: ParsedExtraction } | { ok: false; error: string };

/** Validates an API answer with the strict schema and converts amounts to cents. */
export function parseExtraction(raw: unknown, country: BookkeepingCountry = 'NL'): ExtractionParseResult {
  return parseWith(country === 'BE' ? belgianExtractionAnswerSchema : extractionAnswerSchema, raw);
}

/** Validates what the app itself read, or any stored result: every API answer is also a valid reading. */
export function parseReading(raw: unknown): ExtractionParseResult {
  return parseWith(readingSchema, raw);
}

function parseWith(schema: z.ZodType<Reading | BelgianExtractionAnswer>, raw: unknown): ExtractionParseResult {
  const r = schema.safeParse(raw);
  if (!r.success) {
    return { ok: false, error: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') };
  }
  const a = r.data;
  const blank = (s: string | null) => (s === null || s.trim() === '' ? null : s.trim());
  return {
    ok: true,
    value: {
      documentType: a.document_type,
      supplier: {
        name: blank(a.supplier.name),
        vatId: blank(a.supplier.vat_id),
        kvkNumber: 'kvk_number' in a.supplier ? blank(a.supplier.kvk_number) : null,
        ...('enterprise_number' in a.supplier ? { enterpriseNumber: blank(a.supplier.enterprise_number) } : {}),
        countryCode: a.supplier.country_code,
        iban: blank(a.supplier.iban),
      },
      invoiceNumber: blank(a.invoice_number),
      invoiceDate: a.invoice_date,
      deliveryDate: a.delivery_date,
      dueDate: a.due_date,
      currency: a.currency,
      totalCents: a.total_amount === null ? null : decimalToCents(a.total_amount),
      amountDueCents: a.amount_due === null ? null : decimalToCents(a.amount_due),
      vatLines: a.vat_lines.map((l) => ({ rateBps: percentToBps(l.rate_percent), baseCents: decimalToCents(l.base_amount), vatCents: decimalToCents(l.vat_amount) })),
      vatTreatment: a.vat_treatment,
      supplyType: a.supply_type,
      customerDetailsOnDocument: a.customer_details_on_document,
      description: a.description.trim().slice(0, 500),
    },
  };
}

/** The proposal basis when there is no (successful) extraction. */
export function emptyExtraction(): ParsedExtraction {
  return {
    documentType: 'invoice',
    supplier: { name: null, vatId: null, kvkNumber: null, countryCode: null, iban: null },
    invoiceNumber: null,
    invoiceDate: null,
    deliveryDate: null,
    dueDate: null,
    currency: 'EUR',
    totalCents: null,
    amountDueCents: null,
    vatLines: [],
    vatTreatment: 'charged',
    supplyType: 'unknown',
    customerDetailsOnDocument: null,
    description: '',
  };
}

// ===== Proposal =====

export type PurchaseLineDraft = PurchaseLine;

export interface PurchaseWarning {
  code: 'incomplete_reading' | 'simplified_invoice_over_limit' | 'no_customer_details' | 'totals_mismatch' | 'check_vat_category' | 'other_buyer'
  | 'replaces_filed_document' | 'separate_vat_return' | 'prepayment_settled' | 'foreign_vat' | 'foreign_currency' | 'unknown_rate' | 'vat_not_found' | 'import_of_goods' | 'duplicate_invoice_number' | 'duplicate_date_amount' | 'payment_booked_directly';
  message: string;
  /** The other document a duplicate warning is about. */
  purchaseDocumentId?: string;
  /** The bank transaction that already booked these costs. */
  bankTransactionId?: string;
}

/** B18: a simplified invoice (receipt) is valid up to EUR 100 incl. VAT. Warns, never blocks. */
export const SIMPLIFIED_INVOICE_LIMIT_CENTS = 10000;

/** Belgium has no such limit: the VAT on a receipt without the customer's details cannot be deducted (BE13). */
export function purchaseWarnings(input: { totalCents: Cents; customerDetailsOnDocument: boolean | null }, country: BookkeepingCountry = 'NL'): PurchaseWarning[] {
  if (country === 'BE') {
    if (input.customerDetailsOnDocument !== false || input.totalCents === 0) return [];
    return [
      {
        code: 'no_customer_details',
        message: 'Je gegevens staan niet op het stuk. Een kasticket volstaat niet om btw af te trekken: vraag een factuur op naam met je btw-nummer.',
      },
    ];
  }
  if (input.customerDetailsOnDocument === false && Math.abs(input.totalCents) > SIMPLIFIED_INVOICE_LIMIT_CENTS) {
    return [
      {
        code: 'simplified_invoice_over_limit',
        message: `Boven ${formatEuro(SIMPLIFIED_INVOICE_LIMIT_CENTS)} moet een factuur je naam en adres bevatten; een kassabon is dan niet genoeg voor de btw-aftrek. Vraag zo nodig een factuur op naam.`,
      },
    ];
  }
  return [];
}

/** What a purchase from abroad or with reverse-charged VAT may ask of someone who files no VAT returns (B83, B109). */
const SEPARATE_RETURN_TEXT = {
  eu:
    'Deze inkoop komt uit een ander EU-land. Ook zonder gewone btw-aangifte kan een losse btw-aangifte nodig zijn. Voor goederen is dat zo als je er dit jaar of vorig jaar ' +
    'voor meer dan EUR 10.000 (zonder btw) van kocht in andere EU-landen samen: vanaf de inkoop waarmee je over die grens gaat tot het einde van het volgende jaar. Voor accijnsgoederen en nieuwe vervoermiddelen moet het altijd. ' +
    'Voor diensten geldt geen grens: een ondernemer geeft de btw die naar hem is verlegd altijd aan, een andere rechtspersoon als die een btw-id heeft, of als de dienst over een gebouw of grond in Nederland gaat. Heb je geen btw-id en staat er al Nederlandse btw op de factuur van een digitale dienst, dan geeft de leverancier die aan en hoef jij niets te doen.',
  outside_eu:
    'Deze leverancier zit buiten de EU. Neem je een dienst af, dan is de btw meestal naar jou verlegd. Ook zonder gewone btw-aangifte kan daarvoor een losse btw-aangifte nodig zijn: een ondernemer geeft die btw altijd aan. Een andere rechtspersoon, zoals een stichting of vereniging, doet dat als die een btw-id heeft, en ook zonder btw-id bij bijvoorbeeld digitale diensten, advies, reclame en werk aan een gebouw in Nederland.',
  domestic: 'Op dit stuk is de btw naar jou verlegd. Ook zonder gewone btw-aangifte moet een ondernemer die btw aangeven, met een losse btw-aangifte. Klopt het niet dat de btw is verlegd, vraag de leverancier dan om een factuur met btw.',
  unknown:
    'Op dit stuk is de btw naar jou verlegd. Vul het land van de leverancier in: daar hangt van af welke regels gelden. Ook zonder gewone btw-aangifte moet een ondernemer verlegde btw aangeven, met een losse btw-aangifte. ' +
    'Voor goederen uit andere EU-landen is dat zo boven EUR 10.000 per jaar.',
} as const;
const SEPARATE_RETURN_END = ' Daelder maakt deze aangifte niet: vraag haar aan bij je belastingkantoor. De btw die je zo betaalt is niet aftrekbaar en hoort bij de kosten.';

/**
 * The warning for a purchase in an administration without VAT returns (B83): from another EU country, with
 * reverse-charged VAT, or a service from outside the EU. `countries` are those of the contact and of the supplier
 * as read from the document: one of them abroad is enough, because a new contact starts as Dutch.
 */
export function separateReturnWarning(input: { countries: readonly (string | null | undefined)[]; vatTreatment: VatTreatment | null; supplyType: ExtractionAnswer['supply_type'] }): PurchaseWarning | null {
  const known = input.countries.map(countryForVat).filter((c) => c !== null);
  const reverse = input.vatTreatment === 'reverse_charge';
  const warning = (kind: keyof typeof SEPARATE_RETURN_TEXT): PurchaseWarning => ({ code: 'separate_vat_return', message: SEPARATE_RETURN_TEXT[kind] + SEPARATE_RETURN_END });
  if (input.vatTreatment === 'intra_community' || known.some((c) => c !== 'NL' && EU_COUNTRIES.has(c))) return warning('eu');
  if (reverse && known.length === 0) return warning('unknown');
  if (known.some((c) => !EU_COUNTRIES.has(c)) && (reverse || input.supplyType !== 'goods')) return warning('outside_eu');
  return reverse ? warning('domestic') : null;
}

/** The code with this mechanism, direction purchase and (for charged) rate, preferring the standard code. */
function findCode(codes: ReadonlyMap<string, VatCodeDef>, preferred: string, match: (c: VatCodeDef) => boolean): string | null {
  const p = codes.get(preferred);
  if (p && p.direction === 'purchase' && match(p)) return p.code;
  for (const c of codes.values()) if (c.direction === 'purchase' && match(c)) return c.code;
  return null;
}

function reverseChargeCode(e: ParsedExtraction, codes: ReadonlyMap<string, VatCodeDef>): { code: string | null; warning?: PurchaseWarning } {
  const country = countryForVat(e.supplier.countryCode);
  const rc = (c: VatCodeDef) => c.mechanism === 'reverse_charge';
  if (country === 'NL') return { code: findCode(codes, 'IVERL', (c) => rc(c) && c.baseRubric === '2a') };
  if (country && !EU_COUNTRIES.has(country)) {
    if (e.supplyType === 'goods') {
      return { code: null, warning: { code: 'import_of_goods', message: 'Invoer van goederen van buiten de EU wordt niet ondersteund; controleer de btw-behandeling (de invoerbtw staat op het aangiftebiljet van de vervoerder).' } };
    }
    return { code: findCode(codes, 'IBEUD', (c) => rc(c) && c.baseRubric === '4a') };
  }
  return e.supplyType === 'goods' ? { code: findCode(codes, 'IEUG', (c) => rc(c) && c.baseRubric === '4b') } : { code: findCode(codes, 'IEUD', (c) => rc(c) && c.baseRubric === '4b') };
}

/** The same for a Belgian administration: grids 86, 87 and 88 (BE2, BE3). */
function belgianReverseChargeCode(e: ParsedExtraction, codes: ReadonlyMap<string, VatCodeDef>): { code: string | null; warning?: PurchaseWarning } {
  const country = e.supplier.countryCode ?? (e.supplier.vatId ? vatIdCountry(e.supplier.vatId.toUpperCase()) : null);
  const rc = (c: VatCodeDef) => c.mechanism === 'reverse_charge';
  if (country === 'BE') return { code: findCode(codes, 'IVERL', (c) => rc(c) && c.baseRubric === '87' && c.vatRubric === '56') };
  if (country && !EU_COUNTRIES.has(country)) {
    if (e.supplyType === 'goods') {
      return { code: null, warning: { code: 'import_of_goods', message: 'Invoer van goederen van buiten de EU: de btw staat op het invoerdocument van de vervoerder. Heb je een vergunning voor verlegging (ET 14.000), kies dan zelf de code IINV.' } };
    }
    return { code: findCode(codes, 'IBEUD', (c) => rc(c) && c.baseRubric === '87' && c.vatRubric === '56') };
  }
  return e.supplyType === 'goods' ? { code: findCode(codes, 'IEUG', (c) => rc(c) && c.baseRubric === '86') } : { code: findCode(codes, 'IEUD', (c) => rc(c) && c.baseRubric === '88') };
}

/**
 * The proposed lines for an extraction: one line per VAT rate, VAT code from the treatment and the
 * supplier's country, account from the remembered category or the fallback. Amounts are in the
 * document currency; a credit note gets negative lines. Without VAT returns (`vatPeriod` none) it is one line
 * with the total including VAT, whatever the document says about VAT. Without a known total it is one line to
 * fill in by hand.
 */
export function proposePurchase(input: {
  extraction: ParsedExtraction;
  /**
   * The supplier's remembered account and VAT code, and the default VAT code of that account (an
   * account like "Eten en drinken" has a code without deduction).
   */
  remembered: { accountId: string; vatCode: string | null; accountVatCode?: string | null } | null;
  codes: ReadonlyMap<string, VatCodeDef>;
  accounts: { fallbackExpense: string; prepayment: string };
  /** The country whose VAT rules apply; the Netherlands when absent. */
  country?: BookkeepingCountry;
  vatPeriod?: VatPeriod;
}): { currency: string; lines: PurchaseLineDraft[]; warnings: PurchaseWarning[] } {
  const { extraction, codes } = input;
  const e = { ...extraction, totalCents: extraction.totalCents ?? 0 };
  const warnings: PurchaseWarning[] = [];
  const sign = e.documentType === 'credit_note' ? -1 : 1;
  const signed = (c: Cents) => (e.documentType === 'credit_note' ? -Math.abs(c) : c);
  const accountId = input.remembered?.accountId ?? input.accounts.fallbackExpense;
  const description = e.description;
  const noVat = findCode(codes, 'IGEEN', (c) => c.mechanism === 'none' && c.baseRubric === null && c.deductionRubric === null);
  if (!noVat) throw new Error('No purchase VAT code without deduction');
  const gross = (base: Cents, vat: Cents): PurchaseLineDraft => ({ description, accountId, vatCode: noVat, amountCents: signed(base + vat) });

  const country = input.country ?? 'NL';
  const adjective = country === 'BE' ? 'Belgisch' : 'Nederlands';
  const charged = (c: VatCodeDef) => c.mechanism === 'charged' && (c.deductibleBps ?? 10000) === 10000;

  let lines: PurchaseLineDraft[] = [];
  if (e.local?.message) warnings.push({ code: 'incomplete_reading', message: e.local.message });
  const vatBase = e.vatLines.length ? sumCents(e.vatLines.map((l) => l.baseCents)) : e.totalCents;

  const withoutReturns = input.vatPeriod === 'none';
  if (withoutReturns) {
    lines = [gross(e.totalCents, 0)];
    const w = separateReturnWarning({ countries: [e.supplier.countryCode], vatTreatment: e.vatTreatment, supplyType: e.supplyType });
    if (w) warnings.push(w);
  } else if (e.ubl) {
    for (const l of e.ubl.lines) {
      if (l.note) warnings.push({ code: 'check_vat_category', message: l.note });
      const standard = l.code ? codes.get(l.code) : undefined;
      let code: string | null = null;
      if (l.kind === 'charged') {
        code = findCode(codes, `I${l.rateBps / 100}`, (c) => charged(c) && c.rateBps === l.rateBps);
        if (!code) warnings.push({ code: 'unknown_rate', message: `Het tarief ${l.rateBps / 100}% is geen ${adjective} btw-tarief; het bedrag is zonder aftrek voorgesteld.` });
      } else if (standard?.direction === 'purchase' && l.kind !== 'gross') code = standard.code;
      if (!code) lines.push(gross(l.baseCents, l.vatCents));
      else lines.push({ description, accountId, vatCode: code, amountCents: signed(l.baseCents), ...(l.kind === 'charged' ? { vatCents: signed(l.vatCents) } : {}) });
    }
    if (e.ubl.roundingCents !== 0) lines.push({ description: 'Afronding', accountId, vatCode: noVat, amountCents: sign * e.ubl.roundingCents });
    if (e.ubl.otherBuyer) warnings.push({ code: 'other_buyer', message: `Deze e-factuur staat op naam van ${e.ubl.otherBuyer}, met een ander ondernemingsnummer dan het jouwe. Controleer of ze in deze administratie hoort.` });
  } else switch (e.vatTreatment) {
    case 'charged': {
      if (e.vatLines.length === 0) {
        if (e.totalCents === 0) {
          lines = [{ description, accountId, vatCode: findCode(codes, 'I21', charged) ?? noVat, amountCents: 0 }];
        } else {
          lines = [gross(e.totalCents, 0)];
          warnings.push({ code: 'vat_not_found', message: `Er is geen ${adjective}e btw gevonden op het stuk; het bedrag is zonder aftrek voorgesteld. Vul de btw in als die er wel op staat.` });
        }
        break;
      }
      for (const l of e.vatLines) {
        const code: string | null = l.rateBps === 0 ? noVat : findCode(codes, `I${l.rateBps / 100}`, (c) => charged(c) && c.rateBps === l.rateBps);
        if (!code) {
          warnings.push({ code: 'unknown_rate', message: `Het tarief ${l.rateBps / 100}% is geen ${adjective} btw-tarief; het bedrag is zonder aftrek voorgesteld.` });
          lines.push(gross(l.baseCents, l.vatCents));
        } else if (code === noVat) {
          lines.push(gross(l.baseCents, l.vatCents));
        } else {
          lines.push({ description, accountId, vatCode: code, amountCents: signed(l.baseCents), vatCents: signed(l.vatCents) });
        }
      }
      break;
    }
    case 'foreign_vat':
      warnings.push({ code: 'foreign_vat', message: `Buitenlandse btw is niet aftrekbaar in de ${adjective}e aangifte; het bedrag inclusief btw gaat naar de kosten.` });
      lines = [gross(e.totalCents, 0)];
      break;
    case 'none':
    case 'reverse_charge':
    case 'intra_community': {
      const foreignSupplier = e.supplier.countryCode !== null && e.supplier.countryCode !== country;
      if (e.vatTreatment === 'none' && !foreignSupplier) {
        lines = [gross(e.totalCents, 0)];
        break;
      }
      const rc: { code: string | null; warning?: PurchaseWarning } = country === 'BE' ? belgianReverseChargeCode(e, codes) : reverseChargeCode(e, codes);
      if (rc.warning) warnings.push(rc.warning);
      lines = [rc.code ? { description, accountId, vatCode: rc.code, amountCents: signed(vatBase) } : gross(e.totalCents, 0)];
      break;
    }
  }

  // An account without deduction (horeca, B20) beats the rate on the document; a remembered reverse
  // charge code decides between goods and services. A remembered code never removes a deduction
  // the document shows: a supplier once booked without VAT may charge VAT later. An account with a
  // limited deduction (a car in Belgium, BE4) turns the rate into the limited code with that rate.
  const remembered = input.remembered?.vatCode ? codes.get(input.remembered.vatCode) : undefined;
  const accountCode = input.remembered?.accountVatCode ? codes.get(input.remembered.accountVatCode) : undefined;
  const limited = accountCode?.direction === 'purchase' && accountCode.mechanism === 'charged' && (accountCode.deductibleBps ?? 10000) < 10000 ? accountCode : undefined;
  const noDeduction = accountCode?.direction === 'purchase' && accountCode.mechanism === 'none';
  lines = lines.map((l) => {
    const current = codes.get(l.vatCode);
    if (!current) return l;
    if (noDeduction && current.mechanism === 'charged') {
      return { description: l.description, accountId: l.accountId, vatCode: accountCode.code, amountCents: l.amountCents + (l.vatCents ?? 0) };
    }
    if (limited && charged(current)) {
      const code = findCode(codes, limited.code, (c) => c.mechanism === 'charged' && c.deductibleBps === limited.deductibleBps && c.rateBps === current.rateBps);
      return code ? { ...l, vatCode: code } : l;
    }
    if (remembered?.direction === 'purchase' && remembered.mechanism === 'reverse_charge' && current.mechanism === 'reverse_charge') return { ...l, vatCode: remembered.code };
    return l;
  });

  if (e.amountDueCents !== null && e.amountDueCents !== e.totalCents) {
    const prepaid = Math.abs(e.totalCents) - Math.abs(e.amountDueCents);
    lines.push({ description: 'Verrekende vooruitbetaling', accountId: input.accounts.prepayment, vatCode: noVat, amountCents: -sign * prepaid });
    warnings.push({
      code: 'prepayment_settled',
      message: `Op het stuk is ${formatEuro(prepaid)} vooruitbetaling verrekend; die staat als aparte regel op de rekening voor vooruitbetalingen. Controleer of de vooruitbetaling daar staat.`,
    });
  }

  if (e.totalCents !== 0 && lines.every((l) => codes.has(l.vatCode))) {
    const expected = signed(e.amountDueCents ?? e.totalCents);
    // A proposal never fails on the VAT it read: the user corrects it, and booking still checks it (B8a).
    let actual: Cents | null = null;
    try {
      actual = purchaseTotals(lines, codes).totalCents;
    } catch (err) {
      if (!(err instanceof StatedVatError)) throw err;
      warnings.push({ code: 'totals_mismatch', message: statedVatText(err) });
    }
    if (actual !== null && actual !== expected) {
      warnings.push({ code: 'totals_mismatch', message: `De regels tellen op tot ${formatEuro(actual)}, het stuk noemt ${formatEuro(expected)}: een verschil van ${formatEuro(Math.abs(expected - actual))}. Controleer de bedragen.` });
    }
  }
  if (e.currency !== 'EUR') {
    warnings.push({
      code: 'foreign_currency',
      message: `De bedragen staan in ${e.currency}. Vul de koers in: de ECB-koers of de laatst bekende verkoopkoers op de btw-datum (B24).`,
    });
  }
  if (!withoutReturns) warnings.push(...purchaseWarnings({ totalCents: e.totalCents, customerDetailsOnDocument: e.customerDetailsOnDocument }, country));
  return { currency: e.currency, lines, warnings };
}

// ===== Totals =====

/** What to do about stated VAT that is outside the margin (B8a, B243). A larger difference cannot be rounding per line. */
export function statedVatText(e: StatedVatError): string {
  const start = 'Het btw-bedrag wijkt meer af dan een afrondingsverschil';
  if (!e.difference) return `${start} van de berekende btw. Controleer de btw per regel.`;
  const { vatCode, statedCents, computedCents, countExplains } = e.difference;
  const difference = Math.abs(statedCents - computedCents);
  const perLine = countExplains ? ' Rondt de leverancier de btw per regel af, vul dan in hoeveel regels van het stuk bij dit tarief horen.' : '';
  return `${start}. Bij btw-code ${vatCode} staat ${formatEuro(statedCents)} op het stuk en is ${formatEuro(computedCents)} berekend: een verschil van ${formatEuro(difference)}. Controleer de btw.${perLine}`;
}

/** Subtotal, VAT (as stated, else computed) and total payable of a purchase document. */
export function purchaseTotals(lines: readonly PurchaseLineDraft[], codes: ReadonlyMap<string, VatCodeDef>): { subtotalCents: Cents; vatCents: Cents; totalCents: Cents } {
  const subtotalCents = sumCents(lines.map((l) => l.amountCents));
  const stated = statedVatPerCode(lines, codes);
  let vatCents = 0;
  for (const t of documentVatTotals(lines, codes)) {
    if (codes.get(t.vatCode)?.mechanism === 'charged') vatCents += stated.get(t.vatCode) ?? t.vatCents;
  }
  return { subtotalCents, vatCents, totalCents: subtotalCents + vatCents };
}

// ===== Foreign currency =====

/**
 * Converts a foreign amount to euro cents with an ECB-style quote: `fxRateE6` is the number of
 * foreign units per euro times 10^6 (USD 1,0850 = 1085000). Rounded half away from zero.
 */
export function toEuroCents(foreignCents: Cents, fxRateE6: number): Cents {
  assertCents(foreignCents, 'foreign amount');
  if (!Number.isSafeInteger(fxRateE6) || fxRateE6 <= 0) throw new Error('fxRateE6 must be a positive integer');
  const n = Number(divRoundHalfAwayFromZero(BigInt(foreignCents) * 1_000_000n, BigInt(fxRateE6)));
  return n === 0 ? 0 : n;
}

// ===== VAT date =====

/**
 * Services from abroad with reverse-charged VAT use the delivery date, everything else the invoice date (B166).
 * IBEUD counts by its name: administrations from before 0.5.0 have that code with the invoice date, and a code that
 * is in use cannot change. A line without VAT has no VAT date to disagree on. A credit note uses its own date (B167).
 * The Belgian IBEUD (grid 87) keeps the invoice date (OE26), and there a purchase without VAT is on the return too.
 */
export function purchaseVatDate(input: { invoiceDate: string; deliveryDate: string | null; vatCodes: readonly string[]; codes: ReadonlyMap<string, VatCodeDef>; creditNote?: boolean }): string {
  if (!isIsoDate(input.invoiceDate)) throw new Error(`Not a date: ${input.invoiceDate}`);
  if (input.creditNote) return input.invoiceDate;
  const defs = input.vatCodes.map((c) => input.codes.get(c)).filter((d) => d?.mechanism !== 'none' || d.baseRubric);
  const bases = new Set(defs.map((d) => (d?.code === 'IBEUD' && d.baseRubric === '4a' ? 'delivery_date' : (d?.periodBasis ?? 'invoice_date'))));
  const delivery = input.deliveryDate ?? input.invoiceDate;
  if (bases.has('delivery_date') && bases.has('invoice_date') && delivery !== input.invoiceDate) {
    throw new Error('Diensten uit het buitenland en andere btw-codes met een afwijkende leverdatum kunnen niet op één stuk; splits het stuk.');
  }
  return bases.has('delivery_date') ? delivery : input.invoiceDate;
}

// ===== Remembered category per supplier =====

/** The account and VAT code to remember: those of the largest category line (not the prepayment line). */
export function rememberedDefaults(lines: readonly { accountId: string; vatCode: string; amountCents: Cents; isCategory: boolean }[]): { accountId: string; vatCode: string } | null {
  let best: (typeof lines)[number] | null = null;
  for (const l of lines) {
    if (!l.isCategory) continue;
    if (!best || Math.abs(l.amountCents) > Math.abs(best.amountCents)) best = l;
  }
  return best ? { accountId: best.accountId, vatCode: best.vatCode } : null;
}

// ===== Matching the supplier =====

const LEGAL_FORMS = new Set(['bv', 'nv', 'vof', 'cv', 'gmbh', 'ag', 'kg', 'sarl', 'sa', 'sas', 'srl', 'sprl', 'commv', 'scs', 'spa', 'ltd', 'limited', 'inc', 'llc', 'plc', 'bvba', 'ab', 'as', 'oy', 'co', 'corp']);

export function normalizeCompanyName(name: string): string {
  const tokens = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\./g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  for (;;) {
    const last = tokens.at(-1);
    const lastTwo = tokens.length >= 2 ? `${tokens.at(-2)}${last}` : '';
    if (tokens.length > 1 && last && LEGAL_FORMS.has(last)) tokens.pop();
    else if (tokens.length > 2 && LEGAL_FORMS.has(lastTwo)) tokens.splice(-2, 2);
    else break;
  }
  return tokens.join('');
}

const normalizeId = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** The contact for an extracted supplier: on VAT id, then KVK or enterprise number, then normalized name. */
export function matchSupplier(
  supplier: ParsedExtraction['supplier'],
  contacts: readonly { id: string; companyName: string; vatId: string | null; kvkNumber?: string | null; enterpriseNumber?: string | null }[],
): { contactId: string; matchedOn: 'vat_id' | 'kvk_number' | 'enterprise_number' | 'name' } | null {
  if (supplier.vatId) {
    const v = normalizeId(supplier.vatId);
    const c = contacts.find((x) => x.vatId && normalizeId(x.vatId) === v);
    if (c) return { contactId: c.id, matchedOn: 'vat_id' };
  }
  if (supplier.kvkNumber) {
    const k = supplier.kvkNumber.replace(/\D/g, '');
    const c = k ? contacts.find((x) => x.kvkNumber && x.kvkNumber.replace(/\D/g, '') === k) : undefined;
    if (c) return { contactId: c.id, matchedOn: 'kvk_number' };
  }
  if (supplier.enterpriseNumber) {
    const k = supplier.enterpriseNumber.replace(/\D/g, '');
    const c = k ? contacts.find((x) => x.enterpriseNumber && x.enterpriseNumber.replace(/\D/g, '') === k) : undefined;
    if (c) return { contactId: c.id, matchedOn: 'enterprise_number' };
  }
  if (supplier.name) {
    const n = normalizeCompanyName(supplier.name);
    const c = n ? contacts.find((x) => normalizeCompanyName(x.companyName) === n) : undefined;
    if (c) return { contactId: c.id, matchedOn: 'name' };
  }
  return null;
}

/**
 * The amounts of draft lines with their VAT included, for a draft from before the choice for no VAT returns. VAT is
 * rounded per code and document (B8), so the largest line takes the difference and the total stays the same.
 */
export function purchaseLinesWithVatIncluded(lines: readonly { amountCents: Cents; vatCode: string; vatCents: Cents | null }[], codes: ReadonlyMap<string, VatCodeDef>): Cents[] {
  const out = lines.map((l) => {
    const def = codes.get(l.vatCode);
    if (!def) throw new Error(`Unknown VAT code ${l.vatCode}`);
    return l.amountCents + (def.mechanism === 'charged' ? (l.vatCents ?? vatOnBase(l.amountCents, def.rateBps)) : 0);
  });
  // Stated VAT is taken as it is; only computed VAT has a rounding per code.
  for (const code of new Set(lines.map((l) => l.vatCode))) {
    const def = codes.get(code)!;
    const own = lines.flatMap((l, i) => (l.vatCode === code && l.vatCents === null ? [i] : []));
    if (def.mechanism !== 'charged' || own.length < 2) continue;
    const base = own.reduce((a, i) => a + lines[i]!.amountCents, 0);
    const difference = base + vatOnBase(base, def.rateBps) - own.reduce((a, i) => a + out[i]!, 0);
    const largest = own.reduce((a, i) => (Math.abs(out[i]!) > Math.abs(out[a]!) ? i : a), own[0]!);
    out[largest] = out[largest]! + difference;
  }
  return out;
}
