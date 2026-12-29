import { normalizeIban } from './bank-statement';
import { type BookingRuleDef, type RuleTransaction, comparableText, ruleFinder } from './booking-rules';

/**
 * Suggests a booking rule for a counterparty that was booked the same way time after time (docs/beslissingen-belgie.md
 * BE76). Only counting: the user decides, and a rule in turn only proposes.
 */

export const SUGGEST_AFTER = 3;

/** What a rule can do with a transaction. */
export interface RuleBooking {
  action: 'book' | 'private';
  ledgerAccountId: string | null;
  vatCodeId: string | null;
  partnerId: string | null;
}

export interface BookedTransaction extends RuleTransaction {
  date: string;
  /** Null for what no rule can do: matched to an invoice, a transfer, a payment of VAT. */
  booking: RuleBooking | null;
}

/** The counterparty and direction of a suggestion; what the user says no to. */
export interface SuggestionKey {
  matchField: 'counterparty_iban' | 'counterparty_name';
  matchValue: string;
  direction: 'in' | 'out';
}

export interface RuleSuggestion extends SuggestionKey, RuleBooking {
  name: string;
  /** The bookings it is based on. */
  count: number;
  lastDate: string;
}

export interface BookedLine {
  accountId: string;
  vatCodeId: string | null;
  vatComponent: string | null;
  /** Points to a sales invoice or a purchase document. */
  isMatched: boolean;
}

/** The choice behind a booking, read back from its journal lines. */
export function bookedAs(lines: readonly BookedLine[], accounts: { bank: ReadonlySet<string>; vat: ReadonlySet<string>; /** With their partner, in a vof or maatschap. */ private: ReadonlyMap<string, string | null>; /** Where no rule can book. */ other: ReadonlySet<string> }): RuleBooking | null {
  if (lines.some((l) => l.isMatched)) return null;
  const rest = lines.filter((l) => !accounts.bank.has(l.accountId));
  const booked = new Set(rest.filter((l) => l.vatComponent !== 'vat').map((l) => l.accountId));
  const codes = new Set(rest.map((l) => l.vatCodeId));
  const [accountId] = booked;
  if (booked.size !== 1 || codes.size !== 1 || accountId === undefined || accounts.vat.has(accountId) || accounts.other.has(accountId)) return null;
  if (accounts.private.has(accountId)) return { action: 'private', ledgerAccountId: null, vatCodeId: null, partnerId: accounts.private.get(accountId) ?? null };
  return { action: 'book', ledgerAccountId: accountId, vatCodeId: [...codes][0] ?? null, partnerId: null };
}

const directionOf = (t: RuleTransaction) => (t.amountCents < 0 ? 'out' : 'in');
export const comparableValue = (k: Pick<SuggestionKey, 'matchField' | 'matchValue'>) => (k.matchField === 'counterparty_iban' ? (normalizeIban(k.matchValue) ?? '') : comparableText(k.matchValue));
const keyOf = (k: SuggestionKey) => `${k.direction}:${k.matchField}:${comparableValue(k)}`;
const same = (a: RuleBooking | null, b: RuleBooking | null) => a !== null && b !== null && a.action === b.action && a.ledgerAccountId === b.ledgerAccountId && a.vatCodeId === b.vatCodeId && a.partnerId === b.partnerId;

/**
 * `booked`: every transaction with a current booking, in the period to look at. All bookings of the counterparty in
 * that direction must be the same. A rule that is off counts too: the user did not want it.
 */
export function suggestRules(booked: readonly BookedTransaction[], rules: readonly BookingRuleDef[], dismissed: readonly SuggestionKey[]): RuleSuggestion[] {
  const ruleOf = ruleFinder(rules.map((r) => ({ ...r, isActive: true })));
  const refused = new Set(dismissed.map(keyOf));
  const namesOfIban = new Map<string, Set<string>>();
  const groups = new Map<string, { key: SuggestionKey; members: BookedTransaction[] }>();
  for (const t of booked) {
    if (t.amountCents === 0) continue;
    const iban = normalizeIban(t.counterpartyIban);
    const name = t.counterpartyName?.trim() ?? '';
    if (iban) namesOfIban.set(iban, (namesOfIban.get(iban) ?? new Set()).add(comparableText(name)));
    for (const key of [
      ...(iban ? [{ matchField: 'counterparty_iban' as const, matchValue: iban, direction: directionOf(t) } satisfies SuggestionKey] : []),
      ...(name ? [{ matchField: 'counterparty_name' as const, matchValue: name, direction: directionOf(t) } satisfies SuggestionKey] : []),
    ]) {
      const group = groups.get(keyOf(key));
      if (group) group.members.push(t);
      else groups.set(keyOf(key), { key, members: [t] });
    }
  }
  // First by IBAN. An IBAN with several names is one of a payment service, so there the name says who it is.
  const byIban = [...groups.values()].filter((g) => g.key.matchField === 'counterparty_iban' && namesOfIban.get(g.key.matchValue)!.size === 1);
  const byName = [...groups.values()].filter((g) => g.key.matchField === 'counterparty_name');
  const covered = new Set<BookedTransaction>();
  const out: RuleSuggestion[] = [];
  for (const { key, members } of [...byIban, ...byName]) {
    const open = members.filter((t) => !covered.has(t) && !ruleOf(t));
    const booking = members[0]!.booking;
    if (open.length < SUGGEST_AFTER || !booking || !members.every((t) => same(t.booking, booking))) continue;
    // What the user refused for the IBAN does not come back for the name.
    for (const t of members) covered.add(t);
    if (refused.has(keyOf(key)) || key.matchValue.length > 200) continue;
    const last = members.reduce((a, b) => (b.date > a.date ? b : a));
    out.push({ name: (last.counterpartyName?.trim() || key.matchValue).slice(0, 100), ...key, count: members.length, lastDate: last.date, ...booking });
  }
  return out.sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || (a.direction < b.direction ? -1 : 1));
}
