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

/**
 * Whether `text` contains the document number as a whole token (case-insensitive), or written without
 * separators ("20260001" for "2026-0001"). Numbers shorter than four characters are never looked for.
 */
export function containsDocumentNumber(text: string, number: string): boolean {
  const n = number.trim();
  if (compact(n).length < 4 || !text) return false;
  if (new RegExp(`(?<![A-Za-z0-9])${escape(n)}(?![A-Za-z0-9])`, 'i').test(text)) return true;
  const c = compact(n);
  // The structured communication on the invoices of a Belgian administration (BE9).
  const ogm = structuredCommunication(n)?.replace(/\D/g, '');
  if (ogm && findStructuredCommunications(text).includes(ogm)) return true;
  return text.split(/\s+/).some((token) => compact(token) === c);
}

function daysBetween(a: string, b: string): number {
  return Math.abs(Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10)) - Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10))) / 86_400_000;
}

function namesMatch(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const x = normalizeCompanyName(a);
  const y = normalizeCompanyName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 4 && long.includes(short);
}

const ordered = (reasons: Set<MatchReason>) => REASON_ORDER.filter((r) => reasons.has(r));
const scoreOf = (reasons: Set<MatchReason>, bonus = 0) => [...reasons].reduce((a, r) => a + WEIGHT[r], bonus);

export function suggestMatches(tx: MatchTransaction, openItems: readonly OpenItem[], contactIbans: ReadonlyMap<string, string>, limit = 5): MatchSuggestion[] {
  if (tx.amountCents === 0) return [];
  const sign = Math.sign(tx.amountCents);
  const text = [tx.description, tx.paymentReference, tx.endToEndId].filter(Boolean).join(' ');
  const iban = normalizeIban(tx.counterpartyIban);
  const ibanContact = iban ? contactIbans.get(iban) : undefined;
  const candidates = openItems.filter((i) => i.openCents !== 0 && Math.sign(i.openCents) === sign);

  const singles = candidates.flatMap((item) => {
    const reasons = new Set<MatchReason>();
    if (item.number && containsDocumentNumber(text, item.number)) reasons.add('number');
    if (item.openCents === tx.amountCents) reasons.add('amount');
    if (ibanContact && item.contactId === ibanContact) reasons.add('iban');
    if (namesMatch(tx.counterpartyName, item.contactName)) reasons.add('name');
    if (reasons.size === 0) return [];
    if (daysBetween(item.dueDate ?? item.date, tx.bookingDate) <= DATE_WINDOW_DAYS) reasons.add('date');
    return [{ items: [item], reasons, score: scoreOf(reasons) }];
  });

  const byDate = (a: OpenItem, b: OpenItem) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1);
  const combos: { items: OpenItem[]; reasons: Set<MatchReason>; score: number }[] = [];
  const total = (items: readonly OpenItem[]) => items.reduce((a, i) => a + i.openCents, 0);
  // Several document numbers in the text that together make the amount.
  const named = candidates.filter((i) => i.number && containsDocumentNumber(text, i.number)).sort(byDate);
  if (named.length >= 2 && named.length <= MAX_COMBINATION_ITEMS && total(named) === tx.amountCents) {
    const reasons = new Set<MatchReason>(['number', 'amount']);
    combos.push({ items: named, reasons, score: scoreOf(reasons, COMBINATION_BONUS) });
  }
  // All open items of the contact behind the IBAN (or else the name) that together make the amount.
  const contactId = ibanContact ?? candidates.find((i) => namesMatch(tx.counterpartyName, i.contactName))?.contactId;
  if (contactId) {
    const ofContact = candidates.filter((i) => i.contactId === contactId).sort(byDate);
    const same = named.length === ofContact.length && named.every((i, k) => ofContact[k]?.id === i.id);
    if (!same && ofContact.length >= 2 && ofContact.length <= MAX_COMBINATION_ITEMS && total(ofContact) === tx.amountCents) {
      const reasons = new Set<MatchReason>(['amount', ibanContact ? 'iban' : 'name']);
      combos.push({ items: ofContact, reasons, score: scoreOf(reasons, COMBINATION_BONUS) });
    }
  }

  const distance = (items: readonly OpenItem[]) => Math.min(...items.map((i) => daysBetween(i.dueDate ?? i.date, tx.bookingDate)));
  const key = (items: readonly OpenItem[]) => items.map((i) => `${i.number ?? ''}\u0000${i.id}`).join('|');
  return [...combos, ...singles]
    .sort((a, b) => b.score - a.score || distance(a.items) - distance(b.items) || (key(a.items) < key(b.items) ? -1 : 1))
    .slice(0, limit)
    .map((s) => ({
      items: s.items.map((i) => ({ kind: i.kind, id: i.id, number: i.number, openCents: i.openCents })),
      totalCents: total(s.items),
      score: s.score,
      reasons: ordered(s.reasons),
    }));
}
