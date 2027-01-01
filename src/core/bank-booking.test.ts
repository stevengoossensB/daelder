import { describe, expect, it } from 'vitest';
import { BankBookingError, type BankBookingAccounts, allocatePayment, bankBookingWarnings, buildBankBookingEntry, directCodeRefusal } from './bank-booking';
import { isBalanced } from './journal';
import { STANDARD_VAT_CODES } from './seed-data';
import { vatCodeMap } from './vat';

const codes = vatCodeMap(STANDARD_VAT_CODES);
const accounts: BankBookingAccounts = {
  vatPayable: 'BTW_TB',
  vatReceivable: 'BTW_TV',
  vatSettlement: 'BTW_AFDR',
  privateDeposits: 'PRIVE_ST',
  privateWithdrawals: 'PRIVE_OP',
  transfers: 'KRUIS',
};
const rows = (lines: { accountId: string; amountCents: number; vatRubric?: string | null; vatComponent?: string | null; itemKey?: string }[]) =>
  lines.map((l) => [l.accountId, l.amountCents, l.vatRubric ?? null, l.vatComponent ?? null, l.itemKey ?? null]);

describe('allocatePayment', () => {
  it.each([
    ['exact payment of one item', 12100, [['a', 12100]], 'leave_open', [['a', 12100]], 0],
    ['exact payment of two items', 17100, [['a', 12100], ['b', 5000]], 'leave_open', [['a', 12100], ['b', 5000]], 0],
    ['partial payment, rest stays open, in the given order', 13000, [['a', 12100], ['b', 5000]], 'leave_open', [['a', 12100], ['b', 900]], 0],
    ['partial payment of one item', 5000, [['a', 12100]], 'leave_open', [['a', 5000]], 0],
    ['underpayment written off as payment difference', 12000, [['a', 12100]], 'payment_difference', [['a', 12100]], -100],
    ['overpayment as payment difference', 12200, [['a', 12100]], 'payment_difference', [['a', 12100]], 100],
    ['fx difference on a purchase paid in euro', -12350, [['p', -12100]], 'fx_difference', [['p', -12100]], -250],
    ['purchase paid exactly', -2420, [['p', -2420]], 'leave_open', [['p', -2420]], 0],
    ['invoice and credit note netted', 10000, [['a', 12100], ['c', -2100]], 'leave_open', [['a', 12100], ['c', -2100]], 0],
    ['invoice and credit note, partial: credit note first', 5000, [['a', 12100], ['c', -2100]], 'leave_open', [['a', 7100], ['c', -2100]], 0],
  ] as const)('%s', (_n, amount, items, handling, allocations, difference) => {
    const r = allocatePayment(amount, items.map(([key, openCents]) => ({ key, openCents })), handling);
    expect(r.allocations.map((a) => [a.key, a.amountCents])).toEqual(allocations);
    expect(r.differenceCents).toBe(difference);
    expect(r.allocations.reduce((s, a) => s + a.amountCents, 0) + r.differenceCents).toBe(amount);
  });

  it.each([
    ['overpayment left open', 13000, [['a', 12100]], 'leave_open', /meer betaald/],
    ['payment in the other direction', -12100, [['a', 12100]], 'leave_open', /richting/],
    ['no items', 100, [], 'leave_open', /Kies/],
    ['the same item twice', 100, [['a', 50], ['a', 50]], 'leave_open', /twee keer/],
    ['an item without open amount', 100, [['a', 0]], 'leave_open', /niets open/],
    ['items netting to zero', 100, [['a', 100], ['c', -100]], 'leave_open', /richting/],
  ] as const)('refuses %s', (_n, amount, items, handling, message) => {
    expect(() => allocatePayment(amount, items.map(([key, openCents]) => ({ key, openCents })), handling)).toThrow(BankBookingError);
    expect(() => allocatePayment(amount, items.map(([key, openCents]) => ({ key, openCents })), handling)).toThrow(message);
  });
});

describe('buildBankBookingEntry: a journal entry for every booking type (PLAN.md 7)', () => {
  it('match: received payment of a sales invoice. D Bank; C Debtors', () => {
    const e = buildBankBookingEntry({ amountCents: 12100, bankAccountId: 'BANK', codes, accounts, booking: { type: 'match', allocations: [{ key: 'inv', accountId: 'DEB', amountCents: 12100 }] } });
    expect(rows(e)).toEqual([['BANK', 12100, null, null, null], ['DEB', -12100, null, null, 'inv']]);
  });

  it('match: paid purchase document. D Creditors; C Bank', () => {
    const e = buildBankBookingEntry({ amountCents: -2420, bankAccountId: 'BANK', codes, accounts, booking: { type: 'match', allocations: [{ key: 'p', accountId: 'CRED', amountCents: -2420 }] } });
    expect(rows(e)).toEqual([['BANK', -2420, null, null, null], ['CRED', 2420, null, null, 'p']]);
  });

  it('match with a payment difference: the difference on the difference account', () => {
    const e = buildBankBookingEntry({
      amountCents: 12000,
      bankAccountId: 'BANK',
      codes,
      accounts,
      booking: { type: 'match', allocations: [{ key: 'inv', accountId: 'DEB', amountCents: 12100 }], difference: { accountId: 'BETVERSCH', amountCents: -100 } },
    });
    expect(rows(e)).toEqual([['BANK', 12000, null, null, null], ['DEB', -12100, null, null, 'inv'], ['BETVERSCH', 100, null, null, null]]);
  });

  it('match with two items and a credit note keeps one line per item', () => {
    const e = buildBankBookingEntry({
      amountCents: 10000,
      bankAccountId: 'BANK',
      codes,
      accounts,
      booking: { type: 'match', allocations: [{ key: 'a', accountId: 'DEB', amountCents: 12100 }, { key: 'c', accountId: 'DEB', amountCents: -2100 }] },
    });
    expect(rows(e)).toEqual([['BANK', 10000, null, null, null], ['DEB', -12100, null, null, 'a'], ['DEB', 2100, null, null, 'c']]);
  });

  it('direct with I21: 121 gross paid. D Expense 100; D VAT receivable 21 (5b); C Bank 121', () => {
    const e = buildBankBookingEntry({ amountCents: -12100, bankAccountId: 'BANK', codes, accounts, booking: { type: 'direct', accountId: 'KOST', vatCode: 'I21' } });
    expect(rows(e)).toEqual([['BANK', -12100, null, null, null], ['KOST', 10000, null, null, null], ['BTW_TV', 2100, '5b', 'vat', null]]);
  });

  it('direct with IGEEN: the gross amount on the expense account', () => {
    const e = buildBankBookingEntry({ amountCents: -1195, bankAccountId: 'BANK', codes, accounts, booking: { type: 'direct', accountId: 'BANKKOSTEN', vatCode: 'IGEEN' } });
    expect(rows(e)).toEqual([['BANK', -1195, null, null, null], ['BANKKOSTEN', 1195, null, null, null]]);
  });

  it('direct with IBEUD (service from outside the EU): base 100, VAT 21 self-assessed in 4a and 5b', () => {
    const e = buildBankBookingEntry({ amountCents: -10000, bankAccountId: 'BANK', codes, accounts, booking: { type: 'direct', accountId: 'SOFTWARE', vatCode: 'IBEUD' } });
    expect(rows(e)).toEqual([
      ['BANK', -10000, null, null, null],
      ['SOFTWARE', 10000, '4a', 'base', null],
      ['BTW_TV', 2100, '5b', 'vat', null],
      ['BTW_TB', -2100, '4a', 'vat', null],
    ]);
  });

  it.each([
    ['IVERL (domestic reverse charge)', 'IVERL', -10000, [['K', 10000, '2a', 'base'], ['BTW_TV', 2100, '5b', 'vat'], ['BTW_TB', -2100, '2a', 'vat']]],
    ['IEUD (EU service)', 'IEUD', -10000, [['K', 10000, '4b', 'base'], ['BTW_TV', 2100, '5b', 'vat'], ['BTW_TB', -2100, '4b', 'vat']]],
    ['IEUG (EU goods)', 'IEUG', -10000, [['K', 10000, '4b', 'base'], ['BTW_TV', 2100, '5b', 'vat'], ['BTW_TB', -2100, '4b', 'vat']]],
    ['I9', 'I9', -10900, [['K', 10000, null, null], ['BTW_TV', 900, '5b', 'vat']]],
    ['V9', 'V9', 10900, [['K', -10000, '1b', 'base'], ['BTW_TB', -900, '1b', 'vat']]],
    ['V0', 'V0', 10000, [['K', -10000, '1e', 'base']]],
    ['VVERL', 'VVERL', 10000, [['K', -10000, '1e', 'base']]],
    ['VEUD (EU service, 3b)', 'VEUD', 10000, [['K', -10000, '3b', 'base']]],
    ['VVRIJ (exempt: no rubric)', 'VVRIJ', 10000, [['K', -10000, null, null]]],
  ] as const)('direct with %s: lines and rubrics', (_n, vatCode, amount, expected) => {
    const e = buildBankBookingEntry({ amountCents: amount, bankAccountId: 'BANK', codes, accounts, booking: { type: 'direct', accountId: 'K', vatCode } });
    expect(rows(e)).toEqual([['BANK', amount, null, null, null], ...expected.map(([a, v, r, c]) => [a, v, r, c, null])]);
  });

  it('direct with V21: 121 received. D Bank; C Revenue 100 (1a); C VAT payable 21 (1a)', () => {
    const e = buildBankBookingEntry({ amountCents: 12100, bankAccountId: 'BANK', codes, accounts, booking: { type: 'direct', accountId: 'OMZET', vatCode: 'V21' } });
    expect(rows(e)).toEqual([['BANK', 12100, null, null, null], ['OMZET', -10000, '1a', 'base', null], ['BTW_TB', -2100, '1a', 'vat', null]]);
  });

  it('direct without VAT code on a balance sheet account', () => {
    const e = buildBankBookingEntry({ amountCents: -50000, bankAccountId: 'BANK', codes, accounts, booking: { type: 'direct', accountId: 'LENING', vatCode: null } });
    expect(rows(e)).toEqual([['BANK', -50000, null, null, null], ['LENING', 50000, null, null, null]]);
  });

  it.each([
    ['private withdrawal', -5000, 'PRIVE_OP'],
    ['private deposit', 5000, 'PRIVE_ST'],
  ])('private: %s', (_n, amount, account) => {
    const e = buildBankBookingEntry({ amountCents: amount, bankAccountId: 'BANK', codes, accounts, booking: { type: 'private' } });
    expect(rows(e)).toEqual([['BANK', amount, null, null, null], [account, -amount, null, null, null]]);
  });

  it.each([-25000, 25000])('transfer between own accounts goes through Kruisposten (%i)', (amount) => {
    const e = buildBankBookingEntry({ amountCents: amount, bankAccountId: 'BANK', codes, accounts, booking: { type: 'transfer' } });
    expect(rows(e)).toEqual([['BANK', amount, null, null, null], ['KRUIS', -amount, null, null, null]]);
  });

  it.each([-31200, 4000])('VAT payment or refund on Btw-afdracht (%i), without a rubric', (amount) => {
    const e = buildBankBookingEntry({ amountCents: amount, bankAccountId: 'BANK', codes, accounts, booking: { type: 'vat_payment' } });
    expect(rows(e)).toEqual([['BANK', amount, null, null, null], ['BTW_AFDR', -amount, null, null, null]]);
  });

  it('every entry is balanced, for amounts on the rounding edge', () => {
    for (const amount of [-1, -5, -12101, 7, 99999]) {
      for (const vatCode of ['I21', 'I9', 'IGEEN', 'IEUD', 'IBEUD']) {
        if (amount > 0) continue;
        expect(isBalanced(buildBankBookingEntry({ amountCents: amount, bankAccountId: 'B', codes, accounts, booking: { type: 'direct', accountId: 'K', vatCode } }))).toBe(true);
      }
      for (const vatCode of ['V21', 'V9', 'V0']) {
        if (amount < 0) continue;
        expect(isBalanced(buildBankBookingEntry({ amountCents: amount, bankAccountId: 'B', codes, accounts, booking: { type: 'direct', accountId: 'K', vatCode } }))).toBe(true);
      }
    }
  });

  it('a refund booked with the purchase code is the mirror image of the payment', () => {
    const paid = buildBankBookingEntry({ amountCents: -12100, bankAccountId: 'BANK', codes, accounts, booking: { type: 'direct', accountId: 'KOST', vatCode: 'I21' } });
    const refund = buildBankBookingEntry({ amountCents: 12100, bankAccountId: 'BANK', codes, accounts, booking: { type: 'direct', accountId: 'KOST', vatCode: 'I21' } });
    expect(refund).toEqual(paid.map((l) => ({ ...l, amountCents: -l.amountCents })));
  });

  it.each([
    ['an unknown code', -100, 'X99', /Onbekende btw-code/],
    ['a zero amount', 0, 'I21', /0/],
  ])('direct booking refuses %s', (_n, amount, vatCode, message) => {
    expect(() => buildBankBookingEntry({ amountCents: amount, bankAccountId: 'B', codes, accounts, booking: { type: 'direct', accountId: 'K', vatCode } })).toThrow(message);
  });

  it('match lines must add up to the bank amount', () => {
    expect(() =>
      buildBankBookingEntry({ amountCents: 100, bankAccountId: 'B', codes, accounts, booking: { type: 'match', allocations: [{ key: 'a', accountId: 'DEB', amountCents: 90 }] } }),
    ).toThrow(BankBookingError);
  });
});

describe('directCodeRefusal (B245)', () => {
  it('refuses every sales code that asks the VAT id of the customer, and says what to do', () => {
    expect(STANDARD_VAT_CODES.filter((c) => directCodeRefusal(c, 'any')).map((c) => c.code)).toEqual(['VVERL', 'VEUD']);
    const message = directCodeRefusal(codes.get('VEUD')!, 'in')!;
    expect(message).toContain('VEUD');
    expect(message).toContain('btw-id van de klant');
    expect(message).toMatch(/Maak een verkoopfactuur voor deze klant en koppel de transactie daaraan\.$/);
  });

  it('money that goes back to the customer needs a credit invoice, and a rule for both names both', () => {
    const out = directCodeRefusal(codes.get('VEUD')!, 'out')!;
    expect(out).toMatch(/btw-id van de klant.*Maak een creditfactuur voor deze klant en koppel de transactie daaraan\.$/);
    expect(out).not.toContain('verkoopfactuur');
    expect(directCodeRefusal(codes.get('VEUD')!, 'any')).toMatch(/Maak een verkoopfactuur voor deze klant, of een creditfactuur als je geld terugbetaalt, en koppel/);
    expect(directCodeRefusal(codes.get('V21')!, 'out')).toBeNull();
  });

  it('also a code of the user, and rubric 3b without the question for a VAT id', () => {
    expect(directCodeRefusal({ ...codes.get('V21')!, code: 'EIGEN', requiresCustomerVatId: true }, 'in')).toContain('EIGEN');
    expect(directCodeRefusal({ ...codes.get('VEUD')!, requiresCustomerVatId: false }, 'in')).not.toBeNull();
  });
});

describe('bankBookingWarnings', () => {
  it('a service with the VAT on the delivery date: says in which quarter the VAT counts now (B245)', () => {
    const message = (vatCode: string) => bankBookingWarnings({ type: 'direct', vatCode, codes })[0]!.message;
    for (const [code, rubrics] of [['IEUD', 'rubriek 4b en 5b'], ['IBEUD', 'rubriek 4a en 5b']] as const) {
      expect(message(code)).toContain(rubrics);
      expect(message(code)).toContain('kwartaal van de betaling');
      expect(message(code)).toMatch(/ander kwartaal geleverd.*Inkoop.*leverdatum/);
      expect(message(code)).toContain('alleen aftrekbaar met een factuur');
    }
    // Goods from the EU and Dutch reverse charge follow the invoice date.
    for (const code of ['I21', 'IEUG', 'IVERL']) expect(message(code)).not.toContain('kwartaal van de betaling');
    const notDeductible = vatCodeMap([{ ...codes.get('IEUD')!, code: 'EIGEN', deductionRubric: null }]);
    expect(bankBookingWarnings({ type: 'direct', vatCode: 'EIGEN', codes: notDeductible })[0]!.message).not.toContain('5b');
  });

  it.each([
    ['I21 without a document', 'I21', ['vat_without_document']],
    ['IBEUD without a document', 'IBEUD', ['vat_without_document']],
    ['V21 without an invoice', 'V21', ['revenue_without_invoice']],
    ['IGEEN: no warning', 'IGEEN', []],
    ['no VAT code: no warning', null, []],
  ] as const)('%s', (_n, vatCode, expected) => {
    expect(bankBookingWarnings({ type: 'direct', vatCode, codes }).map((w) => w.code)).toEqual(expected);
  });

  it.each([
    ['sales invoice paid less, written off', { differenceCents: -100, purchase: false }, ['sales_underpaid']],
    ['sales invoice paid more', { differenceCents: 100, purchase: false, received: true }, ['sales_overpaid']],
    ['sales credit note paid back less', { differenceCents: 100, purchase: false, received: false }, []],
    ['a difference without a cent of VAT in it', { differenceCents: -2, purchase: false }, []],
    ['one cent more', { differenceCents: -3, purchase: false }, ['sales_underpaid']],
    ['purchase paid less, written off', { differenceCents: 100, purchase: true }, ['purchase_underpaid']],
    ['purchase paid more (fx)', { differenceCents: -250, purchase: true }, []],
  ] as const)('payment difference: %s', (_n, writtenOff, expected) => {
    expect(bankBookingWarnings({ type: 'match', vatCode: null, codes, writtenOff }).map((w) => w.code)).toEqual(expected);
  });

  it('says when the VAT of a payment difference changes (B158)', () => {
    const message = (writtenOff: { differenceCents: number; purchase: boolean; received?: boolean }) => bankBookingWarnings({ type: 'match', vatCode: null, codes, writtenOff })[0]!.message;
    expect(message({ differenceCents: 100, purchase: true })).toContain('uiterlijk een jaar nadat je had moeten betalen');
    expect(message({ differenceCents: 100, purchase: true })).toContain('korting voor snel betalen');
    expect(message({ differenceCents: 100, purchase: false, received: true })).toContain('ook btw verschuldigd');
  });

  it('match, private, transfer and VAT payment give no warning', () => {
    for (const type of ['match', 'private', 'transfer', 'vat_payment'] as const) expect(bankBookingWarnings({ type, vatCode: null, codes })).toEqual([]);
  });
});
