import { describe, expect, it } from 'vitest';
import { validateBookingRule } from './booking-rules';
import { isBalanced } from './journal';
import { SHARED_CHART } from './ledger-chart';
import { type ExistingAccount, type LegalFormProfile, chartOf, closesAtYearEnd, equityCodes, legalFormProfile, ownEquityToChange, planEquityAccounts } from './legal-form-profiles';
import { SUPPORTED_LEGAL_FORMS } from './legal-forms';
import { STANDARD_CHART } from './seed-data';
import { buildYearClosing } from './vat-closing';

const SOLE = legalFormProfile('sole_proprietorship');
/** An invented legal form, only here: capital that stays, and no owner to book private payments on. */
const OTHER: LegalFormProfile = {
  ...SOLE,
  equityAccounts: [
    { code: '0500', name: 'Aandelenkapitaal', type: 'equity', systemRole: null, defaultVatCode: null, closesAtYearEnd: false },
    { code: '0510', name: 'Overige reserves', type: 'equity', systemRole: 'equity', defaultVatCode: null, closesAtYearEnd: false },
  ],
  ownEquityClosesAtYearEnd: false,
  privateBooking: null,
};
const existing = (profile: LegalFormProfile | null): ExistingAccount[] => (profile ? chartOf(profile) : SHARED_CHART).map((a) => ({ id: `id-${a.code}`, code: a.code, type: a.type, systemRole: a.systemRole, closesAtYearEnd: a.closesAtYearEnd }));
const own = (code: string, over: Partial<ExistingAccount> = {}): ExistingAccount => ({ id: `own-${code}`, code, type: 'equity', systemRole: null, closesAtYearEnd: true, ...over });

describe.each(SUPPORTED_LEGAL_FORMS)('the profile of %s', (form) => {
  const p = legalFormProfile(form);
  it('has one account for the result, that stays, and accounts for every role it uses', () => {
    expect(p.equityAccounts.filter((a) => a.systemRole === 'equity')).toMatchObject([{ closesAtYearEnd: false }]);
    expect(p.equityAccounts.every((a) => a.type === 'equity')).toBe(true);
    const roles = p.equityAccounts.map((a) => a.systemRole);
    if (p.privateBooking) for (const r of Object.values(p.privateBooking)) expect(roles).toContain(r);
    const codes = chartOf(p).map((a) => a.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const [, code] of [...p.xafEquity.rgs, ...p.xafEquity.names]) expect(p.equityAccounts.map((a) => a.code)).toContain(code);
  });
});

describe('the chart of the eenmanszaak', () => {
  it('is the shared part plus the four equity accounts, by code', () => {
    expect(SHARED_CHART.some((a) => a.type === 'equity')).toBe(false);
    expect(STANDARD_CHART).toHaveLength(41);
    expect(STANDARD_CHART.map((a) => a.code)).toEqual(STANDARD_CHART.map((a) => a.code).toSorted());
    expect(STANDARD_CHART.filter((a) => a.type === 'equity').map((a) => [a.code, a.name, a.systemRole, a.closesAtYearEnd])).toEqual([
      ['0500', 'Eigen vermogen', 'equity', false],
      ['0510', 'Privéstortingen', 'private_deposits', true],
      ['0520', 'Privé-opnamen', 'private_withdrawals', true],
      ['0530', 'Privé: inkomstenbelasting en Zvw', null, true],
    ]);
  });

  it('closes what B32 closes: revenue, expenses and all equity but Eigen vermogen', () => {
    for (const a of STANDARD_CHART) expect([a.code, a.closesAtYearEnd]).toEqual([a.code, a.type === 'revenue' || a.type === 'expense' || (a.type === 'equity' && a.systemRole !== 'equity')]);
    expect((['asset', 'liability', 'equity', 'revenue', 'expense'] as const).map((t) => closesAtYearEnd(SOLE, t))).toEqual([false, false, true, true, true]);
    expect(closesAtYearEnd(OTHER, 'equity')).toBe(false);
  });
});

describe('planEquityAccounts', () => {
  const plan = (chosen: LegalFormProfile, accounts: ExistingAccount[], booked = false) => {
    const r = planEquityAccounts({ chosen, previous: SOLE, existing: accounts, booked });
    return { add: r.add.map((a) => [a.code, a.systemRole]), archive: r.archive.map((a) => a.code) };
  };

  it('adds the equity part to a new administration', () => {
    expect(plan(SOLE, existing(null))).toEqual({ add: [['0500', 'equity'], ['0510', 'private_deposits'], ['0520', 'private_withdrawals'], ['0530', null]], archive: [] });
  });

  it('changes nothing when the whole chart is there, with or without bookings and own accounts', () => {
    for (const booked of [false, true]) expect(plan(SOLE, [...existing(SOLE), own('0540')], booked)).toEqual({ add: [], archive: [] });
  });

  it('archives the unused equity part for another legal form and keeps own accounts', () => {
    expect(plan(OTHER, [...existing(SOLE), own('0540')])).toEqual({ add: [['0501', null], ['0511', 'equity']], archive: ['0500', '0510', '0520', '0530'] });
  });

  it('changes nothing once something is booked, also when the owner deleted an account', () => {
    expect(plan(OTHER, existing(SOLE), true)).toEqual({ add: [], archive: [] });
    const without = existing(SOLE).filter((a) => a.code !== '0530');
    expect(plan(SOLE, without, true)).toEqual({ add: [], archive: [] });
    expect(plan(SOLE, without)).toEqual({ add: [['0530', null]], archive: [] });
  });

  it('takes the next free code when the user has an account with that code', () => {
    expect(plan(SOLE, [...existing(null), own('0510'), own('0511')]).add).toEqual([['0500', 'equity'], ['0512', 'private_deposits'], ['0520', 'private_withdrawals'], ['0530', null]]);
  });
});

describe('ownEquityToChange', () => {
  const change = (chosen: LegalFormProfile, accounts: ExistingAccount[], booked = false) => ownEquityToChange({ chosen, previous: SOLE, existing: accounts, booked }).map((a) => a.code);

  it('is every equity account of the user that closes differently in the chosen legal form', () => {
    expect(change(OTHER, [...existing(SOLE), own('0540'), own('0550', { closesAtYearEnd: false })])).toEqual(['0540']);
    expect(change(SOLE, [...existing(SOLE), own('0540'), own('0550', { closesAtYearEnd: false })])).toEqual(['0550']);
  });

  it('leaves standard accounts, other types and a booked administration alone', () => {
    expect(change(OTHER, [...existing(SOLE), own('4999', { type: 'expense' })])).toEqual([]);
    expect(change(SOLE, [...existing(SOLE), own('0540')])).toEqual([]);
    expect(change(OTHER, [...existing(SOLE), own('0540')], true)).toEqual([]);
  });
});

describe('equityCodes', () => {
  const row = (code: string, name: string, type: string, systemRole: string | null = null) => ({ code, name, type, systemRole });
  it('is the standard code in the standard chart, also after renaming', () => {
    expect([...equityCodes(SOLE, STANDARD_CHART)]).toEqual(['0500', '0510', '0520', '0530'].map((c) => [c, c]));
    expect(equityCodes(SOLE, [row('0530', 'Inkomstenbelasting', 'equity')])).toEqual(new Map([['0530', '0530']]));
  });
  it('follows the role or the name when an own account has the standard code', () => {
    const chart = [row('0500', 'Mijn machine', 'asset'), row('0501', 'Eigen vermogen', 'equity', 'equity'), row('0530', 'Reserve', 'equity'), row('0531', 'Privé: inkomstenbelasting en Zvw', 'equity')];
    expect(equityCodes(SOLE, chart)).toEqual(new Map([['0500', '0501'], ['0530', '0531']]));
    expect(equityCodes(SOLE, [row('0530', 'Machine', 'asset')]).size).toBe(0);
  });
});

describe('closing a year with equity that stays', () => {
  it('leaves that account alone and moves the rest to the account with the role equity', () => {
    const r = buildYearClosing({
      equityAccountId: 'reserves',
      closingLine: 'Resultaat naar overige reserves',
      balances: [
        { accountId: 'capital', type: 'equity', systemRole: null, closesAtYearEnd: false, balanceCents: -10000 },
        { accountId: 'reserves', type: 'equity', systemRole: 'equity', closesAtYearEnd: false, balanceCents: -500 },
        { accountId: 'dividend', type: 'equity', systemRole: null, closesAtYearEnd: true, balanceCents: 300 },
        { accountId: 'revenue', type: 'revenue', systemRole: null, closesAtYearEnd: true, balanceCents: -2000 },
        { accountId: 'bank', type: 'asset', systemRole: 'bank', closesAtYearEnd: false, balanceCents: 12200 },
      ],
    });
    expect(r).toMatchObject({ resultCents: 2000, privateCents: 300 });
    expect(r.lines).toEqual([
      { accountId: 'dividend', amountCents: -300, description: 'Afsluiting boekjaar' },
      { accountId: 'revenue', amountCents: 2000, description: 'Afsluiting boekjaar' },
      { accountId: 'reserves', amountCents: -1700, description: 'Resultaat naar overige reserves' },
    ]);
    expect(isBalanced(r.lines)).toBe(true);
  });
});

it('the hint for a private rule comes from the profile', () => {
  const rule = { name: 'x', priority: 1, matchField: 'description', matchOperator: 'contains', matchValue: 'x', direction: 'any', action: 'private', ledgerAccountId: 'a', vatCodeId: null, isActive: true } as never;
  expect(validateBookingRule(rule)).toContain(SOLE.words.privateRuleHint);
  expect(validateBookingRule(rule, { ...SOLE.words, privateRuleHint: 'Anders' })).toContain('Anders');
});
