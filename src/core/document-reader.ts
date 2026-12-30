import { z } from 'zod';
import { findEnterpriseNumbers, findStructuredCommunications, vatIdCountry } from './belgium/identifiers';
import { type BookkeepingCountry } from './countries';
import { type Segment, type TextLine } from './document-layout';
import { type Cents } from './money';
import { type ParsedExtraction, normalizeCompanyName } from './purchase';
import { isIsoDate } from './sales-invoice';

/**
 * Reads a purchase invoice or receipt from its text, on this computer and without AI (docs/beslissingen-belgie.md BE47).
 * Labels say where a value may stand, and arithmetic says whether the amounts are right: a base, its VAT and the
 * total must fit together. What is not found stays empty and is named; nothing is guessed.
 */

export const LOCAL_MODEL = 'lokaal';
export const LOCAL_VERSION = 'lokaal-2026-12-28';

const text = z.string().nullable();
const cents = z.number().int();
const MISSING = ['supplier', 'supplier_number', 'invoice_number', 'invoice_date', 'total', 'vat', 'supply_type'] as const;
export type MissingField = (typeof MISSING)[number];

/** What is kept of a local reading. */
export const storedLocalSchema = z
  .object({
    source: z.literal('local'),
    method: z.enum(['text', 'ocr']),
    documentType: z.enum(['receipt', 'invoice', 'credit_note']),
    supplier: z.object({ name: text, vatId: text, kvkNumber: text, enterpriseNumber: text, countryCode: text, iban: text }).strict(),
    invoiceNumber: text,
    invoiceDate: text,
    deliveryDate: text,
    dueDate: text,
    currency: z.string(),
    totalCents: cents.nullable(),
    amountDueCents: cents.nullable(),
    vatLines: z.array(z.object({ rateBps: z.number().int(), baseCents: cents, vatCents: cents }).strict()),
    vatTreatment: z.enum(['charged', 'reverse_charge', 'intra_community', 'none', 'foreign_vat']),
    /** True when found; null when not, because a reading can miss them. */
    customerDetails: z.literal(true).nullable(),
    missing: z.array(z.enum(MISSING)),
    /** Everything was found, the amounts add up and nothing was ambiguous. */
    certain: z.boolean(),
    /** AI was asked as well and failed. */
    aiError: text,
    /** The structured reference to pay with (BE92); missing in what was read before that. */
    paymentReference: z.string().nullable().optional(),
  })
  .strict();
export type StoredLocal = z.infer<typeof storedLocalSchema>;

export interface ReaderContext {
  country: BookkeepingCountry;
  /** The buyer: never the supplier. */
  own: { names: (string | null)[]; vatId: string | null; number: string | null; iban: string | null; postalCode: string | null };
  /** Known suppliers, recognised by name when the document shows no number. */
  contacts: readonly { companyName: string }[];
}

// ===== Amounts =====

interface Amount {
  cents: Cents;
  negative: boolean;
}

/**
 * Amounts with two decimals, in Belgian/Dutch or English notation. "2 100,00" can be 2.100,00 or a quantity and
 * 100,00: both are returned, the longest first.
 */
export function amountsIn(s: string): Amount[] {
  const out: Amount[] = [];
  const re = /(?<![\d.,/])(-\s?)?(?:(?:€|\$|£|EUR|USD|GBP)\s?)?(-\s?)?(\d{1,3}(?:([.,' \u00a0\u202f])\d{3})(?:\4\d{3})*|\d{1,9})([.,])(\d{2})(?![\d%]|[.,/-]\d|\s?%)(\s?-(?!\s?\d))?/g;
  for (const m of s.matchAll(re)) {
    const [, sign1, sign2, whole = '', thousands, decimal, fraction = '', after] = m;
    if (thousands === decimal) continue;
    const negative = !!(sign1 || sign2 || after);
    const parts = [whole];
    if (thousands && /\s/.test(thousands)) for (let i = whole.search(/\s/); i !== -1; i = parts.at(-1)!.search(/\s/)) parts.push(parts.at(-1)!.slice(i + 1));
    for (const p of parts) {
      const digits = p.replace(/\D/g, '') + fraction;
      if (digits.length <= 13) out.push({ cents: Number(digits), negative });
    }
  }
  return out;
}

/** The last amount written on a piece of text, in its longest reading. */
function lastAmount(s: string): Amount | null {
  const all = amountsIn(s);
  // Shorter readings of one number follow the longest one.
  let last: Amount | null = null;
  let previous: Amount | null = null;
  for (const a of all) {
    const tail = previous !== null && previous.cents > a.cents && String(previous.cents).endsWith(String(a.cents).padStart(5, '0'));
    if (!tail) last = a;
    previous = a;
  }
  return last;
}

/** The percentages written on a piece of text, as basis points. */
function ratesIn(s: string): number[] {
  return [...s.matchAll(/(?<![\d.,])(\d{1,2})(?:[.,](\d{1,2}))?\s?%/g)].map((m) => Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')));
}

/** Two cents of room, for an invoice that rounds per line. */
const fits = (base: Cents, vat: Cents, rateBps: number) => rateBps > 0 && Math.abs(base * rateBps - vat * 10_000) <= 20_000;

// ===== Dates =====

const MONTHS: [RegExp, number][] = [
  [/^(jan|ene)/, 1], [/^(feb|fev|fév)/, 2], [/^(maart|mrt|mar|mär|maa)/, 3], [/^(apr|avr)/, 4], [/^(mei|may|mai)/, 5], [/^(juni|jun|juin)/, 6],
  [/^(juli|jul|juil)/, 7], [/^(aug|aou|aoû)/, 8], [/^sep/, 9], [/^(okt|oct)/, 10], [/^nov/, 11], [/^(dec|déc|dez)/, 12],
];

function isoDate(y: string, m: number, d: number): string | null {
  const year = y.length === 2 ? `20${y}` : y;
  const iso = `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return Number(year) >= 2000 && isIsoDate(iso) ? iso : null;
}

/** Dates as numbers (day first, unless that is impossible) or with the month in words. */
export function datesIn(s: string): string[] {
  const found: { at: number; date: string }[] = [];
  const add = (at: number, date: string | null) => date && found.push({ at, date });
  for (const m of s.matchAll(/(?<![\d./-])(20\d{2})([-/.])(\d{1,2})\2(\d{1,2})(?!\d)/g)) add(m.index, isoDate(m[1]!, Number(m[3]), Number(m[4])));
  for (const m of s.matchAll(/(?<![\d./-])(\d{1,2})\s?([-/.])\s?(\d{1,2})\s?\2\s?(20\d{2}|\d{2})(?![\d/-]|\.\d)/g)) {
    const [a, b] = [Number(m[1]), Number(m[3])];
    add(m.index, b > 12 ? isoDate(m[4]!, a, b) : isoDate(m[4]!, b, a));
  }
  const month = (w: string) => MONTHS.find(([re]) => re.test(w.toLowerCase()))?.[1];
  for (const m of s.matchAll(/(?<!\d)(\d{1,2})(?:er|st|nd|rd|th|\.)?[\s-](\p{L}{3,10})\.?,?[\s-](20\d{2})(?!\d)/gu)) add(m.index, month(m[2]!) ? isoDate(m[3]!, month(m[2]!)!, Number(m[1])) : null);
  for (const m of s.matchAll(/(\p{L}{3,10})\.?\s(\d{1,2})(?:st|nd|rd|th)?,?\s(20\d{2})(?!\d)/gu)) add(m.index, month(m[1]!) ? isoDate(m[3]!, month(m[1]!)!, Number(m[2])) : null);
  return found.sort((a, b) => a.at - b.at).map((f) => f.date);
}

// ===== Labels =====

/** The text after a label on its line, next to it, or below it in the same column. */
function valueAt<T>(lines: readonly TextLine[], label: RegExp, read: (s: string) => T | null, skip?: RegExp): T | null {
  for (const [i, line] of lines.entries()) {
    for (const [k, seg] of line.entries()) {
      const m = label.exec(seg.text);
      if (!m || skip?.test(seg.text)) continue;
      const here = read(seg.text.slice(m.index + m[0].length));
      if (here !== null) return here;
      const next = line[k + 1] ? read(line[k + 1]!.text) : null;
      if (next !== null) return next;
      // Below: the first line that has something in this column.
      const below = lines.slice(i + 1, i + 3).map((l) => l.find((s) => overlaps(s, seg))).find((s) => s);
      const under = below ? read(below.text) : null;
      if (under !== null) return under;
    }
  }
  return null;
}

const overlaps = (a: Segment, b: Segment) => a.x0 < b.x1 && b.x0 < a.x1;

const INVOICE_DATE = /(?:factuur|invoice|rekening|bon|document|creditnota)\s?-?\s?dat(?:um|e)|datum (?:van de )?(?:factuur|creditnota)|dat(?:e|um) of issue|issue date|date (?:de |de la |d['’])?(?:facture|facturation|émission|emission)|rechnungsdatum|date paid/i;
const ANY_DATE = /^(?:\S+,\s)?(?:date|datum|le)\b/i;
const DUE_DATE = /verval(?:datum|dag)|due (?:date|on|by)|date due|(?:date d['’])?[ée]ch[ée]ance|uiterste betaaldatum|te betalen (?:v[oó][oó]r|tegen|uiterlijk)|betalen v[oó][oó]r|f[äa]llig(?:keitsdatum)?|payer avant/i;
const DELIVERY_DATE = /(?:lever|leverings|prestatie)datum|datum (?:van )?(?:de )?levering|delivery date|date de (?:livraison|prestation)|lieferdatum/i;
const NUMBER_WORD = String.raw`(?:nummer|number|nr|no|num[ée]ro|num|n[°ºo]|#)\.?`;
const INVOICE_NUMBER = new RegExp(String.raw`(?:factuur|facture|invoice|rechnungs?|creditnota|creditfactuur|credit note|note de cr[ée]dit|receipt|ticket|bon)\s?-?\s?${NUMBER_WORD}(?![a-z])|(?:num[ée]ro|n[°º]) (?:de )?(?:la )?facture|document\s?${NUMBER_WORD}(?![a-z])`, 'i');
const INVOICE_TITLE = /^(?:factuur|facture|invoice|rechnung|creditnota|creditfactuur|credit note|note de cr[ée]dit)\b/i;

/** The title alone, or with its number. */
const CREDIT_TITLE = new RegExp(String.raw`^(?:creditnota|credit\s?factuur|credit note|note de cr[ée]dit|gutschrift)(?:[\s:.-]*${NUMBER_WORD})?[\s:.-]*(?:\S*\d\S*)?$`, 'i');

function readNumber(s: string): string | null {
  const m = /^[\s:.#-]*((?:[A-Z]{1,6}[ ])?[A-Z0-9][A-Z0-9/_.-]{0,39})(?=\s|$|,|;|\))/i.exec(s);
  const v = m?.[1]?.replace(/[.\-/_]+$/, '');
  if (!v || !/\d/.test(v) || datesIn(v).length > 0 || amountsIn(v).length > 0) return null;
  return v;
}

const TOTAL_STRONG = [
  /tota(?:a)?l(?:bedrag)?\s?(?:(?:eur|€)\s?)?[([]?(?:incl|ttc|tvac|t\.v\.a\.c|t\.t\.c|btwi)|(?:incl|inclusief)\.? (?:btw|vat|tva|tax)|\btvac\b|\bttc\b|gesamtbetrag|bruttobetrag/i,
  /factuur(?:totaal|bedrag)|eindtotaal|grand total|invoice total|total (?:de la )?facture|total (?:g[ée]n[ée]ral)/i,
  /(?:te|totaal te) (?:betalen|voldoen)|(?:à|a) payer|amount due|total due|balance due|zu zahlen|openstaand bedrag/i,
];
const TOTAL_WEAK = /^(?:tota(?:a)?l|summe|bedrag|montant total)\b/i;
const NOT_TOTAL = /excl|\bhors\b|htva|\bht\b|\bh\.t|sub-?\s?tota|netto|\bnet\b|korting|discount|remise|without|zonder|totaa?l (?:btw|tva|vat|tax|mwst)|(?:btw|tva|vat|tax) tota/i;
const REVERSE = /btw\s?(?:is\s)?verlegd|verlegging van (?:de )?(?:heffing|btw)|medecontractant|cocontractant|autoliquidation|reverse[\s-]?charge|steuerschuldnerschaft/i;
const INTRA = /intracommunautaire? levering|livraison intra-?\s?communautaire|intra-?community supply|innergemeinschaftliche lieferung/i;
const EXEMPT = /kleine ?ondernemers?regeling|vrijstellingsregeling|vrijgesteld van (?:btw|de btw)|btw[- ]vrijgesteld|régime (?:particulier )?de franchise|exonér[ée]e? de (?:la )?tva/i;
const PREPAID = /voorschot|vooruitbeta|aanbetaling|acompte|deposit|prepa(?:yment|id)|anzahlung/i;

interface TotalCandidate {
  amount: Amount;
  strong: boolean;
  /** Below its label instead of next to it. The label can then be the header of a column, and this the amount of one line. */
  under: boolean;
}

function totalCandidates(lines: readonly TextLine[]): TotalCandidate[] {
  const out: TotalCandidate[] = [];
  const read = (label: RegExp, strong: boolean) => {
    for (const [i, line] of lines.entries()) {
      for (const [k, seg] of line.entries()) {
        const m = label.exec(seg.text);
        if (!m || (strong ? /excl|htva/i.test(seg.text) : NOT_TOTAL.test(seg.text)) || PREPAID.test(seg.text)) continue;
        // The last amount to the right of the label, else what stands below it.
        const right = lastAmount([seg.text.slice(m.index + m[0].length), ...line.slice(k + 1).map((s) => s.text)].join('   '));
        const below = right ? null : lines.slice(i + 1, i + 3).map((l) => l.find((s) => overlaps(s, seg) && amountsIn(s.text).length > 0)).find((s) => s);
        const amount = right ?? (below ? lastAmount(below.text) : null);
        if (amount && amount.cents > 0) out.push({ amount, strong, under: !right });
      }
    }
  };
  for (const label of TOTAL_STRONG) read(label, true);
  read(TOTAL_WEAK, false);
  return out;
}

// ===== VAT =====

type VatLine = StoredLocal['vatLines'][number];

/** Rates that a country uses, for a document whose percentage cannot be read. */
const HOME_RATES: Record<BookkeepingCountry, number[]> = { NL: [2100, 900], BE: [2100, 1200, 600] };

/** One base and its VAT on the document that fit a rate and add up to this total. */
function singleRates(total: Cents, amounts: ReadonlySet<Cents>, rates: readonly number[]): VatLine[] {
  const single = new Map<string, VatLine>();
  for (const base of amounts) {
    const vat = total - base;
    if (vat <= 0 || !amounts.has(vat)) continue;
    for (const rateBps of rates) if (fits(base, vat, rateBps)) single.set(`${rateBps} ${base}`, { rateBps, baseCents: base, vatCents: vat });
  }
  return [...single.values()];
}

/** The amounts on the document, and the rates to try. */
function amountsAndRates(lines: readonly TextLine[], country: BookkeepingCountry) {
  const rows = lines.map((l) => l.map((s) => s.text).join('   '));
  const written = new Set(rows.flatMap(ratesIn));
  return {
    rows,
    amounts: new Set(rows.flatMap((r) => amountsIn(r).map((a) => a.cents))),
    rates: [...(written.size > 0 ? written : HOME_RATES[country])].filter((r) => r > 0 && r <= 3000),
  };
}

/**
 * The total that the VAT on the document explains. An amount next to its label goes before one below it. When several
 * totals are explained, or a larger one is on the document, this can be the total of one line or group: then it is
 * 'open', for the user to fill in (B180).
 */
function provenTotal(lines: readonly TextLine[], candidates: readonly TotalCandidate[], country: BookkeepingCountry): { total: TotalCandidate; vatLines: VatLine[] } | 'open' | null {
  for (const under of [false, true]) {
    const proven = new Map<Cents, { total: TotalCandidate; vatLines: VatLine[] }>();
    for (const c of candidates) {
      if (c.under !== under || proven.has(c.amount.cents)) continue;
      const vatLines = vatForTotal(lines, c.amount.cents, country);
      if (vatLines) proven.set(c.amount.cents, { total: c, vatLines });
    }
    const [first, second] = proven.values();
    if (second) return 'open';
    if (!first) continue;
    const { cents } = first.total.amount;
    const { amounts, rates } = amountsAndRates(lines, country);
    // Under a label a larger amount needs no proof: this one is then probably the first line.
    const larger = candidates.some((c) => c.amount.cents > cents && (under || vatForTotal(lines, c.amount.cents, country) !== null));
    return larger || [...amounts].some((a) => a > cents && singleRates(a, amounts, rates).length > 0) ? 'open' : first;
  }
  return null;
}

/**
 * The VAT lines that explain this total: bases and VAT that are on the document, fit their rate and add up. More
 * than one explanation is no explanation.
 */
export function vatForTotal(lines: readonly TextLine[], total: Cents, country: BookkeepingCountry): VatLine[] | null {
  const { rows, amounts, rates } = amountsAndRates(lines, country);
  const single = singleRates(total, amounts, rates);

  // Several rates: each base and its VAT stand on one line with the rate.
  const perRate = new Map<number, Map<string, VatLine>>();
  for (const row of rows) {
    const found = [...new Set(amountsIn(row).map((a) => a.cents))];
    for (const rateBps of new Set(ratesIn(row))) {
      const options = perRate.get(rateBps) ?? new Map<string, VatLine>();
      for (const base of found) {
        if (rateBps === 0) {
          if (base > 0) options.set(`${base}`, { rateBps, baseCents: base, vatCents: 0 });
          continue;
        }
        for (const vat of found) if (vat > 0 && vat < base && fits(base, vat, rateBps)) options.set(`${base} ${vat}`, { rateBps, baseCents: base, vatCents: vat });
      }
      if (options.size > 0) perRate.set(rateBps, options);
    }
  }
  const several = new Map<string, VatLine[]>();
  const combine = (rest: [number, Map<string, VatLine>][], chosen: VatLine[], left: Cents) => {
    if (left === 0 && chosen.length > 1 && chosen.some((l) => l.vatCents > 0)) several.set(JSON.stringify(chosen), chosen);
    const [head, ...tail] = rest;
    if (!head || left <= 0) return;
    combine(tail, chosen, left);
    for (const l of [...head[1].values()].slice(0, 40)) combine(tail, [...chosen, l], left - l.baseCents - l.vatCents);
  };
  combine([...perRate].sort((a, b) => b[0] - a[0]).slice(0, 4), [], total);

  const all = [...single.map((l) => [l]), ...several.values()];
  return all.length === 1 ? all[0]! : null;
}

// ===== Parties =====

const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

function isIban(s: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  let rest = 0;
  for (const c of s.slice(4) + s.slice(0, 4)) rest = Number(`${rest}${c >= 'A' ? c.charCodeAt(0) - 55 : c}`) % 97;
  return rest === 1;
}

const IBAN_LENGTH: Record<string, number> = { BE: 16, NL: 18, DE: 22, FR: 27, LU: 20, IE: 22, GB: 22, ES: 24, IT: 27, AT: 20, PL: 28, PT: 25 };

/** The IBANs of a text, and the text without them: their digits look like other numbers. */
function takeIbans(s: string): { ibans: string[]; rest: string } {
  const ibans: string[] = [];
  const rest = s.replace(/\b[A-Z]{2}\d{2}(?:[ .]?[A-Z0-9]{2,4}){3,8}\b/g, (m) => {
    const c = compact(m);
    const iban = c.slice(0, IBAN_LENGTH[c.slice(0, 2)] ?? c.length);
    if (!isIban(iban)) return m;
    ibans.push(iban);
    return ' ';
  });
  return { ibans, rest };
}

const FOREIGN_VAT: Record<string, string> = {
  NL: 'NL[ .]?\\d{3}[ .]?\\d{3}[ .]?\\d{3}[ .]?B[ .]?\\d{2}', DE: 'DE[ .]?\\d{3}[ .]?\\d{3}[ .]?\\d{3}', FR: 'FR[ .]?[A-HJ-NP-Z0-9]{2}[ .]?\\d{3}[ .]?\\d{3}[ .]?\\d{3}', LU: 'LU[ .]?\\d{8}',
  IE: 'IE[ .]?\\d[A-Z0-9+*]\\d{5}[A-Z]{1,2}', GB: 'GB[ .]?\\d{3}[ .]?\\d{4}[ .]?\\d{2}', AT: 'ATU[ .]?\\d{8}', ES: 'ES[ .]?[A-Z0-9]\\d{7}[A-Z0-9]', IT: 'IT[ .]?\\d{11}', PL: 'PL[ .]?\\d{10}', PT: 'PT[ .]?\\d{9}',
  SE: 'SE[ .]?\\d{12}', DK: 'DK[ .]?\\d{8}', FI: 'FI[ .]?\\d{8}', CZ: 'CZ[ .]?\\d{8,10}', EU: 'EU[ .]?\\d{9}', EE: 'EE[ .]?\\d{9}', LT: 'LT[ .]?\\d{9,12}', LV: 'LV[ .]?\\d{11}', HU: 'HU[ .]?\\d{8}', RO: 'RO[ .]?\\d{2,10}', CY: 'CY[ .]?\\d{8}[A-Z]', MT: 'MT[ .]?\\d{8}',
};
const FOREIGN_VAT_RE = new RegExp(`(?<![A-Z0-9])(?:${Object.values(FOREIGN_VAT).join('|')})(?![A-Z0-9])`, 'g');

/** Company numbers on the document: VAT numbers as they are written, Belgian numbers checked, and KVK numbers after their label. */
function companyNumbers(s: string): { vatIds: string[]; kvk: string[] } {
  const vatIds = new Set<string>();
  for (const n of findEnterpriseNumbers(s)) vatIds.add(`BE${n}`);
  for (const m of s.matchAll(FOREIGN_VAT_RE)) vatIds.add(compact(m[0]));
  const kvk = [...s.matchAll(/(?:kvk|k\.v\.k\.|kamer van koophandel|handelsregister)\D{0,25}(\d{8})(?!\d)/gi)].map((m) => m[1]!);
  return { vatIds: [...vatIds], kvk: [...new Set(kvk)] };
}

const LEGAL_FORM = String.raw`(?:B\.?V\.?B\.?A\.?|B\.?V\.?|N\.?V\.?|S\.?R\.?L\.?|S\.?P\.?R\.?L\.?|S\.?A\.?S?\.?|V\.?O\.?F\.?|C\.?V\.?|Comm\.?\s?V\.?|VZW|ASBL|GmbH|AG|Ltd\.?|Limited|Inc\.?|LLC|S\.à\s?r\.l\.|PBC)`;
const NAME = new RegExp(String.raw`((?:[\p{L}\d&'’.+-]+ ){1,6})(${LEGAL_FORM})(?![\p{L}\d])`, 'u');
const NAME_BEFORE = new RegExp(String.raw`^(?:N\.?V\.?|S\.?A\.?|B\.?V\.?|S\.?R\.?L\.?) ((?:[\p{L}\d&'’.+-]+ ?){1,5})$`, 'u');
const CUSTOMER_LABEL = /^(?:klant|customer|client|bill(?:ed)? to|factureren aan|facturatieadres|t\.?a\.?v\.?|aan|ship to|leveringsadres|factuuradres|adresse de (?:facturation|livraison))\b/i;

function supplierName(lines: readonly TextLine[], own: Set<string>, contacts: ReaderContext['contacts']): { name: string; known: boolean } | null {
  const segments = lines.flat().map((s) => s.text);
  const normalized = segments.map(normalizeCompanyName);
  const known = contacts.filter((c) => {
    const n = normalizeCompanyName(c.companyName);
    return n.length >= 5 && !own.has(n) && normalized.some((s) => s === n || (n.length >= 8 && s.startsWith(n)));
  });
  if (known.length === 1) return { name: known[0]!.companyName, known: true };
  for (const s of segments) {
    if (CUSTOMER_LABEL.test(s)) continue;
    const m = NAME.exec(s);
    const before = m ? null : NAME_BEFORE.exec(s);
    const name = (m ? `${m[1]}${m[2]}` : (before?.[0] ?? '')).trim();
    const n = normalizeCompanyName(name);
    if (n.length >= 2 && !own.has(n) && ![...own].some((o) => o.length >= 5 && n.includes(o))) return { name: name.slice(0, 200), known: false };
  }
  return null;
}

// ===== The document =====

function currencyOf(s: string): string {
  const count = (re: RegExp) => (s.match(re) ?? []).length;
  const found = ([['EUR', count(/€|\bEUR\b/g)], ['USD', count(/\$|\bUSD\b/g)], ['GBP', count(/£|\bGBP\b/g)], ['CHF', count(/\bCHF\b/g)]] as const).toSorted((a, b) => b[1] - a[1])[0]!;
  return found[1] > 0 ? found[0] : 'EUR';
}

/** Far more than an invoice has, so that a file made to be slow cannot keep the app busy. */
const MAX_LINES = 5000;
const MAX_SEGMENTS = 40;
const MAX_SEGMENT = 300;

export function readDocument(all: readonly TextLine[], method: StoredLocal['method'], ctx: ReaderContext): StoredLocal {
  const lines = all.slice(0, MAX_LINES).map((l) => l.slice(0, MAX_SEGMENTS).map((s) => ({ ...s, text: s.text.slice(0, MAX_SEGMENT) })));
  const joined = lines.map((l) => l.map((s) => s.text).join('   ')).join('\n');
  const { ibans, rest } = takeIbans(joined);
  // Only with its marks: twelve loose digits can be anything.
  const references = new Set([...joined.matchAll(/[+*]{3}[\d/ ]{12,18}[+*]{3}/g)].flatMap((m) => findStructuredCommunications(m[0])));
  const segments = lines.flat().map((s) => s.text);

  // Kind of document. "Creditnota" also occurs in the conditions of an invoice, so only a title counts.
  const credit = segments.some((s) => CREDIT_TITLE.test(s.trim()));
  const invoice = /factuur|facture|invoice|rechnung/i.test(joined);
  const documentType = credit ? 'credit_note' : invoice ? 'invoice' : 'receipt';

  // Supplier: the company on the document that is not the buyer.
  const own = new Set(ctx.own.names.flatMap((n) => (n ? [normalizeCompanyName(n)] : [])).filter(Boolean));
  const ownNumbers = [ctx.own.vatId, ctx.own.number, ctx.own.number ? `BE${ctx.own.number}` : null].flatMap((n) => (n ? [compact(n)] : []));
  const numbers = companyNumbers(rest);
  const others = numbers.vatIds.filter((v) => !ownNumbers.includes(v));
  const kvk = numbers.kvk.filter((k) => !ownNumbers.includes(k));
  const vatId = others.length === 1 ? others[0]! : null;
  const kvkNumber = ctx.country === 'NL' && kvk.length === 1 ? kvk[0]! : null;
  const enterpriseNumber = vatId?.startsWith('BE') ? vatId.slice(2) : null;
  const iban = ibans.filter((i) => i !== (ctx.own.iban ? compact(ctx.own.iban) : null));
  // EU is the prefix of the one-stop shop: it names no country.
  const countryCode = vatId ? (vatId.startsWith('EU') ? null : vatIdCountry(vatId)) : kvk.length === 1 ? 'NL' : null;
  const name = supplierName(lines, own, ctx.contacts);

  // Dates and number.
  const read = (s: string) => datesIn(s)[0] ?? null;
  const dueDate = valueAt(lines, DUE_DATE, read);
  const deliveryDate = valueAt(lines, DELIVERY_DATE, read);
  const distinct = [...new Set(segments.flatMap(datesIn))];
  const labelled = valueAt(lines, INVOICE_DATE, read) ?? valueAt(lines, ANY_DATE, read, DUE_DATE);
  const invoiceDate = labelled ?? (distinct.length === 1 && dueDate === null ? distinct[0]! : null);
  const invoiceNumber = valueAt(lines, INVOICE_NUMBER, readNumber) ?? valueAt(lines, INVOICE_TITLE, readNumber);

  // The total is right when the VAT on the document explains it.
  const allowed = totalCandidates(lines).filter((c) => credit || !c.amount.negative);
  const reverse = REVERSE.test(joined);
  const intra = INTRA.test(joined);
  const found = provenTotal(lines, allowed, ctx.country);
  const verified = found !== null && found !== 'open';
  const vatLines = verified ? found.vatLines : [];
  const total = verified ? found.total : found === 'open' ? null : (allowed.find((c) => !c.under) ?? allowed[0] ?? null);
  const totalCents = total?.amount.cents ?? null;
  const prepaid = verified && lines.some((l) => l.some((s) => PREPAID.test(s.text)) && l.some((s) => amountsIn(s.text).length > 0));
  const due = prepaid ? allowed.map((c) => c.amount.cents).filter((c) => c < totalCents! && amountsIn(joined).some((a) => a.cents === totalCents! - c)) : [];
  const amountDueCents = new Set(due).size === 1 ? due[0]! : null;

  const home = countryCode === ctx.country;
  const treatment: StoredLocal['vatTreatment'] = verified
    ? countryCode !== null && !home
      ? 'foreign_vat'
      : 'charged'
    : reverse
      ? 'reverse_charge'
      : intra
        ? 'intra_community'
        : home && EXEMPT.test(joined)
          ? 'none'
          : 'charged';

  const flat = joined.replace(/\s+/g, ' ');
  const nameFound = segments.some((s) => [...own].some((o) => o.length >= 4 && normalizeCompanyName(s).includes(o)));
  const customerDetails = nameFound && !!ctx.own.postalCode && compact(flat).includes(compact(ctx.own.postalCode)) ? true : null;

  const missing: MissingField[] = [];
  if (!name) missing.push('supplier');
  if (!vatId && !kvkNumber) missing.push('supplier_number');
  if (!invoiceNumber && documentType !== 'receipt') missing.push('invoice_number');
  if (!invoiceDate) missing.push('invoice_date');
  if (totalCents === null) missing.push('total');
  else if (!verified && treatment === 'charged') missing.push('vat');
  if (treatment === 'reverse_charge' && countryCode !== ctx.country) missing.push('supply_type');

  const strong = allowed.filter((c) => c.strong).map((c) => c.amount.cents);
  const certain =
    missing.length === 0 && verified && home && total!.strong && !reverse && !intra && labelled !== null && ratesIn(joined).length > 0 &&
    strong.every((c) => c === totalCents || c === amountDueCents) && currencyOf(joined) === 'EUR' && (!prepaid || amountDueCents !== null);

  return {
    source: 'local',
    method,
    documentType,
    supplier: { name: name?.name ?? null, vatId, kvkNumber, enterpriseNumber: ctx.country === 'BE' ? enterpriseNumber : null, countryCode, iban: new Set(iban).size === 1 ? iban[0]! : null },
    invoiceNumber,
    invoiceDate,
    deliveryDate,
    dueDate,
    currency: currencyOf(joined),
    totalCents,
    amountDueCents,
    vatLines,
    vatTreatment: treatment,
    customerDetails,
    missing,
    certain,
    aiError: null,
    paymentReference: references.size === 1 ? [...references][0]! : null,
  };
}

/** Whether a reading holds anything worth filling in. */
export function foundSomething(r: StoredLocal): boolean {
  return r.totalCents !== null || r.invoiceNumber !== null || r.invoiceDate !== null || r.supplier.name !== null || r.supplier.vatId !== null || r.supplier.kvkNumber !== null;
}

/** Fields found and amounts proven, to choose between the text of a PDF and OCR of the same page. */
export function readingScore(r: StoredLocal): number {
  return (r.certain ? 100 : 0) + (r.vatLines.length > 0 ? 10 : 0) + (r.totalCents !== null ? 5 : 0) + MISSING.length - r.missing.length;
}

const FIELD_NAMES: Record<MissingField, string> = {
  supplier: 'de naam van de leverancier',
  supplier_number: 'het btw- of ondernemingsnummer van de leverancier',
  invoice_number: 'het factuurnummer',
  invoice_date: 'de factuurdatum',
  total: 'het totaal',
  vat: 'de btw',
  supply_type: 'of het om goederen of diensten gaat',
};

export function localReadingMessage(r: Pick<StoredLocal, 'missing' | 'aiError'>): string | null {
  const names = r.missing.map((m) => FIELD_NAMES[m]);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} en ${names.at(-1)}` : names[0];
  const parts = [
    ...(r.aiError ? [`De AI-aanbieder gaf een fout (${r.aiError}); het stuk is daarom alleen op deze computer gelezen.`] : []),
    ...(list ? [`Niet gevonden op het stuk: ${list}. Vul dit zelf in.`] : []),
  ];
  return parts.length > 0 ? parts.join(' ') : null;
}

/** The same shape as an answer of the extraction; `local` holds what the reading missed. */
export function localExtraction(r: StoredLocal, country: BookkeepingCountry): ParsedExtraction {
  const { enterpriseNumber, ...supplier } = r.supplier;
  return {
    documentType: r.documentType,
    supplier: { ...supplier, ...(country === 'BE' ? { enterpriseNumber } : {}) },
    invoiceNumber: r.invoiceNumber,
    invoiceDate: r.invoiceDate,
    deliveryDate: r.deliveryDate,
    dueDate: r.dueDate,
    currency: r.currency,
    totalCents: r.totalCents ?? 0,
    amountDueCents: r.amountDueCents,
    vatLines: r.vatLines,
    vatTreatment: r.vatTreatment,
    supplyType: 'unknown',
    customerDetailsOnDocument: r.customerDetails,
    description: r.supplier.name ?? '',
    local: { message: localReadingMessage(r) },
  };
}
