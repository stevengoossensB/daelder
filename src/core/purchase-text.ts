import { type Cents, divRoundHalfAwayFromZero } from './money';
import { type Reading, normalizeCompanyName } from './purchase';
import { EU_COUNTRIES } from './vat-id';
import { isIsoDate } from './sales-invoice';
import { type Buyer } from './ubl';

/**
 * Reading a receipt or purchase invoice from the text in a pdf, with fixed rules and no model. The rule behind the
 * rules: a wrong amount is worse than an empty field. A total counts when it has a label, VAT only when base and VAT
 * add up to that total, and as soon as the document says two different things the field stays open for the user.
 */

// ===== From pieces of text to lines and columns =====

/** A piece of text as a pdf has it: x from the left, y from the bottom of the page. */
export interface TextItem { page: number; x: number; y: number; width: number; height: number; text: string }
export interface TextCell { text: string; x0: number; x1: number }
export interface TextLine { cells: TextCell[]; text: string }

// More than an invoice has. Then nothing is read: a part of the document can have another total than the whole.
const MAX_LINES = 5000;
const MAX_CELLS = 60;
const MAX_TEXT = 300_000;
const MAX_CELL = 300;

/** One kind of hyphen and space. A font without names for its characters gives a hyphen as a NUL. */
const readable = (text: string) =>
  text
    .replace(/(?<=\w)\0(?=\w)|[\u00ad\u2010-\u2015\u2212]/g, '-')
    .replace(/[^\S\u00a0\u202f]+/g, ' ')
    .replace(/\p{Cc}/gu, '');

/** Never a long run of spaces: the patterns for labels try every way to divide one, and that takes seconds per page. */
const shortSpaces = (text: string) => text.replace(/\s{2,}/g, ' ');

export function textLines(items: readonly TextItem[]): TextLine[] {
  const rows: { page: number; y: number; items: TextItem[] }[] = [];
  const sorted = items.filter((i) => i.text.trim() !== '').sort((a, b) => a.page - b.page || b.y - a.y);
  for (const i of sorted) {
    const row = rows.at(-1);
    if (row && row.page === i.page && row.y - i.y <= Math.max(i.height, 4) * 0.4) row.items.push(i);
    else rows.push({ page: i.page, y: i.y, items: [i] });
    if (rows.length > MAX_LINES) return [];
  }
  const lines = rows.map((row) => {
    const cells: TextCell[] = [];
    for (const i of row.items.sort((a, b) => a.x - b.x)) {
      const text = readable(i.text);
      const last = cells.at(-1);
      const size = Math.max(i.height, 4);
      const gap = last ? i.x - last.x1 : Infinity;
      if (last && gap < size) {
        last.text += (gap > size * 0.15 && !last.text.endsWith(' ') && !text.startsWith(' ') ? ' ' : '') + text;
        last.x1 = Math.max(last.x1, i.x + i.width);
      } else cells.push({ text, x0: i.x, x1: i.x + i.width });
    }
    const clean = cells.map((c) => ({ ...c, text: shortSpaces(c.text).trim().slice(0, MAX_CELL) })).filter((c) => c.text !== '');
    return { cells: clean, text: clean.map((c) => c.text).join('   ') };
  });
  const tooMuch = lines.some((l) => l.cells.length > MAX_CELLS) || lines.reduce((n, l) => n + l.text.length, 0) > MAX_TEXT;
  return tooMuch ? [] : lines;
}

// ===== Amounts =====

// A minus in front or behind; thousands with a dot, a comma, an apostrophe or a fixed space, never an ordinary space:
// "3 100,00" is a quantity and a price. Not a percentage, not a part of a date or a longer number.
const AMOUNT = /(?<![\d.,])(-\s?)?(?:(?:€|\$|£|EUR|USD|GBP)\s?(-)?)?(\d{1,3}(?:[.,'\u00a0\u202f]\d{3}){1,3}|\d{1,9})[.,](\d{2})(?!\d|[.,]\d|\s?%)(-(?!\d))?/g;

function amounts(text: string): Cents[] {
  return [...text.matchAll(AMOUNT)].map((m) => {
    const cents = Number(m[3]!.replace(/\D/g, '') + m[4]!);
    return cents !== 0 && (m[1] || m[2] || m[5]) ? -cents : cents;
  });
}

/** What stands behind the total: "121,00 waarvan btw 21,00", "121,00 (incl. 21,00 btw)". */
const PART_OF_TOTAL = /\b(waarvan|of which|davon|dont)\b/i;
const INCLUDES_AMOUNT = /\b(incl\w*|inkl\w*)\.?\s*(€|EUR|\$|£)?\s*\d(?!\d?(?:[.,]\d+)?\s?%)/i;
/** Amounts that the app does not read: "1250,-", "€ 1.250", "€ 1250". */
const UNREAD_AMOUNT = /\d[.,]-|(?:€|\$|£|\bEUR)\s?\d|(?<![\d.,])\d{1,3}[.,]\d{3}(?![\d.,])/;

/** The last amount in the text behind a label. `sure` is false when it can also be a part of another amount, or next to one. */
interface Found { cents: Cents; sure: boolean }
function amountBehind(whole: string): Found | undefined {
  let text = whole.split(PART_OF_TOTAL)[0]!;
  const including = INCLUDES_AMOUNT.exec(text);
  if (including && amounts(text.slice(0, including.index)).length > 0) text = text.slice(0, including.index);
  const cents = amounts(text).at(-1);
  if (cents === undefined) return undefined;
  // "1 250,00" is 1250, or once 250.
  const split = [...text.matchAll(AMOUNT)].some((m) => /(?<![\d.,])\d{1,3} $/.test(text.slice(0, m.index)));
  return { cents, sure: !split && !UNREAD_AMOUNT.test(text.replace(AMOUNT, ' ')) };
}

const toDecimal = (c: Cents) => `${Math.trunc(c / 100)}.${String(c % 100).padStart(2, '0')}`;
const vatOn = (base: Cents, rate: number) => Number(divRoundHalfAwayFromZero(BigInt(base) * BigInt(rate), 100n));
const vatIn = (total: Cents, rate: number) => Number(divRoundHalfAwayFromZero(BigInt(total) * BigInt(rate), BigInt(100 + rate)));
/** VAT is rounded per line or per document, so it may be a few cents off. */
const ROUNDING = [0, 1, -1, 2, -2];
const DUTCH_RATES = [21, 9] as const;

interface VatLine { rate: number; base: Cents; vat: Cents }

// ===== Labels =====

const VAT_WORD = /\b(btw|b\.t\.w\.?|vat|tva|mwst|ust|tax)\b/i;
const TOTAL_LABELS = [
  /totaal\s*-?\s*(bedrag)?\s*(incl|inclusief|te betalen|te voldoen)|total\s*(\(?incl|due|amount)|amount due|grand total|te betalen|factuurbedrag|invoice (total|amount)|amount (paid|payable)|totaalbedrag|gesamt(betrag|preis|summe)|montant total/i,
  /^(totaal|total)\b/i,
  /\b(totaal|total)\b/i,
];
/** A total with VAT that is not the end yet: something is settled below it. Counts only with proof. */
const TOTAL_BEFORE_SETTLEMENT = /sub\s*-?\s*tota\w*\s*\(?\s*(incl|inclusief|including|with|w\/)/i;
const NOT_TOTAL = /sub\s*-?\s*tota|excl|ex\.?\s*(btw|vat)|zonder btw|before tax|btw[- ]?bedrag|korting|discount|\btota(?:al|l)\s+(?:\d{1,2}(?:[.,]\d+)?\s?%\s*)?(?:btw|vat|tax)/i;
/** What must be paid in the end. A different amount here than the total: a credit or prepayment was settled. */
const END_LABEL = /factuurbedrag|invoice (amount|total)|amount (due|payable)|te betalen|te voldoen|balance due|openstaand/i;

/** `under`: on the line below the label. That can be the header of a column, and then it is the amount of one item. */
interface Labelled extends Found { under: boolean }

/** The amounts that belong to a label: the last one on the line, else the one under it in the same column. */
function amountsAtLabels(lines: readonly TextLine[], label: RegExp, not: RegExp | null = NOT_TOTAL): Labelled[] {
  const out: Labelled[] = [];
  lines.forEach((line, i) => {
    if (!label.test(line.text)) return;
    const otherOnLine = not?.test(line.text);
    line.cells.forEach((cell, c) => {
      const m = label.exec(cell.text);
      if (!m || not?.test(cell.text)) return;
      const inCell = amountBehind(cell.text.slice(m.index));
      // Next to a column "excl. btw" the last amount of the line can be another one.
      const behind = line.cells.slice(c + 1).map((x) => x.text).join('   ');
      const found = otherOnLine
        ? inCell ?? amountBehind(line.cells[c + 1]?.text ?? '')
        : PART_OF_TOTAL.test(cell.text) && inCell ? inCell : amountBehind(`${cell.text.slice(m.index)}   ${behind}`);
      const under = found ? undefined : amountBehind(below(lines, i, cell)?.text ?? '');
      if (found) out.push({ ...found, under: false });
      else if (under) out.push({ ...under, under: true });
    });
  });
  return out;
}

/** The cell under this one, on the next line. */
function below(lines: readonly TextLine[], line: number, cell: TextCell): TextCell | undefined {
  return lines[line + 1]?.cells.find((c) => c.x0 < cell.x1 && c.x1 > cell.x0);
}

// ===== Total and VAT =====

/** The rates at which the document proves a base and VAT that add up to this total. */
function singleRates(total: Cents, all: ReadonlySet<Cents>, withRate: ReadonlyMap<number, ReadonlySet<Cents>>): VatLine[] {
  const out: VatLine[] = [];
  for (const rate of DUTCH_RATES) {
    for (const d of ROUNDING) {
      const vat = vatIn(total, rate) + d;
      // Without the base on it, the VAT must be right to the cent on a line that names the rate.
      if (vat > 0 && total - vat > 0 && ((all.has(vat) && all.has(total - vat)) || (d === 0 && withRate.get(rate)!.has(vat)))) {
        out.push({ rate, base: total - vat, vat });
        break;
      }
    }
  }
  return out;
}

/** VAT for this total that the document proves: per rate a base and a VAT amount that add up to it. */
function provenVat(total: Cents, all: ReadonlySet<Cents>, withRate: ReadonlyMap<number, ReadonlySet<Cents>>): VatLine[] | null {
  const single = singleRates(total, all, withRate);
  if (single.length > 0) return single.length === 1 ? single : null;

  const pairs = (rate: number) => {
    const out = new Map<Cents, VatLine>();
    for (const base of all) {
      if (base < 10 || base >= total) continue;
      for (const d of ROUNDING) {
        const vat = vatOn(base, rate) + d;
        if (vat > 0 && all.has(vat)) {
          out.set(base + vat, { rate, base, vat });
          break;
        }
      }
    }
    return out;
  };
  const [high, low] = [pairs(21), pairs(9)];
  const both = [...high].flatMap(([sum, h]) => (low.has(total - sum) ? [[h, low.get(total - sum)!]] : []));
  return both.length === 1 ? both[0]! : null;
}

/** More totals than a document has: then none of them is the total. */
const MAX_LABELLED = 50;

interface Totals { total: Cents | null; due: Cents | null; vat: VatLine[] }

function totalAndVat(lines: readonly TextLine[], credit: boolean): Totals {
  const sign = (c: Cents) => (credit ? Math.abs(c) : c);
  const all = new Set(lines.flatMap((l) => amounts(l.text).map(sign)));
  const withRate = new Map(
    DUTCH_RATES.map((rate) => {
      const named = new RegExp(`(?<![\\d.,])${rate}(?:[.,]0+)?\\s?%`);
      return [rate, new Set(lines.filter((l) => VAT_WORD.test(l.text) && named.test(l.text)).flatMap((l) => amounts(l.text).map(sign)))] as const;
    }),
  );
  const open: Totals = { total: null, due: null, vat: [] };

  // Zero to pay: already paid, which says nothing about the total.
  const signed = (found: Labelled[]) => found.map((f) => ({ ...f, cents: sign(f.cents) })).filter((f) => f.cents !== 0);
  const tiers = TOTAL_LABELS.map((label) => signed(amountsAtLabels(lines, label)));
  const beforeSettlement = signed(amountsAtLabels(lines, TOTAL_BEFORE_SETTLEMENT, null));
  const labelled = tiers.flat();
  if (new Set([...beforeSettlement, ...labelled].map((f) => f.cents)).size > MAX_LABELLED) return open;
  let total: Cents | null = null;
  let vat: VatLine[] = [];
  // An amount next to its label goes before one under it.
  for (const group of [beforeSettlement, labelled.filter((f) => !f.under), labelled.filter((f) => f.under)]) {
    const proven = [...new Set(group.map((f) => f.cents))].flatMap((cents) => {
      const proof = cents > 0 ? provenVat(cents, all, withRate) : null;
      return proof ? [{ cents, proof }] : [];
    });
    // The totals of parts of the document: which one is the whole is not certain.
    if (proven.length > 1) return open;
    if (proven[0]) {
      const { cents, proof } = proven[0];
      // A larger total on the document: then this is a part of it, such as one item or one group. Under a label that
      // total does not need proof. Without a known label only one rate is tried, because there can be many amounts.
      const larger = labelled.some((f) => f.cents > cents && (group.every((g) => g.under) || provenVat(f.cents, all, withRate)));
      if (larger || [...all].some((c) => c > cents && singleRates(c, all, withRate).length > 0)) return open;
      total = cents;
      vat = proof;
      break;
    }
  }
  // Without proof the clearest label decides, if it names one amount.
  if (total === null) {
    const best = tiers.find((t) => t.length > 0) ?? [];
    if (new Set(best.map((f) => f.cents)).size !== 1 || !best.every((f) => f.sure)) return open;
    total = best[0]!.cents;
    // Only under a label, while another total has its amount next to it: probably the first item.
    if (best.every((f) => f.under) && labelled.some((f) => !f.under && f.cents !== total)) return open;
  }
  if (total <= 0) return open;

  const ends = new Set(lines.filter((l) => END_LABEL.test(l.text) && !NOT_TOTAL.test(l.text)).map((l) => amounts(l.text).at(-1)).filter((e) => e !== undefined && e !== 0).map((e) => sign(e!)));
  ends.delete(total);
  if (ends.size === 0) return { total, due: null, vat };
  // A settled prepayment, but only when all of it is on the document: base and VAT add up to the total, and the
  // total less the settlement is what must be paid.
  const due = only(ends);
  const settled = due === null ? 0 : total - due;
  const shown = settled > 0 && (all.has(settled) || all.has(-settled)) && !vat.some((v) => v.vat === settled || v.base === settled);
  return vat.length > 0 && due !== null && due > 0 && shown ? { total, due, vat } : open;
}

// ===== Dates =====

const MONTHS: Record<string, number> = { jan: 1, feb: 2, maa: 3, mrt: 3, mar: 3, apr: 4, mei: 5, may: 5, mai: 5, jun: 6, jul: 7, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, dec: 12, dez: 12 };

/** The dates in a text, in order. With slashes or hyphens both orders exist: 03/02 counts only when the document is Dutch. */
function dates(text: string, dutch: boolean): string[] {
  const found: { at: number; iso: string }[] = [];
  const add = (at: number, y: string, m: number, d: number) => {
    const iso = `${y.length === 2 ? `20${y}` : y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (isIsoDate(iso)) found.push({ at, iso });
  };
  for (const m of text.matchAll(/(?<!\d)(20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g)) add(m.index, m[1]!, Number(m[2]), Number(m[3]));
  for (const m of text.matchAll(/(?<![\d-])(\d{1,2})([-/.])(\d{1,2})\2(20\d\d|\d\d)(?![\d-])/g)) {
    const [a, b] = [Number(m[1]), Number(m[3])];
    if (m[2] !== '.' && !dutch && a !== b && a <= 12) {
      // 03/22 can only be month first; 03/02 can be both.
      if (b > 12) add(m.index, m[4]!, a, b);
    } else add(m.index, m[4]!, b, a);
  }
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})[\s-]{1,3}([a-z]{3})[a-z]{0,8}\.?,?[\s-]{1,3}(20\d\d)(?!\d)/gi)) add(m.index, m[3]!, MONTHS[m[2]!.toLowerCase()] ?? 0, Number(m[1]));
  for (const m of text.matchAll(/\b([a-z]{3})[a-z]{0,8}\.?\s{1,3}(\d{1,2})(?:st|nd|rd|th)?,?\s{1,3}(20\d\d)(?!\d)/gi)) add(m.index, m[3]!, MONTHS[m[1]!.toLowerCase()] ?? 0, Number(m[2]));
  return found.sort((a, b) => a.at - b.at).map((f) => f.iso);
}

/** What stands behind a label: the rest of its cell, the cell to the right, or the one below. */
function valuesAtLabel(lines: readonly TextLine[], label: RegExp, not?: RegExp): string[][] {
  return lines.flatMap((line, i) =>
    line.cells.flatMap((cell, c) => {
      const m = label.exec(cell.text);
      if (!m || not?.test(cell.text)) return [];
      return [[cell.text.slice(m.index + m[0].length), line.cells[c + 1]?.text ?? '', below(lines, i, cell)?.text ?? '']];
    }),
  );
}

const INVOICE_DATE = /factuur\s*-?\s*datum|datum factuur|invoice date|date of issue|issue date|date issued|date paid|rechnungsdatum|bestel\s*-?\s*en factuurdatum/i;
const DUE_DATE = /verval\s*-?\s*datum|vervalt op|due date|date due|payment due|due on|uiterste betaaldatum|(te )?betalen (voor|uiterlijk)|fällig/i;
const OTHER_DATE = /verval|due|lever|bestel|order|geboren|period|t\/m|uiterlijk|voor /i;

function dateAt(lines: readonly TextLine[], label: RegExp, dutch: boolean, not?: RegExp): string | null {
  for (const places of valuesAtLabel(lines, label, not)) {
    for (const place of places) {
      const [first] = dates(place, dutch);
      if (first) return first;
    }
  }
  return null;
}

// ===== Invoice number =====

const NUMBER_LABELS = [
  /factuur\s*-?\s*(nummer|nr\b\.?|no\b\.?)|nummer factuur|invoice\s*(number|no\b\.?|nr\b\.?|#|id\b)|receipt\s*(number|#)|bon\s*-?\s*(nummer|nr\b\.?)|rechnungs\s*-?\s*(nummer|nr\b\.?)|creditnota\s*-?\s*(nummer|nr\b\.?)/i,
  /\b(credit)?(factuur|invoice|nota)\b/i,
];
const NUMBER = /^[\s:#.]*(?:(?:nr|no|nummer|number)\b[\s:#.]*)?([A-Z0-9](?:[A-Z0-9./_-]{0,38}[A-Z0-9])?)(?![A-Z0-9])/i;

function invoiceNumber(lines: readonly TextLine[]): string | null {
  for (const [strength, label] of NUMBER_LABELS.entries()) {
    for (const places of valuesAtLabel(lines, label)) {
      // Under the word "Factuur" can be anything; under "Factuurnummer" is the number.
      for (const place of strength === 0 ? places : places.slice(0, 2)) {
        const token = NUMBER.exec(place)?.[1];
        if (token && /\d/.test(token) && dates(token, true).length === 0 && amounts(token).length === 0) return token;
        if (place.trim().length > 1 && strength === 0 && token && /\d/.test(token)) break;
      }
    }
  }
  return null;
}

// ===== Supplier =====

const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const only = <T>(values: Iterable<T>): T | null => {
  const set = new Set(values);
  return set.size === 1 ? [...set][0]! : null;
};

const NL_VAT = /\bNL[\s.]?(\d(?:[\s.]?\d){8})[\s.]?B[\s.]?(\d\d)\b/gi;
const EU_VAT = new RegExp(`\\b(${[...EU_COUNTRIES, 'EL'].filter((c) => c !== 'NL').join('|')}|EU)\\s?([A-Z0-9]{0,2}\\d(?:[. ]?\\d){6,11}[A-Z]{0,2})(?![A-Z0-9]|[. ]\\d)`, 'g');
const ID_LABEL = /\b(btw|b\.t\.w|vat|tva|ust|umsatzsteuer|uid|mwst|iva|tax|cif|nif|nip|di[čc]|moms|alv|pvm|ondernemingsnummer|numéro d.entreprise)/i;
/** The id of the buyer, for when it is not in the settings. */
const BUYER_ID = /\b(uw|your|ihre|votre|klant|customer|client|kunden|afnemer)\b[^\d]{0,20}\b(btw|vat|ust|tva|tax)|\b(btw|vat|ust|tva|tax)[^\d]{0,20}\b(klant|customer|client|kunden?|afnemer)\b/i;

/** The VAT ids on the document that are not ours. EU is the one-stop shop: VAT paid for consumers, no country. */
function vatIds(lines: readonly TextLine[], own: string | null): { dutch: string[]; foreign: string[]; oss: boolean } {
  const dutch = new Set<string>();
  const foreign = new Set<string>();
  /** Under a label. Only when no id has a label on its own line: anything can be on the line below. */
  const below = new Set<string>();
  let oss = false;
  lines.forEach((line, i) => {
    for (const cell of line.cells) if (!BUYER_ID.test(cell.text)) for (const m of cell.text.matchAll(NL_VAT)) dutch.add(`NL${compact(m[1]!)}B${m[2]}`);
    const labelled = ID_LABEL.test(line.text);
    if (!labelled && !ID_LABEL.test(lines[i - 1]?.text ?? '')) return;
    for (const m of line.text.matchAll(EU_VAT)) {
      if (m[1] === 'EU') oss = true;
      else (labelled ? foreign : below).add(m[1]! + compact(m[2]!));
    }
  });
  // Not knowing our own id, a Dutch one next to a foreign one is probably ours.
  if (!own && foreign.size > 0) dutch.clear();
  const mine = own ? compact(own) : '';
  dutch.delete(mine);
  foreign.delete(mine);
  below.delete(mine);
  return { dutch: [...dutch], foreign: [...(foreign.size > 0 ? foreign : below)], oss };
}

function kvkNumbers(lines: readonly TextLine[], own: string | null): string[] {
  const label = /\b(kvk|k\.v\.k|kamer van koophandel|handelsregister|chamber of commerce|coc)\b/i;
  const out = valuesAtLabel(lines, label).flatMap((places) => {
    for (const p of places) {
      const m = /^\D{0,25}(\d{8})(?!\d)/.exec(p);
      if (m) return [m[1]!];
    }
    return [];
  });
  return [...new Set(out)].filter((k) => k !== own?.replace(/\D/g, ''));
}

/** ISO 13616: the check digits must be right. */
function isIban(s: string): boolean {
  let rest = 0;
  for (const c of s.slice(4) + s.slice(0, 4)) {
    const v = parseInt(c, 36);
    rest = (rest * (v > 9 ? 100 : 10) + v) % 97;
  }
  return rest === 1;
}

/** The valid IBANs in a text, without spaces. */
export function ibansIn(text: string): string[] {
  return [...text.matchAll(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g)].flatMap((m) => {
    // A word behind the number can look like its last group.
    for (let s = m[0]; s.length >= 15; s = s.slice(0, Math.max(s.lastIndexOf(' '), 0))) if (compact(s).length >= 15 && isIban(compact(s))) return [compact(s)];
    return [];
  });
}

function ibans(lines: readonly TextLine[], own: string | null): string[] {
  return [...new Set(lines.flatMap((l) => ibansIn(l.text)))].filter((i) => i !== (own ? compact(own) : ''));
}

const words = (s: string) => ` ${s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\./g, '').split(/[^a-z0-9]+/).filter(Boolean).join(' ')} `;
/** The start of a cell up to a legal form: "Voorbeeld Hosting B.V." */
const COMPANY = /^([A-Z0-9][^:;|]{1,60}?\s(?:B\.?V\.?|N\.?V\.?|V\.?O\.?F\.?|GmbH|Ltd\.?|Limited|Inc\.?|LLC|SARL|SAS|Oy|ApS))(?=$|[\s,|-])/;

function supplierName(lines: readonly TextLine[], own: readonly string[], known: readonly string[]): string | null {
  const text = words(lines.map((l) => l.text).join(' | '));
  const mine = new Set(own.map(normalizeCompanyName));
  const contacts = known.filter((n) => normalizeCompanyName(n).length >= 4 && !mine.has(normalizeCompanyName(n)) && text.includes(words(n)));
  if (contacts.length > 0) return only(contacts);
  const companies = new Map<string, string>();
  for (const cell of lines.flatMap((l) => l.cells)) {
    const name = COMPANY.exec(cell.text)?.[1];
    if (name && !mine.has(normalizeCompanyName(name))) companies.set(normalizeCompanyName(name), name);
  }
  return only(companies.values());
}

// ===== Currency =====

const SYMBOLS: Record<string, string> = { US: 'USD', CA: 'CAD', C: 'CAD', AU: 'AUD', A: 'AUD', NZ: 'NZD', S: 'SGD', HK: 'HKD', R: 'BRL', MX: 'MXN' };
/** Dollars that a bare dollar sign can also mean. */
const DOLLARS = ['CAD', 'AUD', 'NZD', 'SGD', 'HKD', 'MXN'];
const COMMON = ['EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'JPY', 'HUF', 'SGD', 'HKD'];
const COMMON_CODES = new RegExp(`\\b(${COMMON.join('|')})\\b`, 'g');
const ALL_CODES = new Set(Intl.supportedValuesOf('currency'));
/** A sign that more than one currency uses, or that we do not know. */
const UNKNOWN = '?';

function currenciesIn(text: string, rare: boolean): Set<string> {
  const found = new Set<string>();
  if (/€|\beuro\b/i.test(text)) found.add('EUR');
  if (/£/.test(text)) found.add('GBP');
  for (const m of text.matchAll(COMMON_CODES)) found.add(m[1]!);
  // Other codes are also words ("ALL", "TOP"), so they count only next to an amount, and not between Dutch articles.
  if (rare) for (const m of text.matchAll(/\b([A-Z]{3})\s?(?=\d[\d.,]{0,15}[.,]\d\d(?!\d))|(?<=[.,]\d\d\s{0,3})([A-Z]{3})\b/g)) if (ALL_CODES.has(m[1] ?? m[2]!)) found.add(m[1] ?? m[2]!);
  if (/[¥₹₺₽₩₪฿₫₴]|(?<=[.,]\d\d\s{0,3})(kr|zł|Kč|Ft|lei|Rp|руб)(?![a-z])|(?<![A-Za-z])(kr|Rs|Rp|RM)\.?\s?(?=\d[\d.,]{0,15}[.,]\d\d(?!\d))/.test(text)) found.add(UNKNOWN);
  for (const m of text.matchAll(/([A-Z]{0,3})\$/g)) if (m[1]) found.add(SYMBOLS[m[1]] ?? UNKNOWN);
  // A bare dollar sign is the US dollar, unless the document names another one.
  if (/(?<![A-Z])\$/.test(text) && !found.has('USD')) found.add('$');
  return found;
}

/**
 * The currency of the total; null when the document names more than one and the total does not say which. Without any
 * currency on it, it is the euro only for a document from the Netherlands.
 */
function currencyOf(lines: readonly TextLine[], total: Cents | null, dutch: boolean): string | null {
  const everywhere = currenciesIn(lines.map((l) => l.text).join('\n'), !dutch);
  const atTotal = currenciesIn(lines.filter((l) => TOTAL_LABELS[2]!.test(l.text) || TOTAL_LABELS[0]!.test(l.text)).filter((l) => total !== null && amounts(l.text).some((a) => Math.abs(a) === total)).map((l) => l.text).join('\n'), true);
  // "$100.00 CAD" says which dollar it is.
  if (atTotal.size === 2 && atTotal.has('$') && DOLLARS.some((c) => atTotal.has(c))) atTotal.delete('$');
  const dollar = DOLLARS.some((c) => everywhere.has(c)) ? null : 'USD';
  const pick = (set: Set<string>) => (set.size !== 1 || set.has(UNKNOWN) ? null : set.has('$') ? dollar : [...set][0]!);
  if (atTotal.size > 0) return pick(atTotal);
  return everywhere.size === 0 ? (dutch ? 'EUR' : null) : pick(everywhere);
}

// ===== The document =====

/** Name or address of the buyer (B18). Without either it is a receipt, if we know what to look for. */
function customerOn(text: string, buyer: Buyer): boolean | null {
  const plain = words(text);
  if (buyer.names.some((n) => normalizeCompanyName(n).length >= 3 && plain.includes(words(n)))) return true;
  if (!buyer.postalCode) return null;
  return compact(text).includes(compact(buyer.postalCode));
}

/** Lines with VAT at a rate above zero and an amount. */
const vatRows = (lines: readonly TextLine[]) => lines.filter((l) => VAT_WORD.test(l.text) && /(?<![\d.,])[1-9]\d?(?:[.,]\d+)?\s?%/.test(l.text) && amounts(l.text).some((a) => a !== 0));

function foreignVatAddsUp(lines: readonly TextLine[], total: Cents): boolean {
  const all = new Set(lines.flatMap((l) => amounts(l.text).map(Math.abs)));
  return vatRows(lines).some((l) => amounts(l.text).some((v) => v !== 0 && Math.abs(v) < total && all.has(total - Math.abs(v))));
}

const CREDIT = /credit\s*-?\s*(factuur|nota|note|memo|invoice)|gutschrift/i;
/** Anything that calls the document an invoice: "Verkoopfactuur", "Factuurnummer", "Tax invoice". */
const INVOICE_TITLE = /factuur|invoice|rechnung|facture|\b(nota|rekening)\b/i;
const REVERSE = /(btw|vat)\s*(is\s*)?verlegd|verlegde btw|reverse[\s-]charge|steuerschuldnerschaft|autoliquidation/i;
const COMMUNITY = /intracommunautaire (levering|verwerving)|intra[\s-]community (supply|delivery|acquisition)/i;
/** Something was sent: goods. Without it nothing says what was bought. */
const SHIPPED = /verzendkosten|(bezorg|aflever|verzend)\s*-?\s*adres|shipping (costs?|address)|delivery address|ship(ped)? to|versandkosten|lieferadresse/i;
const DUTCH = /\b(factuur\w*|btw|datum|totaal|bedrag|vervaldatum|omschrijving|leverdatum)\b/i;

/**
 * Reads what the document says for certain; null when there is no invoice in the text. `known` are the names of the
 * contacts: a supplier that is one of them is recognised by name.
 */
export function readPurchaseText(lines: readonly TextLine[], buyer: Buyer, known: readonly string[]): Reading | null {
  const text = lines.map((l) => l.text).join('\n');
  const dutch = DUTCH.test(text);
  // What comes first says what it is. An invoice can name a credit note that was settled on it: then the total is not certain.
  const titles = lines.flatMap((l) => l.cells.map((c) => c.text)).filter((t) => t.length <= 120).map((t) => (t.length <= 60 && CREDIT.exec(t)?.index === 0 ? 'credit' : INVOICE_TITLE.test(t) ? 'invoice' : null)).filter((t) => t !== null);
  const credit = titles[0] === 'credit';

  const ids = vatIds(lines, buyer.vatId);
  const kvk = only(kvkNumbers(lines, buyer.kvkNumber));
  const fromHere = dutch || ids.dutch.length > 0 || kvk !== null;
  let { total, due: amountDue, vat } = totalAndVat(lines, credit);
  let currency = !credit && titles.includes('credit') ? null : currencyOf(lines, total, fromHere);
  if (currency === null) {
    total = null;
    vat = [];
    currency = 'EUR';
  }

  const vatId = only(ids.dutch) ?? (ids.dutch.length === 0 ? only(ids.foreign) : null);
  // Greece writes EL in a VAT id and GR everywhere else.
  const country = vatId ? vatId.slice(0, 2).replace('EL', 'GR') : kvk ? 'NL' : null;
  const foreign = ids.dutch.length === 0 && ids.foreign.length > 0;
  const showsVat = vatRows(lines).length > 0;

  let treatment: Reading['vat_treatment'] = 'charged';
  if (vat.length > 0) {
    if (foreign) treatment = 'foreign_vat';
    // 21% is also the rate of Belgium, Spain and Czechia, and the one-stop shop is for VAT of consumers. So it is only
    // Dutch VAT when the document has a Dutch supplier on it; otherwise the user has to look.
    if (foreign || (ids.dutch.length === 0 && (ids.oss || kvk === null))) vat = [];
  } else if (total !== null && showsVat) {
    // There is VAT, but it does not belong to this total: then the total is not certain either.
    if (foreign && foreignVatAddsUp(lines, total)) treatment = 'foreign_vat';
    else total = null;
  } else if (total !== null && (REVERSE.test(text) || COMMUNITY.test(text))) treatment = REVERSE.test(text) ? 'reverse_charge' : 'intra_community';
  // Without the country nobody knows which VAT rule holds: 'charged' without VAT asks the user to look.
  else if (total !== null && foreign && vatId) treatment = 'none';
  if (total === null) amountDue = null;

  const issued = dateAt(lines, INVOICE_DATE, fromHere) ?? dateAt(lines, /\b(datum|date)\b/i, fromHere, OTHER_DATE) ?? only(lines.filter((l) => !OTHER_DATE.test(l.text)).flatMap((l) => dates(l.text, fromHere)));
  const due = dateAt(lines, DUE_DATE, fromHere);
  const number = invoiceNumber(lines);
  if (total === null && issued === null && number === null && vatId === null && kvk === null) return null;

  return {
    document_type: credit ? 'credit_note' : 'invoice',
    supplier: { name: supplierName(lines, buyer.names, known), vat_id: vatId, kvk_number: kvk, country_code: country, iban: only(ibans(lines, buyer.iban)) },
    invoice_number: number,
    invoice_date: issued,
    delivery_date: null,
    due_date: due && (!issued || due >= issued) ? due : null,
    currency,
    total_amount: total === null ? null : toDecimal(total),
    amount_due: amountDue === null ? null : toDecimal(amountDue),
    vat_lines: vat.map((v) => ({ rate_percent: String(v.rate), base_amount: toDecimal(v.base), vat_amount: toDecimal(v.vat) })),
    vat_treatment: treatment,
    supply_type: SHIPPED.test(text) ? 'goods' : 'unknown',
    customer_details_on_document: customerOn(text, buyer),
    description: '',
  };
}
