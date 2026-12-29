import { DEFAULT_LEGAL_FORM, type LegalFormWords, legalFormProfile } from './legal-form-profiles';
import { type Cents } from './money';
import { normalizeIban } from './bank-statement';

/**
 * Booking rules (SPEC.md 7): "counterparty contains X > book on account Y with VAT code Z". A rule
 * fills in a proposal; it never books by itself (PLAN.md 1.7). The first matching active rule wins:
 * lowest priority number first, then name, then id, so the outcome never depends on database order.
 */

export type RuleField = 'counterparty_name' | 'counterparty_iban' | 'description';
export type RuleOperator = 'contains' | 'equals';
export type RuleDirection = 'in' | 'out' | 'any';
export type RuleAction = 'book' | 'private';

export interface BookingRuleDef {
  id: string;
  name: string;
  priority: number;
  matchField: RuleField;
  matchOperator: RuleOperator;
  matchValue: string;
  direction: RuleDirection;
  action: RuleAction;
  ledgerAccountId: string | null;
  vatCodeId: string | null;
  /** Whose private booking, in a vof or maatschap. */
  partnerId?: string | null;
  isActive: boolean;
}

export interface RuleTransaction {
  amountCents: Cents;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  description: string | null;
}

/** Text as the rules compare it. */
export const comparableText = (s: string | null) => (s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

function fieldValue(field: RuleField, tx: RuleTransaction): string {
  if (field === 'counterparty_iban') return normalizeIban(tx.counterpartyIban) ?? '';
  return comparableText(field === 'counterparty_name' ? tx.counterpartyName : tx.description);
}

const wantedValue = (rule: BookingRuleDef) => (rule.matchField === 'counterparty_iban' ? (normalizeIban(rule.matchValue) ?? '') : comparableText(rule.matchValue));

function fits(rule: BookingRuleDef, want: string, amountCents: Cents, haveOf: (field: RuleField) => string): boolean {
  if (rule.direction === 'in' && amountCents <= 0) return false;
  if (rule.direction === 'out' && amountCents >= 0) return false;
  const have = haveOf(rule.matchField);
  if (!want || !have) return false;
  return rule.matchOperator === 'equals' ? have === want : have.includes(want);
}

export function ruleMatches(rule: BookingRuleDef, tx: RuleTransaction): boolean {
  return rule.isActive && fits(rule, wantedValue(rule), tx.amountCents, (field) => fieldValue(field, tx));
}

export function sortRules<T extends Pick<BookingRuleDef, 'priority' | 'name' | 'id'>>(rules: readonly T[]): T[] {
  return [...rules].sort((a, b) => a.priority - b.priority || (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function findBookingRule<T extends BookingRuleDef>(tx: RuleTransaction, rules: readonly T[]): T | null {
  return ruleFinder(rules)(tx);
}

/** findBookingRule for many transactions: the rules are sorted and prepared once, the text of each transaction too. */
export function ruleFinder<T extends BookingRuleDef>(rules: readonly T[]): (tx: RuleTransaction) => T | null {
  const prepared = sortRules(rules.filter((r) => r.isActive)).map((rule) => ({ rule, want: wantedValue(rule) }));
  return (tx) => {
    const values = new Map<RuleField, string>();
    const have = (field: RuleField) => {
      const known = values.get(field);
      if (known !== undefined) return known;
      const value = fieldValue(field, tx);
      values.set(field, value);
      return value;
    };
    return prepared.find(({ rule, want }) => fits(rule, want, tx.amountCents, have))?.rule ?? null;
  };
}

/** Dutch error messages; empty when the rule is valid. Account and VAT code ids are checked by the service. */
export function validateBookingRule(rule: Pick<BookingRuleDef, 'priority' | 'matchValue' | 'action' | 'ledgerAccountId' | 'vatCodeId' | 'partnerId'>, words: LegalFormWords = legalFormProfile(DEFAULT_LEGAL_FORM).words, hasPartners = false, hasPrivate = true): string[] {
  const errors: string[] = [];
  if (!rule.matchValue.trim()) errors.push('Vul in waarop de regel moet passen.');
  if (!Number.isSafeInteger(rule.priority) || rule.priority < 0 || rule.priority > 10000) errors.push('De prioriteit is een geheel getal van 0 tot en met 10000.');
  if (rule.action === 'book' && !rule.ledgerAccountId) errors.push('Kies de grootboekrekening.');
  if (rule.action === 'private' && (!hasPrivate || rule.ledgerAccountId || rule.vatCodeId)) errors.push(words.privateRuleHint);
  if (hasPartners && rule.action === 'private' && !rule.partnerId) errors.push('Kies de vennoot.');
  if (rule.partnerId && (!hasPartners || rule.action !== 'private')) errors.push(hasPartners ? 'Een vennoot hoort alleen bij een privéregel.' : 'Een vennoot opgeven kan alleen bij een vof of maatschap.');
  return errors;
}
