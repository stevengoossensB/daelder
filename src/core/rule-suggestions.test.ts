import { describe, expect, it } from 'vitest';
import type { BookingRuleDef } from './booking-rules';
import { type BookedLine, type BookedTransaction, type RuleBooking, bookedAs, suggestRules } from './rule-suggestions';

// BE76: counting only. All names and numbers are invented.

const IBAN = 'NL02TEST0000000055';
const hosting: RuleBooking = { action: 'book', ledgerAccountId: 'hosting', vatCodeId: 'I21', partnerId: null };
const tx = (over: Partial<BookedTransaction> = {}): BookedTransaction => ({ date: '2026-05-01', amountCents: -1210, counterpartyName: 'Cloudhost Noord', counterpartyIban: IBAN, description: 'Factuur 1', booking: hosting, ...over });
const times = (n: number, over: Partial<BookedTransaction> = {}) => Array.from({ length: n }, (_, i) => tx({ date: `2026-0${i + 1}-01`, ...over }));
const rule = (over: Partial<BookingRuleDef> = {}): BookingRuleDef => ({ id: 'r', name: 'r', priority: 100, matchField: 'counterparty_name', matchOperator: 'contains', matchValue: 'cloudhost', direction: 'any', action: 'book', ledgerAccountId: 'hosting', vatCodeId: null, isActive: true, ...over });
const found = (booked: BookedTransaction[], rules: BookingRuleDef[] = [], dismissed: Parameters<typeof suggestRules>[2] = []) => suggestRules(booked, rules, dismissed).map((s) => [s.matchField, s.matchValue, s.direction, s.count]);

describe('a suggestion', () => {
  it('has the counterparty, the direction and the booking', () => {
    expect(suggestRules(times(3), [], [])).toEqual([{ name: 'Cloudhost Noord', matchField: 'counterparty_iban', matchValue: IBAN, direction: 'out', count: 3, lastDate: '2026-03-01', ...hosting }]);
  });

  it.each([
    ['twice is not enough', times(2), []],
    ['a payment without an IBAN goes by its name', times(3, { counterpartyIban: null }), [['counterparty_name', 'Cloudhost Noord', 'out', 3]]],
    ['a name differs in case and spaces only', [...times(2, { counterpartyIban: null }), tx({ counterpartyIban: null, counterpartyName: 'CLOUDHOST  noord' })], [['counterparty_name', 'Cloudhost Noord', 'out', 3]]],
    ['nobody to go by', times(3, { counterpartyIban: null, counterpartyName: null }), []],
    ['another account once', [...times(3), tx({ booking: { ...hosting, ledgerAccountId: 'telefoon' } })], []],
    ['another VAT code once', [...times(3), tx({ booking: { ...hosting, vatCodeId: null } })], []],
    ['once matched to an invoice, or something else a rule cannot do', [...times(3), tx({ booking: null })], []],
    ['only matched to invoices', times(4, { booking: null }), []],
    ['money back is apart', [...times(3), tx({ amountCents: 500, booking: { ...hosting, ledgerAccountId: 'opbrengst' } })], [['counterparty_iban', IBAN, 'out', 3]]],
    ['two out and one in are not three', [...times(2), tx({ amountCents: 500 })], []],
    ['both directions', [...times(3), ...times(4, { amountCents: 500 })], [['counterparty_iban', IBAN, 'in', 4], ['counterparty_iban', IBAN, 'out', 3]]],
    ['private', times(3, { booking: { action: 'private', ledgerAccountId: null, vatCodeId: null, partnerId: 'p' } }), [['counterparty_iban', IBAN, 'out', 3]]],
    // One IBAN of a payment service for many shops.
    ['the IBAN of a payment service', [...times(3, { counterpartyName: 'Winkel A' }), ...times(2, { counterpartyName: 'Winkel B' })], [['counterparty_name', 'Winkel A', 'out', 3]]],
    ['the same name with and without an IBAN, each booked differently', [...times(3), ...times(3, { counterpartyIban: null, booking: { ...hosting, vatCodeId: null } })], [['counterparty_iban', IBAN, 'out', 3]]],
    ['one suggestion for a name that is also paid without its IBAN', [...times(3), tx({ counterpartyIban: null })], [['counterparty_iban', IBAN, 'out', 3]]],
    ['a name too long for a rule', times(3, { counterpartyIban: null, counterpartyName: 'x'.repeat(201) }), []],
  ])('%s', (_, booked, expected) => expect(found(booked)).toEqual(expected));

  it.each([
    ['a rule that covers it', [rule()], []],
    ['a rule that covers it and is off', [rule({ isActive: false })], []],
    ['a rule for the other direction', [rule({ direction: 'in' as const })], [['counterparty_iban', IBAN, 'out', 3]]],
    ['a rule for somebody else', [rule({ matchValue: 'bakker' })], [['counterparty_iban', IBAN, 'out', 3]]],
  ])('%s', (_, rules, expected) => expect(found(times(3), rules)).toEqual(expected));

  it('does not come back after it was dismissed, whatever the booking is now', () => {
    const dismissed = [{ matchField: 'counterparty_iban' as const, matchValue: 'nl02 test 0000 0000 55', direction: 'out' as const }];
    expect(found(times(3), [], dismissed)).toEqual([]);
    expect(found(times(5, { booking: { ...hosting, ledgerAccountId: 'telefoon' } }), [], dismissed)).toEqual([]);
    expect(found(times(3, { amountCents: 100 }), [], dismissed)).toHaveLength(1);
  });
});

describe('how a transaction was booked', () => {
  const accounts = { bank: new Set(['bank']), vat: new Set(['btw-in', 'btw-uit']), private: new Map([['prive', null], ['prive-jan', 'jan']]), other: new Set(['kruisposten', 'debiteuren']) };
  const line = (accountId: string, over: Partial<BookedLine> = {}): BookedLine => ({ accountId, vatCodeId: null, vatComponent: null, isMatched: false, ...over });
  it.each<[string, BookedLine[], RuleBooking | null]>([
    ['on an account', [line('bank'), line('huur')], { action: 'book', ledgerAccountId: 'huur', vatCodeId: null, partnerId: null }],
    ['with VAT, also partly deductible', [line('bank'), line('hosting', { vatCodeId: 'I21', vatComponent: 'base' }), line('hosting', { vatCodeId: 'I21' }), line('btw-in', { vatCodeId: 'I21', vatComponent: 'vat' })], hosting],
    ['reverse charge', [line('bank'), line('hosting', { vatCodeId: 'IEU', vatComponent: 'base' }), line('btw-in', { vatCodeId: 'IEU', vatComponent: 'vat' }), line('btw-uit', { vatCodeId: 'IEU', vatComponent: 'vat' })], { ...hosting, vatCodeId: 'IEU' }],
    ['private', [line('bank'), line('prive')], { action: 'private', ledgerAccountId: null, vatCodeId: null, partnerId: null }],
    ['private of a partner', [line('bank'), line('prive-jan')], { action: 'private', ledgerAccountId: null, vatCodeId: null, partnerId: 'jan' }],
    ['a transfer', [line('bank'), line('kruisposten')], null],
    ['matched', [line('bank'), line('debiteuren', { isMatched: true })], null],
    ['on two accounts', [line('bank'), line('huur'), line('hosting')], null],
    ['with two VAT codes', [line('bank'), line('huur', { vatCodeId: 'a' }), line('huur', { vatCodeId: 'b' })], null],
    ['straight on a VAT account', [line('bank'), line('btw-in')], null],
    ['nothing', [], null],
  ])('%s', (_, lines, expected) => expect(bookedAs(lines, accounts)).toEqual(expected));
});
