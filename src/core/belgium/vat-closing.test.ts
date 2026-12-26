import { describe, expect, it } from 'vitest';
import { isBalanced } from '../journal';
import { legalFormProfile } from '../legal-form-profiles';
import { VatClosingError, buildYearClosing } from '../vat-closing';
import { type BelgianVatClosingLine, buildBelgianVatClosing } from './vat-closing';

const ACCOUNTS = { vatPayable: 'P451', vatReceivable: 'R411', vatSettlement: 'S4512' };

/** The period's lines on the VAT accounts, as the journal holds them. */
const sale = (base: number, vat: number): BelgianVatClosingLine[] => [
  { amountCents: -base, vatRubric: '03', vatComponent: 'base', account: 'other' },
  { amountCents: -vat, vatRubric: '54', vatComponent: 'vat', account: 'vat_payable' },
];
const purchase = (vat: number): BelgianVatClosingLine[] => [{ amountCents: vat, vatRubric: '59', vatComponent: 'vat', account: 'vat_receivable' }];
const euReverse = (base: number, vat: number): BelgianVatClosingLine[] => [
  { amountCents: base, vatRubric: '88', vatComponent: 'base', account: 'other', accountCode: '612300' },
  { amountCents: -vat, vatRubric: '55', vatComponent: 'vat', account: 'vat_payable' },
  { amountCents: vat, vatRubric: '59', vatComponent: 'vat', account: 'vat_receivable' },
];
const euCredit = (base: number, vat: number): BelgianVatClosingLine[] => [
  { amountCents: -base, vatRubric: '88C', vatComponent: 'base', account: 'other', accountCode: '612300' },
  { amountCents: vat, vatRubric: '62', vatComponent: 'vat', account: 'vat_payable' },
  { amountCents: -vat, vatRubric: '62', vatComponent: 'vat', account: 'vat_receivable' },
];

describe('buildBelgianVatClosing (BE5): exact to the cent, no rounding', () => {
  it.each([
    {
      name: 'payable',
      lines: [...sale(100099, 21021), ...purchase(4201)],
      expected: [['P451', 21021], ['R411', -4201], ['S4512', -16820]],
      payable: 16820,
    },
    {
      name: 'a credit: the VAT account becomes a debit',
      lines: [...sale(10000, 2100), ...purchase(10050)],
      expected: [['P451', 2100], ['R411', -10050], ['S4512', 7950]],
      payable: -7950,
    },
    {
      name: 'reverse charge only: payable and receivable cancel',
      lines: euReverse(8050, 1691),
      expected: [['P451', 1691], ['R411', -1691]],
      payable: 0,
    },
    {
      name: 'a credit note on a reverse charge',
      lines: [...sale(10000, 2100), ...euCredit(1000, 210)],
      expected: [['P451', 1890], ['R411', 210], ['S4512', -2100]],
      payable: 2100,
    },
    {
      name: 'a credit note that makes the VAT payable a debit',
      lines: [{ amountCents: 10000, vatRubric: '49', vatComponent: 'base', account: 'other' }, { amountCents: 2100, vatRubric: '64', vatComponent: 'vat', account: 'vat_payable' }] satisfies BelgianVatClosingLine[],
      expected: [['P451', -2100], ['S4512', 2100]],
      payable: -2100,
    },
  ])('$name', ({ lines, expected, payable }) => {
    const r = buildBelgianVatClosing({ lines, accounts: ACCOUNTS });
    expect(r.lines.map((l) => [l.accountId, l.amountCents])).toEqual(expected);
    expect(r.totals.totalCents).toBe(payable);
    expect(r.payableCents).toBe(payable);
    expect(isBalanced(r.lines)).toBe(true);
    // After closing, the VAT accounts are 0 for this period's postings.
    const all = [...lines.map((l) => ({ accountId: l.account === 'vat_payable' ? 'P451' : l.account === 'vat_receivable' ? 'R411' : 'other', amountCents: l.amountCents })), ...r.lines];
    for (const acc of ['P451', 'R411']) expect(all.filter((l) => l.accountId === acc).reduce((a, l) => a + l.amountCents, 0)).toBe(0);
  });

  it('closing lines carry no VAT rubric, so the VAT lock does not block them', () => {
    const r = buildBelgianVatClosing({ lines: [...sale(10000, 2100)], accounts: ACCOUNTS });
    for (const l of r.lines) expect(l.vatRubric ?? null).toBeNull();
  });

  it('an empty quarter gives no entry', () => {
    const r = buildBelgianVatClosing({ lines: [], accounts: ACCOUNTS });
    expect(r.lines).toEqual([]);
    expect(r.payableCents).toBe(0);
  });

  it('a VAT account posting without rubric is refused: the return would not match the accounts', () => {
    const lines = [...sale(10000, 2100), { amountCents: -500, vatRubric: null, vatComponent: null, account: 'vat_payable' as const }];
    expect(() => buildBelgianVatClosing({ lines, accounts: ACCOUNTS })).toThrow(VatClosingError);
  });

  it('a VAT amount on another account is refused', () => {
    const lines = [{ amountCents: -2100, vatRubric: '54', vatComponent: 'vat', account: 'other' }, { amountCents: 2100, vatRubric: null, vatComponent: null, account: 'other' }] as const;
    expect(() => buildBelgianVatClosing({ lines, accounts: ACCOUNTS })).toThrow(/VAT accounts/);
  });
});

describe('buildYearClosing (BE7)', () => {
  /** As in the Belgian chart: a sole proprietorship closes its private accounts, a company keeps all its equity. */
  const closes = (type: string, accountId: string) => ['revenue', 'expense'].includes(type) || accountId.startsWith('P');
  const acc = (accountId: string, type: string, balanceCents: number, systemRole: string | null = null) => ({ accountId, type, systemRole, closesAtYearEnd: closes(type, accountId), balanceCents });

  it('sole proprietorship: a profit and private withdrawals go to the capital; balance sheet accounts stay', () => {
    const r = buildYearClosing({
      equityAccountId: 'E0500',
      closingLine: legalFormProfile('sole_proprietorship', 'BE').words.closingLine,
      balances: [
        acc('B1000', 'asset', 500000),
        acc('L1550', 'liability', -16700),
        acc('E0500', 'equity', -100000, 'equity'),
        acc('R8000', 'revenue', -1000000),
        acc('R8100', 'revenue', -400000),
        acc('K4210', 'expense', 120000),
        acc('K4910', 'expense', -120, 'payment_differences'),
        acc('P0510', 'equity', -50000, 'private_deposits'),
        acc('P0520', 'equity', 300000, 'private_withdrawals'),
        acc('P0530', 'equity', 80000),
        acc('Z4900', 'expense', 0),
      ],
    });
    expect(r.resultCents).toBe(1280120);
    expect(r.privateCents).toBe(330000);
    expect(r.lines).toEqual([
      { accountId: 'R8000', amountCents: 1000000, description: 'Afsluiting boekjaar' },
      { accountId: 'R8100', amountCents: 400000, description: 'Afsluiting boekjaar' },
      { accountId: 'K4210', amountCents: -120000, description: 'Afsluiting boekjaar' },
      { accountId: 'K4910', amountCents: 120, description: 'Afsluiting boekjaar' },
      { accountId: 'P0510', amountCents: 50000, description: 'Afsluiting boekjaar' },
      { accountId: 'P0520', amountCents: -300000, description: 'Afsluiting boekjaar' },
      { accountId: 'P0530', amountCents: -80000, description: 'Afsluiting boekjaar' },
      { accountId: 'E0500', amountCents: -950120, description: 'Resultaat en privé naar kapitaal' },
    ]);
    expect(isBalanced(r.lines)).toBe(true);
  });

  it('a loss debits equity', () => {
    const r = buildYearClosing({ equityAccountId: 'E', balances: [acc('R', 'revenue', -10000), acc('K', 'expense', 25000)] });
    expect(r.resultCents).toBe(-15000);
    expect(r.lines.at(-1)).toMatchObject({ accountId: 'E', amountCents: 15000 });
  });

  it('a result of exactly 0 with balances still closes the accounts', () => {
    const r = buildYearClosing({ equityAccountId: 'E', balances: [acc('R', 'revenue', -10000), acc('K', 'expense', 10000)] });
    expect(r.lines.map((l) => l.accountId)).toEqual(['R', 'K']);
    expect(isBalanced(r.lines)).toBe(true);
  });

  it('nothing to close gives no entry', () => {
    expect(buildYearClosing({ equityAccountId: 'E', balances: [acc('B', 'asset', 100), acc('L', 'liability', -100)] }).lines).toEqual([]);
  });

  it('company: only the result moves; capital and reserves stay (BE7)', () => {
    const r = buildYearClosing({
      equityAccountId: 'E140',
      balances: [acc('E100', 'equity', -1860000), acc('E130', 'equity', -10000), acc('E140', 'equity', -500000, 'equity'), acc('L4891', 'liability', -7500, 'shareholder_current_account'), acc('R700', 'revenue', -100000), acc('K61', 'expense', 40000)],
    });
    expect(r.lines.map((l) => [l.accountId, l.amountCents])).toEqual([['R700', 100000], ['K61', -40000], ['E140', -60000]]);
    expect(r).toMatchObject({ resultCents: 60000, privateCents: 0 });
  });
});
