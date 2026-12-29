import { normalizeIban } from './bank-statement';
import { vatIdCountry } from './belgium/identifiers';
import { type BookkeepingCountry } from './countries';
import { type Cents, formatEuro } from './money';
import { EU_COUNTRIES } from './purchase';
import { formatDateNl } from './sales-invoice';
import { type VatMechanism } from './vat';
import { shiftDate } from './vat-closing';

/**
 * The check before a VAT return (docs/beslissingen-belgie.md BE77): fixed questions about the bookings of a VAT
 * period, for both countries. A finding only asks to look. It changes nothing and holds nothing up, because every
 * one of them can be right.
 */

export const VAT_CHECKS = ['double_payment', 'foreign_supplier_vat', 'reverse_charge_country', 'unusual_deduction', 'deduction_without_document'] as const;
export type VatCheckKind = (typeof VAT_CHECKS)[number];

export const VAT_CHECK_TITLES: Record<VatCheckKind, string> = {
  double_payment: 'Mogelijk dubbel betaald',
  foreign_supplier_vat: 'Binnenlandse btw van een buitenlandse leverancier',
  reverse_charge_country: 'Verlegde btw die niet bij het land past',
  unusual_deduction: 'Btw op kosten waar dat ongewoon is',
  deduction_without_document: 'Btw afgetrokken zonder bon of factuur',
};

export interface CheckedEntry {
  id: string;
  /** The VAT date. */
  date: string;
  description: string;
  sourceType: 'purchase_document' | 'bank_transaction' | 'private_payment' | 'manual';
  /** The purchase document, bank transaction or manual entry. */
  sourceId: string | null;
  supplier: { name: string; countryCode: string | null; vatId: string | null } | null;
  /** Null where the app keeps no document, as for a manual entry. */
  hasDocument: boolean | null;
  /** Positive is deducted. */
  deductedVatCents: Cents;
  /** The lines with a purchase VAT code, on costs or assets. */
  lines: {
    /** Code and name. */
    account: string;
    /** The part of the VAT that the default VAT code of the account deducts; null when the account has none. */
    usualBps: number | null;
    mechanism: VatMechanism;
    baseRubric: string | null;
    vatRubric: string | null;
    /** The part of the VAT that the code of this line deducts. */
    bps: number;
  }[];
}

export interface CheckedPayment {
  id: string;
  date: string;
  /** From the bank: negative is paid. */
  amountCents: Cents;
  name: string | null;
  iban: string | null;
  reference: string | null;
  /** The purchase documents that this transaction pays. */
  documentIds: readonly string[];
  booked: boolean;
  /** Not booked yet, or booked on costs or on a supplier; false for a transfer, pay, tax or money that came in. */
  cost: boolean;
}

export interface VatFinding {
  key: string;
  kind: VatCheckKind;
  date: string;
  message: string;
  /** The facts behind the finding: an explanation counts as long as they are the same. */
  fingerprint: string;
  amountCents: Cents;
  /** The page with the booking. */
  href: string;
}

const inEu = (c: string) => c === 'XI' || EU_COUNTRIES.has(c);
const ADJECTIVE: Record<BookkeepingCountry, string> = { BE: 'Belgische', NL: 'Nederlandse' };

/** The countries that a supplier may act from: its address and its VAT number. Empty when unknown. */
function countriesOf(s: CheckedEntry['supplier']): string[] {
  if (!s) return [];
  const vat = (s.vatId ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return [...new Set([s.countryCode, /^[A-Z]{2}/.test(vat) ? vatIdCountry(vat) : null].filter((c): c is string => c !== null))];
}

/** What a reverse-charge code expects of the supplier, or null when one of its countries fits. */
function expectedCountry(line: CheckedEntry['lines'][number], countries: readonly string[], home: BookkeepingCountry): string | null {
  const domestic = countries.includes(home);
  const eu = countries.some((c) => c !== home && inEu(c));
  const outside = countries.some((c) => !inEu(c));
  const rubric = `${line.baseRubric}/${line.vatRubric}`;
  if (home === 'NL') {
    if (rubric === '2a/2a') return domestic ? null : 'een leverancier in Nederland';
    if (rubric === '4b/4b') return eu ? null : 'een leverancier in een ander EU-land';
    if (rubric === '4a/4a') return outside ? null : 'een leverancier buiten de EU';
    return null;
  }
  if (rubric === '88/55' || rubric === '86/55') return eu ? null : 'een leverancier in een ander EU-land';
  // Grid 87 with 56 is both for the medecontractant and for services from outside the EU (BE2, BE3).
  if (rubric === '87/56') return domestic || outside ? null : 'een leverancier in België of buiten de EU';
  if (rubric === '87/57') return eu || outside ? null : 'invoer van buiten de EU';
  return null;
}

function hrefOf(e: CheckedEntry): string {
  if (e.sourceId && e.sourceType === 'purchase_document') return `/inkoop/${e.sourceId}`;
  if (e.sourceId && e.sourceType === 'manual') return `/memoriaal/${e.sourceId}`;
  return `/rapporten/journaal?van=${e.date}&tot=${e.date}&bron=${e.sourceType}`;
}

/** The findings about one booking. */
export function entryFindings(e: CheckedEntry, home: BookkeepingCountry): VatFinding[] {
  // A credit note follows its invoice, which has the finding already.
  if (e.deductedVatCents <= 0) return [];
  const out: VatFinding[] = [];
  const amount = formatEuro(Math.abs(e.deductedVatCents));
  const who = `${formatDateNl(e.date)}, ${e.supplier?.name ?? e.description}`;
  const add = (kind: VatCheckKind, message: string, fingerprint: string) =>
    out.push({ key: `vat_check:${kind}:${e.id}`, kind, date: e.date, message: `${who}: ${message}`, fingerprint, amountCents: Math.abs(e.deductedVatCents), href: hrefOf(e) });

  const countries = countriesOf(e.supplier);
  if (countries.length > 0) {
    const from = countries.join(', ');
    if (!countries.includes(home) && e.lines.some((l) => l.mechanism === 'charged' && l.bps > 0)) {
      add(
        'foreign_supplier_vat',
        `er is ${amount} ${ADJECTIVE[home]} btw afgetrokken, maar de leverancier (${from}) heeft hier geen adres en geen btw-nummer. Buitenlandse btw trek je hier niet af. Staat er een ${ADJECTIVE[home].slice(0, -1)} btw-nummer op de factuur, vul dat dan in bij het contact.`,
        `${from}:${e.deductedVatCents}`,
      );
    }
    const expected = [...new Set(e.lines.filter((l) => l.mechanism === 'reverse_charge').flatMap((l) => expectedCountry(l, countries, home) ?? []))];
    if (expected.length > 0) {
      add('reverse_charge_country', `de btw-code is meestal voor ${expected.join(' of ')}, en deze leverancier heeft land ${from}. Kijk de btw-code en het land van het contact na.`, `${from}:${expected.join('/')}`);
    }
  }

  const unusual = e.lines.filter((l) => l.usualBps !== null && l.bps > l.usualBps);
  if (unusual.length > 0) {
    const texts = [...new Set(unusual.map((l) => (l.usualBps === 0 ? `op ${l.account} is er meestal geen btw, of is ze niet aftrekbaar` : `op ${l.account} is de btw meestal maar voor ${String(l.usualBps! / 100).replace('.', ',')}% aftrekbaar`)))];
    add('unusual_deduction', `${texts.join(', en ')}. Op dit stuk is ${amount} btw afgetrokken.`, `${texts.length}:${unusual.map((l) => `${l.account.split(' ')[0]}=${l.bps}`).join(',')}:${e.deductedVatCents}`);
  }

  if (e.hasDocument === false) {
    add('deduction_without_document', `er is ${amount} btw afgetrokken, maar er zit geen bon of factuur bij. Zonder factuur mag je de btw niet aftrekken.`, String(e.deductedVatCents));
  }
  return out;
}

/** Two equal payments this close to each other are worth a look. */
const DAYS_SAME_AMOUNT = 14;
/** With the same reference also when a reminder came in between. */
export const DAYS_SAME_REFERENCE = 100;

const referenceOf = (p: CheckedPayment) => (p.reference ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '') || null;

/** Payments that may have been made twice: the same amount to the same account number. The finding is about the later one. */
export function doublePayments(payments: readonly CheckedPayment[]): VatFinding[] {
  const groups = new Map<string, CheckedPayment[]>();
  for (const p of payments) {
    const iban = normalizeIban(p.iban);
    if (iban === null || p.amountCents === 0) continue;
    const key = `${iban}:${Math.abs(p.amountCents)}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const out: VatFinding[] = [];
  for (const group of groups.values()) {
    const sorted = [...group].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));
    const paid = sorted.filter((p) => p.amountCents < 0 && p.cost);
    paid.forEach((later, i) => {
      const reference = referenceOf(later);
      // Three times the same reference is a payment that comes back, such as rent.
      const comesBack = paid.filter((p) => referenceOf(p) === reference).length > 2;
      const paidBack = sorted.some((p) => p.amountCents > 0 && p.date >= later.date && p.date <= shiftDate(later.date, DAYS_SAME_REFERENCE));
      if (paidBack) return;
      const earlier = paid.slice(0, i).findLast((p) => {
        const other = referenceOf(p);
        if (reference !== null && other !== null && reference !== other) return false;
        if (p.documentIds.length > 0 && later.documentIds.length > 0 && !p.documentIds.some((d) => later.documentIds.includes(d))) return false;
        if (p.date >= shiftDate(later.date, -DAYS_SAME_AMOUNT)) return true;
        return reference !== null && reference === other && !comesBack && p.date >= shiftDate(later.date, -DAYS_SAME_REFERENCE);
      });
      if (!earlier) return;
      const amount = Math.abs(later.amountCents);
      out.push({
        key: `vat_check:double_payment:${later.id}`,
        kind: 'double_payment',
        date: later.date,
        message: `${formatDateNl(later.date)}, ${later.name ?? later.iban}: ${formatEuro(amount)} is ook betaald op ${formatDateNl(earlier.date)}, aan hetzelfde rekeningnummer${reference !== null && reference === referenceOf(earlier) ? ' en met dezelfde mededeling' : ''}. Kijk na of je niet twee keer hebt betaald.`,
        fingerprint: `${earlier.id}:${amount}`,
        amountCents: amount,
        href: later.booked ? `/rapporten/journaal?van=${later.date}&tot=${later.date}&bron=bank_transaction` : '/bank',
      });
    });
  }
  return out;
}

export interface VatCheckFacts {
  home: BookkeepingCountry;
  from: string;
  to: string;
  /** The bookings with their VAT date in the period. */
  entries: readonly CheckedEntry[];
  /** The bank transactions of the period and of DAYS_SAME_REFERENCE days around it. */
  payments: readonly CheckedPayment[];
}

export interface VatExplanation {
  key: string;
  fingerprint: string;
  reason: string;
  by: string | null;
  at: string;
}

export interface VatCheck {
  findings: (VatFinding & { explanation: VatExplanation | null; outdatedExplanation: VatExplanation | null })[];
  /** The findings without a valid explanation. */
  open: number;
}

export function vatCheck(f: VatCheckFacts, explanations: readonly VatExplanation[]): VatCheck {
  const all = [...doublePayments(f.payments).filter((x) => f.from <= x.date && x.date <= f.to), ...f.entries.flatMap((e) => entryFindings(e, f.home))];
  all.sort((a, b) => VAT_CHECKS.indexOf(a.kind) - VAT_CHECKS.indexOf(b.kind) || (a.date < b.date ? -1 : a.date > b.date ? 1 : a.key < b.key ? -1 : 1));
  const findings = all.map((x) => {
    const e = explanations.find((y) => y.key === x.key) ?? null;
    const holds = e !== null && e.fingerprint === x.fingerprint;
    return { ...x, explanation: holds ? e : null, outdatedExplanation: holds ? null : e };
  });
  return { findings, open: findings.filter((x) => x.explanation === null).length };
}
