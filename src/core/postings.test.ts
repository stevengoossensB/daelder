import { describe, expect, it } from 'vitest';
import { type JournalLineDraft, isBalanced } from './journal';
import {
  MAX_DOCUMENT_LINE_COUNT,
  StatedVatError,
  buildBankDirectEntry,
  buildPrivateBankEntry,
  buildPrivatePaymentEntry,
  buildPurchaseEntry,
  buildSalesEntry,
  buildSettlementEntry,
} from './postings';
import { STANDARD_VAT_CODES } from './seed-data';
import { vatCodeMap } from './vat';

const codes = vatCodeMap(STANDARD_VAT_CODES);
const salesAccounts = { debtors: 'DEB', vatPayable: 'BTW_TB' };
const purchaseAccounts = { creditors: 'CRED', vatPayable: 'BTW_TB', vatReceivable: 'BTW_TV' };

type Row = [account: string, amount: number, rubric: string | null, component: string | null];
const rows = (lines: JournalLineDraft[]): Row[] =>
  lines.map((l) => [l.accountId, l.amountCents, l.vatRubric ?? null, l.vatComponent ?? null]);

describe('sales entries per VAT code, 100,00 excl. (PLAN.md paragraph 7)', () => {
  it.each<[string, Row[]]>([
    ['V21', [['DEB', 12100, null, null], ['OMZET', -10000, '1a', 'base'], ['BTW_TB', -2100, '1a', 'vat']]],
    ['V9', [['DEB', 10900, null, null], ['OMZET', -10000, '1b', 'base'], ['BTW_TB', -900, '1b', 'vat']]],
    ['V0', [['DEB', 10000, null, null], ['OMZET', -10000, '1e', 'base']]],
    ['VVERL', [['DEB', 10000, null, null], ['OMZET', -10000, '1e', 'base']]],
    ['VEUD', [['DEB', 10000, null, null], ['OMZET', -10000, '3b', 'base']]],
    ['VVRIJ', [['DEB', 10000, null, null], ['OMZET', -10000, null, null]]],
    ['VGEEN', [['DEB', 10000, null, null], ['OMZET', -10000, null, null]]],
  ])('%s', (vatCode, expected) => {
    const entry = buildSalesEntry({ kind: 'invoice', lines: [{ accountId: 'OMZET', amountCents: 10000, vatCode }], codes, accounts: salesAccounts });
    expect(rows(entry)).toEqual(expected);
    expect(isBalanced(entry)).toBe(true);
    for (const l of entry) if (l.vatRubric) expect(l.vatCode).toBe(vatCode);
  });

  it('a credit note is the exact mirror image of the invoice', () => {
    const lines = [
      { accountId: 'OMZET', amountCents: 1250, vatCode: 'V21' },
      { accountId: 'OMZET', amountCents: 1150, vatCode: 'V9' },
      { accountId: 'OMZET_EU', amountCents: 333, vatCode: 'VEUD' },
    ];
    const invoice = buildSalesEntry({ kind: 'invoice', lines, codes, accounts: salesAccounts });
    const credit = buildSalesEntry({ kind: 'credit_note', lines, codes, accounts: salesAccounts });
    expect(rows(credit)).toEqual(rows(invoice).map(([a, n, r, c]) => [a, -n, r, c]));
    expect(isBalanced(credit)).toBe(true);
  });

  it('several rates on one invoice: VAT per code, debtors is the gross total', () => {
    const entry = buildSalesEntry({
      kind: 'invoice',
      lines: [
        { accountId: 'OMZET', amountCents: 250, vatCode: 'V21' },
        { accountId: 'OMZET', amountCents: 250, vatCode: 'V21' },
        { accountId: 'OMZET', amountCents: 250, vatCode: 'V21' },
        { accountId: 'OMZET', amountCents: 1150, vatCode: 'V9' },
      ],
      codes,
      accounts: salesAccounts,
    });
    expect(rows(entry)).toEqual([
      ['DEB', 750 + 158 + 1150 + 104, null, null],
      ['OMZET', -750, '1a', 'base'],
      ['OMZET', -1150, '1b', 'base'],
      ['BTW_TB', -158, '1a', 'vat'],
      ['BTW_TB', -104, '1b', 'vat'],
    ]);
  });

  it('rejects purchase codes on a sales document', () => {
    expect(() => buildSalesEntry({ kind: 'invoice', lines: [{ accountId: 'OMZET', amountCents: 1, vatCode: 'I21' }], codes, accounts: salesAccounts })).toThrow();
  });
});

describe('purchase entries per VAT code, 100,00 excl. (PLAN.md paragraph 7)', () => {
  it.each<[string, Row[]]>([
    ['I21', [['KOST', 10000, null, null], ['BTW_TV', 2100, '5b', 'vat'], ['CRED', -12100, null, null]]],
    ['I9', [['KOST', 10000, null, null], ['BTW_TV', 900, '5b', 'vat'], ['CRED', -10900, null, null]]],
    ['IGEEN', [['KOST', 10000, null, null], ['CRED', -10000, null, null]]],
    ['IVERL', [['KOST', 10000, '2a', 'base'], ['BTW_TV', 2100, '5b', 'vat'], ['BTW_TB', -2100, '2a', 'vat'], ['CRED', -10000, null, null]]],
    ['IEUD', [['KOST', 10000, '4b', 'base'], ['BTW_TV', 2100, '5b', 'vat'], ['BTW_TB', -2100, '4b', 'vat'], ['CRED', -10000, null, null]]],
    ['IEUG', [['KOST', 10000, '4b', 'base'], ['BTW_TV', 2100, '5b', 'vat'], ['BTW_TB', -2100, '4b', 'vat'], ['CRED', -10000, null, null]]],
    ['IBEUD', [['KOST', 10000, '4a', 'base'], ['BTW_TV', 2100, '5b', 'vat'], ['BTW_TB', -2100, '4a', 'vat'], ['CRED', -10000, null, null]]],
  ])('%s', (vatCode, expected) => {
    const entry = buildPurchaseEntry({ kind: 'invoice', lines: [{ accountId: 'KOST', amountCents: 10000, vatCode }], codes, accounts: purchaseAccounts });
    expect(rows(entry)).toEqual(expected);
    expect(isBalanced(entry)).toBe(true);
  });

  it('uses the VAT stated on the document for charged codes', () => {
    const entry = buildPurchaseEntry({
      kind: 'invoice',
      lines: [{ accountId: 'KOST', amountCents: 1000, vatCode: 'I21', vatCents: 209 }],
      codes,
      accounts: purchaseAccounts,
    });
    expect(rows(entry)).toEqual([['KOST', 1000, null, null], ['BTW_TV', 209, '5b', 'vat'], ['CRED', -1209, null, null]]);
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
    expect(rows(entry)).toEqual([['KOST', 750, null, null], ['BTW_TV', 159, '5b', 'vat'], ['CRED', -909, null, null]]);
  });

  it.each([[1, 1], [2, 1], [3, 2], [4, 2], [5, 3], [6, 4], [499, 302], [500, 303]])('a line that stands for %i lines of the document may differ by %i cents at 21%%: 0.605 cent each and half a cent (B243)', (count, margin) => {
    const entry = (vatCents: number) => buildPurchaseEntry({ kind: 'invoice', lines: [{ accountId: 'KOST', amountCents: 5000, vatCents, vatCode: 'I21', documentLineCount: count }], codes, accounts: purchaseAccounts });
    for (const sign of [1, -1]) {
      expect(rows(entry(1050 + sign * margin))).toContainEqual(['BTW_TV', 1050 + sign * margin, '5b', 'vat']);
      expect(() => entry(1050 + sign * (margin + 1))).toThrow(StatedVatError);
    }
  });

  it('takes VAT that the supplier takes per line out of a price including VAT (B243)', () => {
    // Six lines of EUR 17.20 including 21%: 14.21 and 2.99 each, where 21% of 85.26 is 17.90.
    const entry = (count: number) => buildPurchaseEntry({ kind: 'invoice', lines: [{ accountId: 'KOST', amountCents: 8526, vatCents: 1794, vatCode: 'I21', documentLineCount: count }], codes, accounts: purchaseAccounts });
    expect(rows(entry(6))).toContainEqual(['BTW_TV', 1794, '5b', 'vat']);
    expect(() => entry(5)).toThrow(StatedVatError);
    // The margin follows the rate: 100 lines at 9% give 55 cents.
    const low = (vatCents: number) => buildPurchaseEntry({ kind: 'invoice', lines: [{ accountId: 'KOST', amountCents: 5000, vatCents, vatCode: 'I9', documentLineCount: 100 }], codes, accounts: purchaseAccounts });
    expect(rows(low(450 + 55))).toContainEqual(['BTW_TV', 505, '5b', 'vat']);
    expect(() => low(450 + 56)).toThrow(StatedVatError);
  });

  it('adds up the margins of all lines of a code, and only of that code (B243)', () => {
    const lines = (count: number) => [
      { accountId: 'KOST', amountCents: 5000, vatCents: 1053, vatCode: 'I21', documentLineCount: count },
      { accountId: 'KOST', amountCents: 5000, vatCents: 1050, vatCode: 'I21' },
      // Another code has its own margin.
      { accountId: 'KOST', amountCents: 5000, vatCents: 450, vatCode: 'I9', documentLineCount: 100 },
    ];
    const entry = (count: number) => buildPurchaseEntry({ kind: 'invoice', lines: lines(count), codes, accounts: purchaseAccounts });
    expect(rows(entry(3))).toContainEqual(['BTW_TV', 2103, '5b', 'vat']);
    expect(() => entry(2)).toThrow(StatedVatError);
    for (const wrong of [0, -4, 1.5, MAX_DOCUMENT_LINE_COUNT + 1]) expect(() => entry(wrong), String(wrong)).toThrow(/documentLineCount/);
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

  it('a purchase credit note mirrors the invoice', () => {
    const lines = [{ accountId: 'KOST', amountCents: 8000, vatCode: 'IEUD' }];
    const inv = buildPurchaseEntry({ kind: 'invoice', lines, codes, accounts: purchaseAccounts });
    const cn = buildPurchaseEntry({ kind: 'credit_note', lines, codes, accounts: purchaseAccounts });
    expect(rows(cn)).toEqual(rows(inv).map(([a, n, r, c]) => [a, -n, r, c]));
  });
});

describe('bank and private entries (PLAN.md paragraph 7)', () => {
  const accounts = { vatPayable: 'BTW_TB', vatReceivable: 'BTW_TV' };

  it.each<[string, number, Row[]]>([
    ['I21', -12100, [['BANK', -12100, null, null], ['KOST', 10000, null, null], ['BTW_TV', 2100, '5b', 'vat']]],
    ['IGEEN', -1500, [['BANK', -1500, null, null], ['KOST', 1500, null, null]]],
    ['IEUD', -8000, [['BANK', -8000, null, null], ['KOST', 8000, '4b', 'base'], ['BTW_TV', 1680, '5b', 'vat'], ['BTW_TB', -1680, '4b', 'vat']]],
    ['V21', 12100, [['BANK', 12100, null, null], ['KOST', -10000, '1a', 'base'], ['BTW_TB', -2100, '1a', 'vat']]],
    ['I21', 12100, [['BANK', 12100, null, null], ['KOST', -10000, null, null], ['BTW_TV', -2100, '5b', 'vat']]],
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
      for (const code of STANDARD_VAT_CODES) {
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
