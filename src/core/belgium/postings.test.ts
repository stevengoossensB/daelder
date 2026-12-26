import { describe, expect, it } from 'vitest';
import { type JournalLineDraft, isBalanced } from '../journal';
import {
  StatedVatError,
  buildBankDirectEntry,
  buildPrivateBankEntry,
  buildPrivatePaymentEntry,
  buildPurchaseEntry,
  buildSalesEntry,
  buildSettlementEntry,
} from '../postings';
import { BELGIAN_VAT_CODES } from './seed-data';
import { vatCodeMap } from '../vat';

const codes = vatCodeMap(BELGIAN_VAT_CODES);
const salesAccounts = { debtors: 'DEB', vatPayable: 'BTW_TB' };
const purchaseAccounts = { creditors: 'CRED', vatPayable: 'BTW_TB', vatReceivable: 'BTW_TV' };

type Row = [account: string, amount: number, rubric: string | null, component: string | null];
const rows = (lines: JournalLineDraft[]): Row[] =>
  lines.map((l) => [l.accountId, l.amountCents, l.vatRubric ?? null, l.vatComponent ?? null]);

describe('sales entries per VAT code, 100,00 excl. (PLAN.md paragraph 7)', () => {
  it.each<[string, Row[]]>([
    ['V21', [['DEB', 12100, null, null], ['OMZET', -10000, '03', 'base'], ['BTW_TB', -2100, '54', 'vat']]],
    ['V6', [['DEB', 10600, null, null], ['OMZET', -10000, '01', 'base'], ['BTW_TB', -600, '54', 'vat']]],
    ['V0', [['DEB', 10000, null, null], ['OMZET', -10000, '00', 'base']]],
    ['VVERL', [['DEB', 10000, null, null], ['OMZET', -10000, '45', 'base']]],
    ['VEUD', [['DEB', 10000, null, null], ['OMZET', -10000, '44', 'base']]],
    ['VVRIJ', [['DEB', 10000, null, null], ['OMZET', -10000, null, null]]],
    ['VGEEN', [['DEB', 10000, null, null], ['OMZET', -10000, null, null]]],
  ])('%s', (vatCode, expected) => {
    const entry = buildSalesEntry({ kind: 'invoice', lines: [{ accountId: 'OMZET', amountCents: 10000, vatCode }], codes, accounts: salesAccounts });
    expect(rows(entry)).toEqual(expected);
    expect(isBalanced(entry)).toBe(true);
    for (const l of entry) if (l.vatRubric) expect(l.vatCode).toBe(vatCode);
  });

  it('a credit note mirrors the amounts and uses the credit note grids (BE3)', () => {
    const lines = [
      { accountId: 'OMZET', amountCents: 1250, vatCode: 'V21' },
      { accountId: 'OMZET', amountCents: 1150, vatCode: 'V6' },
      { accountId: 'OMZET_EU', amountCents: 333, vatCode: 'VEUD' },
    ];
    const invoice = buildSalesEntry({ kind: 'invoice', lines, codes, accounts: salesAccounts });
    const credit = buildSalesEntry({ kind: 'credit_note', lines, codes, accounts: salesAccounts });
    const grid: Record<string, string> = { '03': '49', '01': '49', '44': '48', '54': '64' };
    expect(credit.map((l) => l.accountId + l.amountCents).sort()).toEqual(invoice.map((l) => l.accountId + -l.amountCents).sort());
    expect(new Set(rows(credit).map((r) => r[2]))).toEqual(new Set(rows(invoice).map((r) => (r[2] ? grid[r[2]] : null))));
    expect(isBalanced(credit)).toBe(true);
  });

  it('several rates on one invoice: VAT per code, debtors is the gross total', () => {
    const entry = buildSalesEntry({
      kind: 'invoice',
      lines: [
        { accountId: 'OMZET', amountCents: 250, vatCode: 'V21' },
        { accountId: 'OMZET', amountCents: 250, vatCode: 'V21' },
        { accountId: 'OMZET', amountCents: 250, vatCode: 'V21' },
        { accountId: 'OMZET', amountCents: 1150, vatCode: 'V6' },
      ],
      codes,
      accounts: salesAccounts,
    });
    expect(rows(entry)).toEqual([
      ['DEB', 750 + 158 + 1150 + 69, null, null],
      ['OMZET', -750, '03', 'base'],
      ['OMZET', -1150, '01', 'base'],
      ['BTW_TB', -158, '54', 'vat'],
      ['BTW_TB', -69, '54', 'vat'],
    ]);
  });

  it('rejects purchase codes on a sales document', () => {
    expect(() => buildSalesEntry({ kind: 'invoice', lines: [{ accountId: 'OMZET', amountCents: 1, vatCode: 'I21' }], codes, accounts: salesAccounts })).toThrow();
  });
});

describe('purchase entries per VAT code, 100,00 excl. (PLAN.md paragraph 7)', () => {
  it.each<[string, Row[]]>([
    ['I21', [['KOST', 10000, 'IN', 'base'], ['BTW_TV', 2100, '59', 'vat'], ['CRED', -12100, null, null]]],
    ['I6', [['KOST', 10000, 'IN', 'base'], ['BTW_TV', 600, '59', 'vat'], ['CRED', -10600, null, null]]],
    ['IGEEN', [['KOST', 10000, null, null], ['CRED', -10000, null, null]]],
    ['IVERL', [['KOST', 10000, '87', 'base'], ['BTW_TV', 2100, '59', 'vat'], ['BTW_TB', -2100, '56', 'vat'], ['CRED', -10000, null, null]]],
    ['IEUD', [['KOST', 10000, '88', 'base'], ['BTW_TV', 2100, '59', 'vat'], ['BTW_TB', -2100, '55', 'vat'], ['CRED', -10000, null, null]]],
    ['IEUG', [['KOST', 10000, '86', 'base'], ['BTW_TV', 2100, '59', 'vat'], ['BTW_TB', -2100, '55', 'vat'], ['CRED', -10000, null, null]]],
    ['IBEUD', [['KOST', 10000, '87', 'base'], ['BTW_TV', 2100, '59', 'vat'], ['BTW_TB', -2100, '56', 'vat'], ['CRED', -10000, null, null]]],
  ])('%s', (vatCode, expected) => {
    const entry = buildPurchaseEntry({ kind: 'invoice', lines: [{ accountId: 'KOST', amountCents: 10000, vatCode }], codes, accounts: purchaseAccounts });
    expect(rows(entry)).toEqual(expected);
    expect(isBalanced(entry)).toBe(true);
  });

  // The flat rate for cars (BE27): 35% of the VAT in grid 59, the rest is a cost on the same account.
  it.each<[string, number, number | undefined, Row[]]>([
    ['100,00', 10000, undefined, [['AUTO', 11365, 'IN', 'base'], ['BTW_TV', 735, '59', 'vat'], ['CRED', -12100, null, null]]],
    ['a half cent: 35% of 0,10 is 0,04', 48, undefined, [['AUTO', 54, 'IN', 'base'], ['BTW_TV', 4, '59', 'vat'], ['CRED', -58, null, null]]],
    ['the VAT stated on the document', 1585, 332, [['AUTO', 1801, 'IN', 'base'], ['BTW_TV', 116, '59', 'vat'], ['CRED', -1917, null, null]]],
  ])('I21A35: %s', (_n, amountCents, vatCents, expected) => {
    const lines = [{ accountId: 'AUTO', amountCents, vatCode: 'I21A35', ...(vatCents === undefined ? {} : { vatCents }) }];
    const invoice = buildPurchaseEntry({ kind: 'invoice', lines, codes, accounts: purchaseAccounts });
    expect(rows(invoice)).toEqual(expected);
    // A credit note takes back exactly what the invoice deducted, with the credit note tags (BE3).
    const credit = buildPurchaseEntry({ kind: 'credit_note', lines, codes, accounts: purchaseAccounts });
    const tag: Record<string, string> = { IN: 'INC', '59': '63' };
    expect(rows(credit)).toEqual(expected.map(([a, n, r, c]) => [a, -n, r && tag[r], c]));
    expect(isBalanced(invoice) && isBalanced(credit)).toBe(true);
  });

  it('uses the VAT stated on the document for charged codes', () => {
    const entry = buildPurchaseEntry({
      kind: 'invoice',
      lines: [{ accountId: 'KOST', amountCents: 1000, vatCode: 'I21', vatCents: 209 }],
      codes,
      accounts: purchaseAccounts,
    });
    expect(rows(entry)).toEqual([['KOST', 1000, 'IN', 'base'], ['BTW_TV', 209, '59', 'vat'], ['CRED', -1209, null, null]]);
  });

  it('stated VAT may differ from the computed VAT by one cent per line (supplier rounds per line)', () => {
    const entry = buildPurchaseEntry({
      kind: 'invoice',
      lines: [
        { accountId: 'KOST', amountCents: 250, vatCents: 53, vatCode: 'I21' },
        { accountId: 'KOST', amountCents: 250, vatCents: 53, vatCode: 'I21' },
        { accountId: 'KOST', amountCents: 250, vatCents: 53, vatCode: 'I21' },
      ],
      codes,
      accounts: purchaseAccounts,
    });
    expect(rows(entry)).toEqual([['KOST', 750, 'IN', 'base'], ['BTW_TV', 159, '59', 'vat'], ['CRED', -909, null, null]]);
  });

  it.each([
    ['VAT stated on only some lines of a code', [{ accountId: 'KOST', amountCents: 1000, vatCents: 210, vatCode: 'I21' }, { accountId: 'KOST', amountCents: 1000, vatCode: 'I21' }]],
    ['VAT far from the computed amount', [{ accountId: 'KOST', amountCents: 1000, vatCents: 99999, vatCode: 'I21' }]],
    ['VAT with the wrong sign', [{ accountId: 'KOST', amountCents: 1000, vatCents: -210, vatCode: 'I21' }]],
    ['VAT stated on a reverse-charge code', [{ accountId: 'KOST', amountCents: 1000, vatCents: 210, vatCode: 'IEUD' }]],
    ['VAT stated on a no-VAT code', [{ accountId: 'KOST', amountCents: 1000, vatCents: 1, vatCode: 'IGEEN' }]],
  ])('refuses %s', (_name, lines) => {
    expect(() => buildPurchaseEntry({ kind: 'invoice', lines, codes, accounts: purchaseAccounts })).toThrow(StatedVatError);
  });

  it('a purchase credit note mirrors the amounts and uses the credit note tags (BE3)', () => {
    const lines = [{ accountId: 'KOST', amountCents: 8000, vatCode: 'IEUD' }];
    const inv = buildPurchaseEntry({ kind: 'invoice', lines, codes, accounts: purchaseAccounts });
    const cn = buildPurchaseEntry({ kind: 'credit_note', lines, codes, accounts: purchaseAccounts });
    expect(rows(cn).map(([a, n]) => [a, n])).toEqual(rows(inv).map(([a, n]) => [a, -n]));
    expect(rows(cn).map(([, , r]) => r)).toEqual(['88C', '62', '62', null]);
  });
});

describe('bank and private entries (PLAN.md paragraph 7)', () => {
  const accounts = { vatPayable: 'BTW_TB', vatReceivable: 'BTW_TV' };

  it.each<[string, number, Row[]]>([
    ['I21', -12100, [['BANK', -12100, null, null], ['KOST', 10000, 'IN', 'base'], ['BTW_TV', 2100, '59', 'vat']]],
    ['IGEEN', -1500, [['BANK', -1500, null, null], ['KOST', 1500, null, null]]],
    ['IEUD', -8000, [['BANK', -8000, null, null], ['KOST', 8000, '88', 'base'], ['BTW_TV', 1680, '59', 'vat'], ['BTW_TB', -1680, '55', 'vat']]],
    ['V21', 12100, [['BANK', 12100, null, null], ['KOST', -10000, '03', 'base'], ['BTW_TB', -2100, '54', 'vat']]],
    ['I21', 12100, [['BANK', 12100, null, null], ['KOST', -10000, 'IN', 'base'], ['BTW_TV', -2100, '59', 'vat']]],
  ])('direct booking with %s, gross %i', (vatCode, gross, expected) => {
    const entry = buildBankDirectEntry({ grossCents: gross, bankAccountId: 'BANK', accountId: 'KOST', vatCode, codes, accounts });
    expect(rows(entry)).toEqual(expected);
    expect(isBalanced(entry)).toBe(true);
  });

  it('payment of a purchase document: D Creditors; C Bank', () => {
    expect(rows(buildSettlementEntry({ amountCents: -12100, bankAccountId: 'BANK', counterAccountId: 'CRED' }))).toEqual([
      ['BANK', -12100, null, null],
      ['CRED', 12100, null, null],
    ]);
  });

  it('receipt of a sales invoice: D Bank; C Debtors', () => {
    expect(rows(buildSettlementEntry({ amountCents: 12100, bankAccountId: 'BANK', counterAccountId: 'DEB' }))).toEqual([
      ['BANK', 12100, null, null],
      ['DEB', -12100, null, null],
    ]);
  });

  it.each<[number, Row[]]>([
    [-5000, [['BANK', -5000, null, null], ['PRIVE_OP', 5000, null, null]]],
    [5000, [['BANK', 5000, null, null], ['PRIVE_ST', -5000, null, null]]],
  ])('private bank transaction %i', (amount, expected) => {
    expect(rows(buildPrivateBankEntry({ amountCents: amount, bankAccountId: 'BANK', accounts: { privateWithdrawals: 'PRIVE_OP', privateDeposits: 'PRIVE_ST' } }))).toEqual(expected);
  });

  it('purchase paid privately: D Creditors; C Private deposits', () => {
    expect(rows(buildPrivatePaymentEntry({ amountCents: 6050, accounts: { creditors: 'CRED', privateDeposits: 'PRIVE_ST' } }))).toEqual([
      ['CRED', 6050, null, null],
      ['PRIVE_ST', -6050, null, null],
    ]);
  });

  it('every generated entry balances, also with awkward amounts', () => {
    const amounts = [1, 2, 3, 49, 50, 51, 99, 101, 1149, 1150, 1250, 99999, -1, -50, -1250];
    for (const a of amounts) {
      for (const code of BELGIAN_VAT_CODES) {
        const lines = [{ accountId: 'X', amountCents: a, vatCode: code.code }, { accountId: 'Y', amountCents: 333, vatCode: code.code }];
        const entry =
          code.direction === 'sales'
            ? buildSalesEntry({ kind: 'invoice', lines, codes, accounts: salesAccounts })
            : buildPurchaseEntry({ kind: 'invoice', lines, codes, accounts: purchaseAccounts });
        expect(isBalanced(entry)).toBe(true);
        {
          const bank = buildBankDirectEntry({ grossCents: -a, bankAccountId: 'BANK', accountId: 'X', vatCode: code.code, codes, accounts });
          expect(isBalanced(bank)).toBe(true);
        }
      }
    }
  });
});
