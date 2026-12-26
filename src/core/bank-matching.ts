import { findStructuredCommunications, structuredCommunication } from './belgium/identifiers';
import { type Cents } from './money';
import { normalizeCompanyName } from './purchase';
import { normalizeIban } from './bank-statement';

/**
 * Match suggestions for a bank transaction (PLAN.md fase 5): which open sales invoices or purchase
 * documents it probably pays. A suggestion is only a proposal; the user confirms it (SPEC.md).
 *
 * Signals and weights: document number in the text (50), exact amount (40), IBAN known for the
 * contact (30), name of the contact (20), due date (or document date) within 30 days of the booking
 * (5). Only items in the direction of the transaction count. A suggestion needs at least one of the
 * first four signals. Order: score, then closeness in date, then number and id.
 */

export interface MatchTransaction {
  amountCents: Cents;
  bookingDate: string;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  description: string | null;
  paymentReference: string | null;
  endToEndId: string | null;
}

export interface OpenItem {
  kind: 'sales_invoice' | 'purchase_document';
  id: string;
  /** Our invoice number, or the supplier's number on a purchase document. */
  number: string | null;
  contactId: string | null;
  contactName: string | null;
  /** What is still open, in the direction of the bank: positive is to be received, negative to be paid. */
  openCents: Cents;
  date: string;
  dueDate: string | null;
}

export type MatchReason = 'number' | 'amount' | 'iban' | 'name' | 'date';
const REASON_ORDER: MatchReason[] = ['number', 'amount', 'iban', 'name', 'date'];
const WEIGHT: Record<MatchReason, number> = { number: 50, amount: 40, iban: 30, name: 20, date: 5 };
const COMBINATION_BONUS = 10;
const DATE_WINDOW_DAYS = 30;
const MAX_COMBINATION_ITEMS = 10;

export interface MatchSuggestion {
  items: { kind: OpenItem['kind']; id: string; number: string | null; openCents: Cents }[];
  totalCents: Cents;
  score: number;
  reasons: MatchReason[];
}

const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text of a transaction, prepared once to look for many document numbers. */
function searchable(text: string) {
  return { text, upper: text.toUpperCase(), tokens: new Set(text.split(/\s+/).map(compact)) };
}

/** Looks for one document number, prepared once to look in many texts. Null when it is too short to look for. */
function numberFinder(number: string): ((s: ReturnType<typeof searchable>) => boolean) | null {
  const n = number.trim();
  const c = compact(n);
  if (c.length < 4) return null;
  const whole = new RegExp(`(?<![A-Za-z0-9])${escape(n)}(?![A-Za-z0-9])`, 'i');
  // A plain search first: most numbers are not in the text, and it is much quicker than the expression.
  const upper = /^[\x20-\x7e]+$/.test(n) ? n.toUpperCase() : '';
  // The structured communication on the invoices of a Belgian administration (BE9).
  const ogm = structuredCommunication(n)?.replace(/\D/g, '');
  return (s) => s.tokens.has(c) || (s.upper.includes(upper) && whole.test(s.text)) || (ogm !== undefined && findStructuredCommunications(s.text).includes(ogm));
}

/**
 * Whether `text` contains the document number as a whole token (case-insensitive), or written without
 * separators ("20260001" for "2026-0001"). Numbers shorter than four characters are never looked for.
 */
export function containsDocumentNumber(text: string, number: string): boolean {
  return numberFinder(number)?.(searchable(text)) ?? false;
}

const dayNumber = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000;

/** Both names normalized. */
export function namesMatch(x: string, y: string): boolean {
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 4 && long.includes(short);
}

const ordered = (reasons: Set<MatchReason>) => REASON_ORDER.filter((r) => reasons.has(r));
const scoreOf = (reasons: Set<MatchReason>, bonus = 0) => [...reasons].reduce((a, r) => a + WEIGHT[r], bonus);

/** Longer text than a bank gives is not searched. */
const MAX_TEXT_LENGTH = 2000;
const cut = (s: string | null) => s?.slice(0, MAX_TEXT_LENGTH) ?? null;

export function suggestMatches(tx: MatchTransaction, openItems: readonly OpenItem[], contactIbans: ReadonlyMap<string, string>, limit = 5): MatchSuggestion[] {
  return matcher(openItems, contactIbans)(tx, limit);
}

/** suggestMatches for many transactions: the numbers and names of the open items are prepared once. */
export function matcher(openItems: readonly OpenItem[], contactIbans: ReadonlyMap<string, string>): (tx: MatchTransaction, limit?: number) => MatchSuggestion[] {
  const prepared = openItems
    .filter((i) => i.openCents !== 0)
    .map((item) => ({ item, hasNumber: item.number ? numberFinder(item.number) : null, name: item.contactName ? normalizeCompanyName(item.contactName) : '', day: dayNumber(item.dueDate ?? item.date) }));
  return (tx, limit = 5) => matchesFor(tx, prepared, contactIbans, limit);
}

interface PreparedItem {
  item: OpenItem;
  hasNumber: ReturnType<typeof numberFinder>;
  name: string;
  /** The due date, or else the document date, as a number of days. */
  day: number;
}

function matchesFor(tx: MatchTransaction, openItems: readonly PreparedItem[], contactIbans: ReadonlyMap<string, string>, limit: number): MatchSuggestion[] {
  if (tx.amountCents === 0) return [];
  const sign = Math.sign(tx.amountCents);
  const text = searchable([tx.description, tx.paymentReference, tx.endToEndId].map(cut).filter(Boolean).join(' '));
  const iban = normalizeIban(tx.counterpartyIban);
  const ibanContact = iban ? contactIbans.get(iban) : undefined;
  const name = tx.counterpartyName ? normalizeCompanyName(cut(tx.counterpartyName)!) : '';

  const booked = dayNumber(tx.bookingDate);
  const distance = (items: readonly OpenItem[]) => Math.min(...items.map((i) => Math.abs(dayNumber(i.dueDate ?? i.date) - booked)));
  const candidates: OpenItem[] = [];
  const named: OpenItem[] = [];
  let nameContact: string | null | undefined;
  let nameFound = false;
  const singles: { items: OpenItem[]; reasons: Set<MatchReason>; score: number; days: number }[] = [];
  for (const { item, hasNumber, name: contactName, day } of openItems) {
    if (Math.sign(item.openCents) !== sign) continue;
    candidates.push(item);
    const reasons = new Set<MatchReason>();
    if (hasNumber?.(text)) {
      reasons.add('number');
      named.push(item);
    }
    if (item.openCents === tx.amountCents) reasons.add('amount');
    if (ibanContact && item.contactId === ibanContact) reasons.add('iban');
    if (namesMatch(name, contactName)) {
      reasons.add('name');
      if (!nameFound) nameContact = item.contactId;
      nameFound = true;
    }
    if (reasons.size === 0) continue;
    const days = Math.abs(day - booked);
    if (days <= DATE_WINDOW_DAYS) reasons.add('date');
    singles.push({ items: [item], reasons, score: scoreOf(reasons), days });
  }

  const byDate = (a: OpenItem, b: OpenItem) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1);
  const combos: typeof singles = [];
  const total = (items: readonly OpenItem[]) => items.reduce((a, i) => a + i.openCents, 0);
  // Several document numbers in the text that together make the amount.
  named.sort(byDate);
  if (named.length >= 2 && named.length <= MAX_COMBINATION_ITEMS && total(named) === tx.amountCents) {
    const reasons = new Set<MatchReason>(['number', 'amount']);
    combos.push({ items: named, reasons, score: scoreOf(reasons, COMBINATION_BONUS), days: distance(named) });
  }
  // All open items of the contact behind the IBAN (or else the name) that together make the amount.
  const contactId = ibanContact ?? nameContact;
  if (contactId) {
    const ofContact = candidates.filter((i) => i.contactId === contactId).sort(byDate);
    const same = named.length === ofContact.length && named.every((i, k) => ofContact[k]?.id === i.id);
    if (!same && ofContact.length >= 2 && ofContact.length <= MAX_COMBINATION_ITEMS && total(ofContact) === tx.amountCents) {
      const reasons = new Set<MatchReason>(['amount', ibanContact ? 'iban' : 'name']);
      combos.push({ items: ofContact, reasons, score: scoreOf(reasons, COMBINATION_BONUS), days: distance(ofContact) });
    }
  }

  const key = (items: readonly OpenItem[]) => items.map((i) => `${i.number ?? ''}\u0000${i.id}`).join('|');
  const compare = (a: (typeof singles)[number], b: (typeof singles)[number]) => b.score - a.score || a.days - b.days || (key(a.items) < key(b.items) ? -1 : 1);
  // Only the best few are kept, so thousands of items with the same score are not all put in order.
  const best: typeof singles = [];
  for (const s of [...combos, ...singles]) {
    if (best.length === limit && compare(best.at(-1)!, s) < 0) continue;
    const at = best.findIndex((b) => compare(s, b) < 0);
    best.splice(at < 0 ? best.length : at, 0, s);
    if (best.length > limit) best.pop();
  }
  return best
    .map((s) => ({
      items: s.items.map((i) => ({ kind: i.kind, id: i.id, number: i.number, openCents: i.openCents })),
      totalCents: total(s.items),
      score: s.score,
      reasons: ordered(s.reasons),
    }));
}
