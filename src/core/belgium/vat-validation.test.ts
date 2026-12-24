import { describe, expect, it } from 'vitest';
import { BELGIAN_VAT_CODES } from './seed-data';
import { type VatCodeDef } from '../vat';
import { isRubricAllowed } from '../vat-validation';
import { isVatAccountForRubric, validateBelgianVatCodeDef } from './vat-validation';

type Def = Pick<VatCodeDef, 'direction' | 'rateBps' | 'mechanism' | 'baseRubric' | 'vatRubric' | 'deductionRubric'> & { deductibleBps?: number };
const d = (direction: Def['direction'], mechanism: Def['mechanism'], rateBps: number, baseRubric: Def['baseRubric'], vatRubric: Def['vatRubric'], deductionRubric: Def['deductionRubric']): Def => ({ direction, mechanism, rateBps, baseRubric, vatRubric, deductionRubric });

describe('validateBelgianVatCodeDef', () => {
  it.each(BELGIAN_VAT_CODES.map((c) => [c.code, c] as const))('standard code %s is consistent', (_code, def) => {
    expect(validateBelgianVatCodeDef(def)).toEqual([]);
  });

  it.each<[string, Def, string]>([
    ['purchase charged with a sales base grid', d('purchase', 'charged', 2100, '03', null, '59'), 'purchase_charged_needs_in_and_59'],
    ['purchase charged without deduction', d('purchase', 'charged', 2100, 'IN', null, null), 'purchase_charged_needs_in_and_59'],
    ['sales charged without VAT grid', d('sales', 'charged', 2100, '03', null, null), 'sales_charged_needs_grid_of_rate'],
    ['sales charged in the grid of another rate', d('sales', 'charged', 2100, '01', '54', null), 'sales_charged_needs_grid_of_rate'],
    ['sales charged at a rate without a grid', d('sales', 'charged', 900, '01', '54', null), 'sales_charged_needs_grid_of_rate'],
    ['sales with deduction grid', d('sales', 'charged', 2100, '03', '54', '59'), 'sales_has_deduction'],
    ['sales with a purchase base grid', d('sales', 'none', 0, '88', null, null), 'sales_base_rubric'],
    ['sales reverse charge', d('sales', 'reverse_charge', 2100, '45', '54', '59'), 'sales_reverse_charge'],
    ['sales none with VAT grid', d('sales', 'none', 0, '00', '54', null), 'sales_vat_rubric_without_charge'],
    ['reverse charge with mismatched grids', d('purchase', 'reverse_charge', 2100, '88', '56', '59'), 'purchase_reverse_needs_matching_rubrics'],
    ['reverse charge without deduction', d('purchase', 'reverse_charge', 2100, '88', '55', null), 'purchase_reverse_needs_matching_rubrics'],
    ['purchase none with a reverse-charge grid', d('purchase', 'none', 0, '88', null, null), 'purchase_none_has_rubrics'],
    ['charged at 0%', d('sales', 'charged', 0, '03', '54', null), 'charged_needs_rate'],
    ['rate above 100%', d('sales', 'none', 10001, '00', null, null), 'rate_out_of_range'],
    ['partly deductible sales', { ...d('sales', 'charged', 2100, '03', '54', null), deductibleBps: 5000 }, 'deductible_out_of_range'],
    ['more than fully deductible', { ...d('purchase', 'charged', 2100, 'IN', null, '59'), deductibleBps: 10001 }, 'deductible_out_of_range'],
  ])('%s is refused', (_name, def, error) => {
    expect(validateBelgianVatCodeDef(def)).toContain(error);
  });
});

describe('isRubricAllowed', () => {
  const byCode = new Map(BELGIAN_VAT_CODES.map((c) => [c.code, c]));
  it.each<[string, string, 'base' | 'vat', boolean]>([
    ['V21', '03', 'base', true],
    ['V21', '49', 'base', true],
    ['V21', '54', 'vat', true],
    ['V21', '64', 'vat', true],
    ['V21', '48', 'base', false],
    ['V21', '01', 'base', false],
    ['I21', 'IN', 'base', true],
    ['I21', 'INC', 'base', true],
    ['I21', '59', 'vat', true],
    ['I21', '63', 'vat', true],
    ['I21', '54', 'vat', false],
    ['I21', '59', 'base', false],
    ['IEUD', '88', 'base', true],
    ['IEUD', '88C', 'base', true],
    ['IEUD', 'IN', 'base', true],
    ['IEUD', '55', 'vat', true],
    ['IEUD', '59', 'vat', true],
    ['IEUD', '62', 'vat', true],
    ['IEUD', '63', 'vat', false],
    ['IEUD', '87', 'base', false],
    ['VEUD', '44', 'base', true],
    ['VEUD', '54', 'vat', false],
    ['V0', '54', 'vat', false],
  ])('%s %s %s -> %s', (code, rubric, component, allowed) => {
    expect(isRubricAllowed(byCode.get(code)!, rubric as never, component)).toBe(allowed);
  });
});

describe('isVatAccountForRubric', () => {
  it.each([
    ['vat_payable', '54', true],
    ['vat_payable', '64', true],
    ['vat_receivable', '54', false],
    ['vat_receivable', '59', true],
    ['vat_receivable', '63', true],
    ['vat_payable', '59', false],
    ['vat_payable', '62', true],
    ['vat_receivable', '62', true],
    [null, '54', false],
  ] as const)('%s holds %s: %s', (role, rubric, allowed) => {
    expect(isVatAccountForRubric(role, rubric)).toBe(allowed);
  });
});
