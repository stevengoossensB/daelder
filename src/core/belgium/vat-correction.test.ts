import { describe, expect, it } from 'vitest';
import { type ManualAccount, ManualEntryError, buildManualEntryLines, isVatTransfer } from '../manual-entry';
import { isBalanced, validateJournalLines } from '../journal';
import { sumGrids } from './grids';
import { UNSUPPORTED_GRIDS } from './vat-report';
import { VatCorrectionError, buildVatCorrection } from './vat-correction';

const account = (id: string, type: string, systemRole: string | null = null): ManualAccount => ({ id, type, systemRole });
const ACCOUNTS = new Map([account('BTW_TB', 'liability', 'vat_payable'), account('BTW_TV', 'asset', 'vat_receivable'), account('KOST', 'expense')].map((a) => [a.id, a]));
const correction = (grid: '61' | '62', amountCents: number) => buildVatCorrection({ grid, amountCents, accounts: { vatPayable: 'BTW_TB', vatReceivable: 'BTW_TV' }, counterAccountId: 'KOST' });
const book = (lines: ReturnType<typeof correction>) => buildManualEntryLines(lines.map((l) => ({ account: ACCOUNTS.get(l.accountId)!, amountCents: l.amountCents, vatGrid: l.vatGrid })));
const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ManualEntryError ? e.code : e;
  }
};

describe('a VAT correction in grid 61 or 62 (BE28)', () => {
  it.each([
    ['61', [['BTW_TB', -12345, '61', 'vat'], ['KOST', 12345, null, null]], { due: 12345, deductible: 0, total: 12345 }],
    ['62', [['BTW_TV', 12345, '62', 'vat'], ['KOST', -12345, null, null]], { due: 0, deductible: 12345, total: -12345 }],
  ] as const)('%s is balanced, positive in its own grid and part of the total', (grid, expected, totals) => {
    const lines = book(correction(grid, 12345));
    expect(lines.map((l) => [l.accountId, l.amountCents, l.vatRubric, l.vatComponent])).toEqual(expected);
    expect(lines.every((l) => l.vatCode === null)).toBe(true);
    expect(isBalanced(lines)).toBe(true);
    const sum = sumGrids(lines);
    expect(sum.grids[grid]).toBe(12345);
    expect({ due: sum.dueCents, deductible: sum.deductibleCents, total: sum.totalCents }).toEqual(totals);
    expect(Object.values(sum.grids).filter((c) => c !== 0)).toHaveLength(1);
  });

  it.each([0, -1])('refuses an amount of %i: the grid says in whose favour it is', (cents) => {
    expect(() => correction('61', cents)).toThrow(VatCorrectionError);
  });

  it('the app fills every grid of the return', () => expect(UNSUPPORTED_GRIDS).toEqual([]));
});

describe('a correction line in a memoriaal', () => {
  const kost = { account: ACCOUNTS.get('KOST')!, amountCents: 100 };
  const code = { code: 'I21', name: '', direction: 'purchase', rateBps: 2100, mechanism: 'charged', baseRubric: 'IN', vatRubric: null, deductionRubric: '59', periodBasis: 'invoice_date', requiresCustomerVatId: false, invoiceNote: null } as const;
  it.each([
    ['61 on a cost account', { ...kost, amountCents: -100, vatGrid: '61' as const }, 'correction_on_wrong_account'],
    ['61 on Terugvorderbare btw', { account: ACCOUNTS.get('BTW_TV')!, amountCents: -100, vatGrid: '61' as const }, 'correction_on_wrong_account'],
    ['62 on Verschuldigde btw', { account: ACCOUNTS.get('BTW_TB')!, amountCents: -100, vatGrid: '62' as const }, 'correction_on_wrong_account'],
    ['a VAT code next to the grid', { account: ACCOUNTS.get('BTW_TB')!, amountCents: -100, vatGrid: '61' as const, vatCode: code }, 'correction_with_vat_code'],
    ['neither code nor grid', { account: ACCOUNTS.get('BTW_TB')!, amountCents: -100 }, 'vat_account_needs_vat_code'],
  ])('refuses %s', (_n, line, expected) => expect(errorOf(() => buildManualEntryLines([line, kost]))).toBe(expected));

  it('refuses the wrong side: the grid would be negative', () => {
    const debit = { account: ACCOUNTS.get('BTW_TB')!, amountCents: 100, vatGrid: '61' as const };
    expect(errorOf(() => buildManualEntryLines([debit, { ...kost, amountCents: -100 }]))).toBe('correction_on_wrong_side');
  });

  it('is no transfer between the VAT accounts', () => {
    expect(isVatTransfer([{ systemRole: 'vat_payable', hasVat: true }, { systemRole: 'vat_settlement', hasVat: false }])).toBe(false);
    const lines = buildManualEntryLines([{ account: ACCOUNTS.get('BTW_TB')!, amountCents: -100, vatGrid: '61' }, { account: account('AFDR', 'liability', 'vat_settlement'), amountCents: 100 }]);
    expect(lines[0]).toMatchObject({ vatRubric: '61', vatComponent: 'vat' });
  });

  it('only 61 and 62 may stand without a VAT code', () => {
    const lines = (vatRubric: '54' | '59' | '61' | '62' | '64') => [{ accountId: 'A', amountCents: -100, vatRubric, vatComponent: 'vat' as const }, { accountId: 'B', amountCents: 100 }];
    for (const grid of ['61', '62'] as const) expect(validateJournalLines(lines(grid))).toEqual([]);
    for (const grid of ['54', '59', '64'] as const) expect(validateJournalLines(lines(grid))).toEqual([{ code: 'rubric_without_component_or_code', line: 0 }]);
  });
});
