import { describe, expect, it } from 'vitest';
import { isBalanced } from './journal';
import { type ManualAccount, ManualEntryError, buildManualEntryLines, isVatTransfer } from './manual-entry';
import { STANDARD_VAT_CODES } from './seed-data';
import { type VatCodeDef } from './vat';

const code = (c: string): VatCodeDef => {
  const def = STANDARD_VAT_CODES.find((v) => v.code === c);
  if (!def) throw new Error(c);
  return def;
};
const acc = (id: string, type: string, systemRole: string | null = null): ManualAccount => ({ id, type, systemRole });
const A = {
  bank: acc('550000', 'asset'),
  debtors: acc('400000', 'asset', 'debtors'),
  creditors: acc('440000', 'liability', 'creditors'),
  receivable: acc('411000', 'asset', 'vat_receivable'),
  payable: acc('451000', 'liability', 'vat_payable'),
  office: acc('612000', 'expense'),
  software: acc('612300', 'expense'),
  revenue: acc('700000', 'revenue'),
  equity: acc('100000', 'equity', 'equity'),
};

describe('buildManualEntryLines (memoriaal, B31)', () => {
  it('a plain reclassification without VAT', () => {
    const lines = buildManualEntryLines([
      { account: A.software, amountCents: 12100 },
      { account: A.office, amountCents: -12100, description: 'verkeerde rekening' },
    ]);
    expect(lines).toEqual([
      { accountId: '612300', amountCents: 12100, description: null, vatCode: null, vatRubric: null, vatComponent: null, salesInvoiceId: null, purchaseDocumentId: null },
      { accountId: '612000', amountCents: -12100, description: 'verkeerde rekening', vatCode: null, vatRubric: null, vatComponent: null, salesInvoiceId: null, purchaseDocumentId: null },
    ]);
    expect(isBalanced(lines)).toBe(true);
  });

  it.each([
    // Correction of a bank booking booked with I21 that had no deductible VAT: 5b goes down in the open period (B21).
    ['5b on Te vorderen btw', A.receivable, 'I21', '59', 'vat'],
    ['1a VAT on Te betalen btw', A.payable, 'V21', '54', 'vat'],
    ['reverse charge VAT due on Te betalen btw', A.payable, 'IEUD', '55', 'vat'],
    ['reverse charge deduction on Te vorderen btw', A.receivable, 'IEUD', '59', 'vat'],
    ['sales base on a revenue account', A.revenue, 'V21', '03', 'base'],
    ['purchase base on an expense account', A.office, 'I21', 'IN', 'base'],
    ['reverse charge base on an expense account', A.office, 'IEUD', '88', 'base'],
  ] as const)('the rubric follows from code and account: %s', (_n, account, c, rubric, component) => {
    const [line] = buildManualEntryLines([
      { account, amountCents: 100, vatCode: code(c) },
      { account: A.equity, amountCents: -100 },
    ]);
    expect(line).toMatchObject({ vatCode: c, vatRubric: rubric, vatComponent: component });
  });

  it('a purchase code without a base tag keeps the code but gets no tag', () => {
    const [line] = buildManualEntryLines([{ account: A.office, amountCents: 100, vatCode: code('IGEEN') }, { account: A.equity, amountCents: -100 }]);
    expect(line).toMatchObject({ vatCode: 'IGEEN', vatRubric: null, vatComponent: null });
  });

  it('moving a payment to another invoice: debtors lines refer to the invoices', () => {
    const lines = buildManualEntryLines([
      { account: A.debtors, amountCents: 12100, salesInvoiceId: 'inv-a' },
      { account: A.debtors, amountCents: -12100, salesInvoiceId: 'inv-b' },
    ]);
    expect(lines.map((l) => l.salesInvoiceId)).toEqual(['inv-a', 'inv-b']);
  });

  it.each([
    ['unbalanced', [{ account: A.office, amountCents: 100 }, { account: A.software, amountCents: -99 }], 'invalid_entry'],
    ['one line', [{ account: A.office, amountCents: 100 }], 'invalid_entry'],
    ['zero amount', [{ account: A.office, amountCents: 0 }, { account: A.software, amountCents: 0 }], 'invalid_entry'],
    ['VAT account without code', [{ account: A.receivable, amountCents: 100 }, { account: A.office, amountCents: -100 }], 'vat_account_needs_vat_code'],
    ['sales code on Te vorderen btw', [{ account: A.receivable, amountCents: 100, vatCode: code('V21') }, { account: A.office, amountCents: -100 }], 'vat_code_not_for_account'],
    ['purchase code without due VAT on Te betalen btw', [{ account: A.payable, amountCents: 100, vatCode: code('I21') }, { account: A.office, amountCents: -100 }], 'vat_code_not_for_account'],
    ['sales code on an expense account', [{ account: A.office, amountCents: 100, vatCode: code('V21') }, { account: A.software, amountCents: -100 }], 'sales_code_needs_revenue_account'],
    ['purchase code on a revenue account', [{ account: A.revenue, amountCents: 100, vatCode: code('I21') }, { account: A.software, amountCents: -100 }], 'purchase_code_needs_cost_account'],
    ['debtors without invoice', [{ account: A.debtors, amountCents: 100 }, { account: A.office, amountCents: -100 }], 'debtors_needs_sales_invoice'],
    ['creditors without document', [{ account: A.creditors, amountCents: 100 }, { account: A.office, amountCents: -100 }], 'creditors_needs_purchase_document'],
    ['invoice on another account', [{ account: A.office, amountCents: 100, salesInvoiceId: 'x' }, { account: A.software, amountCents: -100 }], 'reference_on_wrong_account'],
    ['purchase document on debtors', [{ account: A.debtors, amountCents: 100, salesInvoiceId: 'x', purchaseDocumentId: 'y' }, { account: A.software, amountCents: -100 }], 'reference_on_wrong_account'],
    ['VAT code on a debtors line', [{ account: A.debtors, amountCents: 100, salesInvoiceId: 'x', vatCode: code('V21') }, { account: A.revenue, amountCents: -100 }], 'vat_code_not_for_account'],
  ] as const)('refuses: %s', (_n, lines, error) => {
    try {
      buildManualEntryLines(lines);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ManualEntryError);
      expect((e as ManualEntryError).code).toBe(error);
    }
  });
});

describe('VAT transfer (B38): rubric-less lines on the VAT accounts, only between VAT accounts', () => {
  const settlement = acc('451200', 'liability', 'vat_settlement');

  it('moves carried balances of Te betalen and Te vorderen btw to Btw-afdracht without rubrics', () => {
    const lines = buildManualEntryLines([
      { account: A.payable, amountCents: 91500 },
      { account: A.receivable, amountCents: -70250 },
      { account: settlement, amountCents: -21250 },
    ]);
    expect(lines.map((l) => [l.accountId, l.amountCents, l.vatRubric, l.vatComponent])).toEqual([
      ['451000', 91500, null, null],
      ['411000', -70250, null, null],
      ['451200', -21250, null, null],
    ]);
  });

  it('a rubric-less VAT account line next to any other account is still refused', () => {
    expect(() =>
      buildManualEntryLines([
        { account: A.receivable, amountCents: 500 },
        { account: A.office, amountCents: -500 },
      ]),
    ).toThrow(expect.objectContaining({ code: 'vat_account_needs_vat_code', line: 0 }));
  });

  it('a VAT code on one line makes it an ordinary memoriaal: every VAT account line needs a code', () => {
    expect(() =>
      buildManualEntryLines([
        { account: A.receivable, amountCents: 2100, vatCode: code('I21') },
        { account: A.payable, amountCents: -2100 },
      ]),
    ).toThrow(expect.objectContaining({ code: 'vat_account_needs_vat_code', line: 1 }));
  });

  it('only Btw-afdracht lines are not a transfer (nothing on the VAT accounts)', () => {
    expect(isVatTransfer([{ systemRole: 'vat_settlement', hasVat: false }, { systemRole: 'vat_settlement', hasVat: false }])).toBe(false);
    expect(isVatTransfer([{ systemRole: 'vat_payable', hasVat: false }, { systemRole: 'vat_receivable', hasVat: false }])).toBe(true);
    expect(isVatTransfer([{ systemRole: 'vat_payable', hasVat: true }, { systemRole: 'vat_receivable', hasVat: false }])).toBe(false);
    expect(isVatTransfer([{ systemRole: 'vat_payable', hasVat: false }, { systemRole: null, hasVat: false }])).toBe(false);
  });
});
