import { describe, expect, it } from 'vitest';
import { BankBookingError, buildBankBookingEntry } from './bank-booking';
import { validateBookingRule } from './booking-rules';
import { foundationAccountsDates } from './company-notices';
import { chartOf, legalFormProfile, ownerBooking, planEquityAccounts, appropriatesResult } from './legal-form-profiles';
import { SUPPORTED_LEGAL_FORMS } from './legal-forms';
import { ManualEntryError, buildManualEntryLines } from './manual-entry';
import { STANDARD_CHART } from './seed-data';
import { buildYearClosing } from './vat-closing';
import { type XafFile, suggestAccountMapping } from './xaf';

const P = legalFormProfile('foundation_or_association');
const chart = chartOf(P);

describe('the profile of a stichting or vereniging', () => {
  it('has equity that stays, and nothing private or of an owner', () => {
    expect(P.equityAccounts.map((a) => [a.code, a.name, a.systemRole, a.closesAtYearEnd])).toEqual([
      ['0800', 'Vrij vermogen', 'equity', false],
      ['0810', 'Bestemmingsreserves', null, false],
      ['0820', 'Bestemmingsfondsen', null, false],
    ]);
    expect(P.ownEquityClosesAtYearEnd).toBe(false);
    expect([ownerBooking(P), P.hasPartners, appropriatesResult(P)]).toEqual([null, false, false]);
    expect(chart.filter((a) => /priv|aandeelhouder|vennoot/i.test(a.name))).toEqual([]);
  });

  it('has its own income, costs and a debt for what people paid in advance', () => {
    expect(P.otherAccounts.map((a) => [a.code, a.name, a.type, a.systemRole])).toEqual([
      ['1650', 'Terug te betalen voorgeschoten bedragen', 'liability', 'advances_payable'],
      ['4750', 'Kosten van activiteiten', 'expense', null],
      ['8200', 'Contributies', 'revenue', null],
      ['8210', 'Giften en donaties', 'revenue', null],
      ['8220', 'Subsidies', 'revenue', null],
      ['8230', 'Opbrengst van activiteiten', 'revenue', null],
    ]);
  });

  it('is the only form with advances and with a staat van baten en lasten', () => {
    for (const form of SUPPORTED_LEGAL_FORMS) {
      const p = legalFormProfile(form);
      const own = form === 'foundation_or_association';
      expect(p.advancesAccount, form).toBe(own ? 'advances_payable' : null);
      expect(p.words.result.statement, form).toBe(own ? 'Staat van baten en lasten' : 'Winst-en-verliesrekening');
      expect(chartOf(p).some((a) => a.systemRole === 'advances_payable'), form).toBe(own);
    }
  });

  it('adds its part and archives the unused equity of the default chart', () => {
    const plan = planEquityAccounts({
      chosen: P, previous: legalFormProfile('sole_proprietorship'), booked: false,
      existing: STANDARD_CHART.map((a) => ({ id: a.code, code: a.code, type: a.type, systemRole: a.systemRole, closesAtYearEnd: a.closesAtYearEnd })),
    });
    expect(plan.add.map((a) => a.code)).toEqual([...P.otherAccounts, ...P.equityAccounts].map((a) => a.code));
    expect(plan.archive.map((a) => a.code)).toEqual(['0500', '0510', '0520', '0530']);
  });
});

it('closing a year brings the result to the free equity and leaves reserves and funds', () => {
  const r = buildYearClosing({
    equityAccountId: '0800', closingLine: P.words.closingLine,
    balances: [
      ...P.equityAccounts.map((a, i) => ({ accountId: a.code, type: a.type, systemRole: a.systemRole, closesAtYearEnd: a.closesAtYearEnd, balanceCents: [150000, -100000, -50000][i]! })),
      { accountId: '8210', type: 'revenue', systemRole: null, closesAtYearEnd: true, balanceCents: -775000 },
      { accountId: '4750', type: 'expense', systemRole: null, closesAtYearEnd: true, balanceCents: 77480 },
    ],
  });
  expect(r).toMatchObject({ resultCents: 697520, privateCents: 0 });
  expect(r.lines.map((l) => [l.accountId, l.amountCents])).toEqual([['8210', 775000], ['4750', -77480], ['0800', -697520]]);
});

describe('no private booking', () => {
  const rule = { priority: 1, matchValue: 'x', action: 'private' as const, ledgerAccountId: null, vatCodeId: null };
  it('in a booking rule', () => {
    expect(validateBookingRule(rule, P.words, false, false)).toEqual(['Een stichting of vereniging heeft geen privé. Kies een grootboekrekening.']);
    expect(validateBookingRule({ ...rule, action: 'book', ledgerAccountId: 'a' }, P.words, false, false)).toEqual([]);
    expect(validateBookingRule(rule)).toEqual([]);
  });
});

describe('paying back what somebody paid in advance', () => {
  const accounts = { vatPayable: 'p', vatReceivable: 'r', vatSettlement: 's', transfers: 't' };
  const book = (amountCents: number, openCents: number) => buildBankBookingEntry({ amountCents, bankAccountId: 'bank', booking: { type: 'repay_advance', accountId: '1650', openCents }, codes: new Map(), accounts });
  it('takes the payment off the debt, in full or in part', () => {
    expect(book(-3630, 3630)).toMatchObject([{ accountId: 'bank', amountCents: -3630 }, { accountId: '1650', amountCents: 3630 }]);
    expect(book(-2000, 3630)).toMatchObject([{ accountId: 'bank', amountCents: -2000 }, { accountId: '1650', amountCents: 2000 }]);
  });
  it('refuses a receipt, and more than is owed', () => {
    expect(() => book(3630, 3630)).toThrow(BankBookingError);
    expect(() => book(-3631, 3630)).toThrow(/36,30/);
    expect(() => book(-1, 0)).toThrow(BankBookingError);
  });
});

describe('a memoriaal', () => {
  const debt = { id: '1650', type: 'liability', systemRole: 'advances_payable' };
  const cost = { id: '4750', type: 'expense', systemRole: null };
  it('carries the person on the line of the debt, and nowhere else', () => {
    const lines = buildManualEntryLines([{ account: cost, amountCents: 5000 }, { account: debt, amountCents: -5000, contactId: 'hanna' }]);
    expect(lines.map((l) => [l.accountId, l.amountCents, l.contactId ?? null])).toEqual([['4750', 5000, null], ['1650', -5000, 'hanna']]);
    expect(() => buildManualEntryLines([{ account: cost, amountCents: 5000, contactId: 'hanna' }, { account: debt, amountCents: -5000, contactId: 'hanna' }])).toThrow(expect.objectContaining({ code: 'contact_on_wrong_account', line: 0 }) as ManualEntryError);
  });
});

it('the annual documents are due six months after the year', () => {
  expect(foundationAccountsDates(2024)).toEqual({ prepareBy: '2025-06-30' });
});

describe('the auditfile of a stichting or vereniging', () => {
  const file = (accounts: { id: string; description: string; rgsCode?: string; kind?: 'balance' | 'profit_loss'; cents?: number }[]): XafFile => ({
    header: { fiscalYear: 2024, startDate: '2024-01-01', endDate: '2024-12-31', currency: 'EUR', softwareDescription: 'Ander pakket' },
    accounts: accounts.map((a) => ({ id: a.id, description: a.description, rgsCode: a.rgsCode ?? null, kind: a.kind ?? 'balance' })),
    transactions: [{ journalId: 'M', id: '1', description: 'x', date: '2024-05-01', lines: accounts.map((a) => ({ accountId: a.id, amountCents: a.cents ?? -100, description: '' })) }],
    opening: null, relations: [], vatCodes: [], journals: [],
  }) as unknown as XafFile;
  const map = (a: Parameters<typeof file>[0][number], profile = P) => suggestAccountMapping(file([a]), chartOf(profile), profile).get(a.id);

  it('follows every RGS rule, to an account of the right kind', () => {
    const type = new Map(chart.map((a) => [a.code, a.type]));
    for (const [rgs, code] of [...P.xafEquity.rgs, ...P.xafOther.rgs]) {
      const kind = ['revenue', 'expense'].includes(type.get(code)!) ? 'profit_loss' : 'balance';
      expect(rgs.startsWith(kind === 'balance' ? 'B' : 'W'), rgs).toBe(true);
      expect(map({ id: '77', description: 'Iets', rgsCode: rgs, kind }), rgs).toEqual({ kind: 'existing', code });
    }
  });

  it.each([
    ['Vrij besteedbaar vermogen', '0800'], ['Resultaat vorig boekjaar', '0800'], ['Bestemmingsreserve', '0810'], ['Bestemmingsfondsen', '0820'],
  ])('knows the equity account %s', (description, code) => {
    expect(map({ id: '77', description })).toEqual({ kind: 'existing', code });
  });

  it.each([['Ontvangen contributies', '8200'], ['Ontvangen giften', '8210'], ['Ontvangen subsidies', '8220']])('knows the income %s', (description, code) => {
    expect(map({ id: '77', description, kind: 'profit_loss' })).toEqual({ kind: 'existing', code });
  });

  it('does not guess at a name that can be a cost, nor at the founding capital', () => {
    expect(map({ id: '77', description: 'Contributies', kind: 'profit_loss', cents: 100 })).toMatchObject({ kind: 'new', type: 'expense' });
    expect(map({ id: '77', description: 'Contributies', kind: 'profit_loss', cents: -100 })).toMatchObject({ kind: 'new', type: 'revenue' });
    expect(map({ id: '77', description: 'Continuïteitsreserve', rgsCode: 'BEivOvrCor' })).toMatchObject({ kind: 'new', type: 'equity' });
    expect(map({ id: '77', description: 'Stichtingskapitaal', rgsCode: 'BEivSevSti' })).toMatchObject({ kind: 'new', type: 'equity' });
  });
});
